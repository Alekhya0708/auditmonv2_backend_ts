import type { Db, Collection, Document } from "mongodb";

/**
 * Lightweight logger wrapper. Replace with your real logger if needed.
 */
const logger = {
  debug: (...args: unknown[]) => console.debug(...args),
  info: (...args: unknown[]) => console.info(...args),
  warning: (...args: unknown[]) => console.warn(...args),
  error: (...args: unknown[]) => console.error(...args),
};

export type SubmissionDoc = Document & {
  [key: string]: any;
};

/**
 * Extract submission data from either collection format.
 *
 * - Legacy: documents have 'bp_parsed_response'
 * - New: documents have 'submission_data'
 */
export function extractSubmissionData(submissionDoc: SubmissionDoc): Record<string, any> {
  if ("bp_parsed_response" in submissionDoc) {
    logger.debug("Using bp_parsed_response structure (submissions collection)");
    return submissionDoc.bp_parsed_response;
  }

  if ("submission_data" in submissionDoc) {
    logger.debug("Using submission_data structure (submissions_data collection)");
    return submissionDoc.submission_data;
  }

  const availableKeys = Object.keys(submissionDoc);
  logger.error(
    `Unknown submission data structure. Available keys: ${JSON.stringify(availableKeys)}`
  );
  throw new Error(
    `Unknown submission data structure. Available keys: ${JSON.stringify(availableKeys)}`
  );
}

/**
 * Get creation timestamp regardless of field name.
 */
export function getSubmissionTimestamp(
  submissionDoc: SubmissionDoc
): Date | string | null {
  const timestamp = submissionDoc.created_on ?? submissionDoc.created_at ?? null;

  if (timestamp) {
    logger.debug(`Found timestamp: ${String(timestamp)}`);
  } else {
    logger.warning("No timestamp found in submission document");
  }

  return timestamp;
}

/**
 * Get transaction ID (legacy identifier, still used for backward compatibility).
 */
export function getTxId(submissionDoc: SubmissionDoc): string | null {
  const txId = submissionDoc.tx_id ?? null;
  if (!txId) {
    logger.warning("No tx_id found in submission document");
  }
  return txId;
}

/**
 * Get case ID (primary identifier for submissions_data collection).
 */
export function getCaseId(submissionDoc: SubmissionDoc): string | null {
  const caseId = submissionDoc.case_id ?? null;
  if (!caseId) {
    logger.warning("No case_id found in submission document");
  }
  return caseId;
}

/**
 * Get the primary identifier (case_id preferred, tx_id fallback).
 */
export function getPrimaryId(submissionDoc: SubmissionDoc): string | null {
  const caseId = getCaseId(submissionDoc);
  if (caseId) {
    return caseId;
  }

  const txId = getTxId(submissionDoc);
  if (txId) {
    return txId;
  }

  logger.warning("No case_id or tx_id found in submission document");
  return null;
}

/**
 * Get Artifi ID from submission document.
 */
export function getArtifiId(submissionDoc: SubmissionDoc): string | null {
  const artifiId = submissionDoc.artifi_id ?? null;
  if (!artifiId) {
    logger.debug("No artifi_id found in submission document");
  }
  return artifiId;
}

/**
 * Get history sequence ID from submission document.
 */
export function getHistorySequenceId(submissionDoc: SubmissionDoc): number | null {
  const raw = submissionDoc.history_sequence_id;
  if (raw !== undefined && raw !== null) {
    try {
      const parsed = Number(raw);
      if (!Number.isNaN(parsed)) {
        return parsed;
      }
      logger.warning(`Invalid history_sequence_id format: ${raw}`);
    } catch {
      logger.warning(`Invalid history_sequence_id format: ${raw}`);
    }
  }
  return null;
}

/**
 * Get the latest Initial submission version for a case_id.
 *
 * CRITICAL BUSINESS LOGIC: only transaction_type = "Initial" is considered.
 * Collection comes from env: MONGODB_COLLECTION or defaults to "BP_DATA".
 */
export async function getLatestSubmissionByCaseId(
  db: Db,
  caseId: string
): Promise<SubmissionDoc | null> {
  try {
    const collectionName = process.env.MONGODB_COLLECTION || "BP_DATA";
    const collection: Collection<SubmissionDoc> = db.collection(collectionName);

    const pipeline = [
      {
        $match: {
          case_id: caseId,
          transaction_type: "Initial", // ONLY new business
        },
      },
      { $sort: { history_sequence_id: -1 } }, // latest version
      { $limit: 1 },
    ];

    const result = await collection.aggregate(pipeline).toArray();

    if (result.length > 0) {
      const doc = result[0];
      const historySeqId = doc.history_sequence_id;
      const transactionType = doc.transaction_type;
      logger.info(
        `Found latest Initial submission for case_id ${caseId} with history_sequence_id ${historySeqId} (transaction_type: ${transactionType})`
      );
      return doc;
    }

    logger.warning(
      `No Initial submissions found for case_id ${caseId}. This case may only have amendments or renewals.`
    );
    return null;
  } catch (err) {
    logger.error(
      `Error fetching latest submission for case_id ${caseId}: ${(err as Error).message}`
    );
    return null;
  }
}

/**
 * Get latest Initial submission for each case_id using aggregation pipeline.
 */
export async function getAllLatestSubmissions(
  db: Db,
  collectionName: string,
  limit = 50
): Promise<SubmissionDoc[]> {
  try {
    const collection: Collection<SubmissionDoc> = db.collection(collectionName);

    const pipeline = [
      // Stage 1: Filter for Initial transactions with valid data
      {
        $match: {
          submission_data: { $exists: true },
          transaction_type: "Initial",
        },
      },
      // Stage 2: Sort to prepare for grouping
      { $sort: { case_id: 1, history_sequence_id: -1 } },
      // Stage 3: Group by case_id and take the latest version
      {
        $group: {
          _id: "$case_id",
          latest_doc: { $first: "$$ROOT" },
        },
      },
      // Stage 4: Restore document structure
      { $replaceRoot: { newRoot: "$latest_doc" } },
      // Stage 5: Sort by timestamp for consistent ordering
      { $sort: { created_at: -1 } },
      // Stage 6: Limit for performance
      { $limit: limit },
    ];

    const results = await collection.aggregate(pipeline).toArray();
    logger.info(
      `Retrieved ${results.length} latest Initial submissions from ${collectionName}. Amendments and renewals excluded from results.`
    );

    if (results.length > 0) {
      const sample = results[0];
      logger.info(
        `Sample submission - case_id: ${sample.case_id}, transaction_type: ${sample.transaction_type}, history_sequence_id: ${sample.history_sequence_id}`
      );
    }

    return results;
  } catch (err) {
    logger.error(
      `Error fetching latest submissions from ${collectionName}: ${(err as Error).message}`
    );
    return [];
  }
}

/**
 * Get latest submissions with compatibility for both collection formats.
 *
 * - BP_DATA / submissions_data: use Initial-only aggregation
 * - submissions: legacy query, no transaction_type filter
 */
export async function getAllLatestSubmissionsCompatible(
  db: Db,
  collectionName: string,
  limit = 50
): Promise<SubmissionDoc[]> {
  try {
    if (collectionName === "BP_DATA" || collectionName === "submissions_data") {
      logger.info(
        `Using Initial transaction filtering for collection: ${collectionName}`
      );
      return getAllLatestSubmissions(db, collectionName, limit);
    }

    logger.info(`Using legacy query for collection: ${collectionName}`);

    const collection: Collection<SubmissionDoc> = db.collection(collectionName);
    const query = {
      $or: [
        { bp_parsed_response: { $exists: true } },
        { submission_data: { $exists: true } },
      ],
    };

    const results = await collection
      .find(query, { projection: { _id: 0 } })
      .limit(limit)
      .toArray();

    logger.info(
      `Retrieved ${results.length} submissions from ${collectionName} collection (legacy mode - no transaction_type filtering)`
    );
    return results;
  } catch (err) {
    logger.error(
      `Error fetching submissions from ${collectionName}: ${(err as Error).message}`
    );
    return [];
  }
}

/**
 * Safely extract nested field from submission data.
 */
export function safeGetSubmissionField(
  submissionDoc: SubmissionDoc,
  fieldPath: string[]
): any {
  try {
    const data = extractSubmissionData(submissionDoc);

    let current: any = data;
    for (const key of fieldPath) {
      if (current && typeof current === "object" && key in current) {
        current = current[key];
      } else {
        logger.debug(
          `Field path ${fieldPath.join(" -> ")} not found at key: ${key}`
        );
        return null;
      }
    }

    return current;
  } catch (err) {
    logger.error(
      `Error extracting field path ${fieldPath.join(" -> ")}: ${
        (err as Error).message
      }`
    );
    return null;
  }
}

/**
 * Convenience extractors for commonly-used fields in the UI / reports.
 */

export function getCompanyName(submissionDoc: SubmissionDoc): string | null {
  return (
    safeGetSubmissionField(submissionDoc, [
      "Common",
      "Firmographics",
      "company_name",
      "value",
    ]) ?? null
  );
}

export function getNaicsCode(submissionDoc: SubmissionDoc): string | null {
  const naicsList = safeGetSubmissionField(submissionDoc, [
    "Common",
    "Firmographics",
    "primary_naics_2017",
  ]);

  if (Array.isArray(naicsList) && naicsList.length > 0) {
    const naicsCode = naicsList[0]?.naics_code ?? null;
    logger.debug(`Found NAICS code: ${naicsCode}`);
    return naicsCode;
  }

  logger.debug("No NAICS code found");
  return null;
}

export function getNaicsDescription(submissionDoc: SubmissionDoc): string | null {
  const naicsList = safeGetSubmissionField(submissionDoc, [
    "Common",
    "Firmographics",
    "primary_naics_2017",
  ]);

  if (Array.isArray(naicsList) && naicsList.length > 0) {
    return naicsList[0]?.naics_desc ?? null;
  }

  return null;
}

export function getBrokerName(submissionDoc: SubmissionDoc): string | null {
  return (
    safeGetSubmissionField(submissionDoc, [
      "Common",
      "Broker_Details",
      "broker_name",
      "value",
    ]) ?? null
  );
}

export function getAnnualRevenue(submissionDoc: SubmissionDoc): string | null {
  return (
    safeGetSubmissionField(submissionDoc, [
      "Common",
      "Firmographics",
      "annual_revenue",
      "value",
    ]) ?? null
  );
}

export function getEmployeeCount(submissionDoc: SubmissionDoc): string | null {
  return (
    safeGetSubmissionField(submissionDoc, [
      "Common",
      "Firmographics",
      "total_full_time_employees",
      "value",
    ]) ?? null
  );
}

/**
 * Verify that the same submission exists and is accessible in both collections.
 * Diagnostic tool, not normal runtime path.
 */
export interface CompatibilityVerificationResult {
  submission_id: string;
  submissions_found: boolean;
  submissions_data_found: boolean;
  data_matches: boolean;
  errors: string[];
  details: {
    submissions?: {
      company: string | null;
      naics: string | null;
      broker: string | null;
      timestamp: Date | string | null;
    };
    submissions_data?: {
      company: string | null;
      naics: string | null;
      broker: string | null;
      timestamp: Date | string | null;
      transaction_type: string;
      case_id: string | null;
      history_sequence_id: number | null;
    };
  };
}

export async function verifyCollectionCompatibility(
  db: Db,
  submissionId: string
): Promise<CompatibilityVerificationResult> {
  const results: CompatibilityVerificationResult = {
    submission_id: submissionId,
    submissions_found: false,
    submissions_data_found: false,
    data_matches: false,
    errors: [],
    details: {},
  };

  try {
    // Legacy submissions
    const submissionsCollection: Collection<SubmissionDoc> = db.collection("submissions");
    const submissionsDoc = await submissionsCollection.findOne({ tx_id: submissionId });
    if (submissionsDoc) {
      results.submissions_found = true;
      const submissionsCompany = getCompanyName(submissionsDoc);
      const submissionsNaics = getNaicsCode(submissionsDoc);
      const submissionsBroker = getBrokerName(submissionsDoc);

      results.details.submissions = {
        company: submissionsCompany,
        naics: submissionsNaics,
        broker: submissionsBroker,
        timestamp: getSubmissionTimestamp(submissionsDoc),
      };
    }

    // New submissions_data
    const submissionsDataCollection: Collection<SubmissionDoc> =
      db.collection("submissions_data");
    const submissionsDataDoc = await submissionsDataCollection.findOne({
      tx_id: submissionId,
    });

    if (submissionsDataDoc) {
      results.submissions_data_found = true;
      const submissionsDataCompany = getCompanyName(submissionsDataDoc);
      const submissionsDataNaics = getNaicsCode(submissionsDataDoc);
      const submissionsDataBroker = getBrokerName(submissionsDataDoc);

      results.details.submissions_data = {
        company: submissionsDataCompany,
        naics: submissionsDataNaics,
        broker: submissionsDataBroker,
        timestamp: getSubmissionTimestamp(submissionsDataDoc),
        transaction_type: submissionsDataDoc.transaction_type ?? "Unknown",
        case_id: submissionsDataDoc.case_id ?? null,
        history_sequence_id: getHistorySequenceId(submissionsDataDoc),
      };
    }

    // Compare key fields
    if (results.submissions_found && results.submissions_data_found) {
      const s = results.details.submissions!;
      const sd = results.details.submissions_data!;

      results.data_matches =
        s.company === sd.company &&
        s.naics === sd.naics &&
        s.broker === sd.broker;

      if (!results.data_matches) {
        results.errors.push("Data mismatch between collections");
      }
    }
  } catch (err) {
    const errorMsg = `Error during compatibility verification: ${
      (err as Error).message
    }`;
    logger.error(errorMsg);
    results.errors.push(errorMsg);
  }

  return results;
}

/**
 * Log which collection is being used for monitoring migration progress.
 */
export function logCollectionUsage(
  collectionName: string,
  operation: string,
  identifier?: string
): void {
  let logMsg = `Collection access: ${collectionName} - ${operation}`;
  if (identifier) {
    logMsg += ` - identifier: ${identifier}`;
  }
  logger.info(logMsg);
}
