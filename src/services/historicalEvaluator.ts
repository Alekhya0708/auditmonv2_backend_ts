import { Db, Collection, Document } from "mongodb";

import {
  getLatestSubmissionByCaseId,
  getPrimaryId,
  getCaseId,
  getTxId,
  extractSubmissionData,
  logCollectionUsage,
} from "../utils/dataCompatibility";

export interface RuleCheck {
  checkId: string;
  category: string;
  status: string;
  findings?: string;
  data_points?: Record<string, unknown>;
}

export interface RuleEngineResult {
  overall_status: string;
  checks: RuleCheck[];
}

export interface RuleEngine {
  evaluate_submission(
    submissionData: unknown,
    options?: { enhanced_mode?: boolean } | boolean
  ): Promise<RuleEngineResult> | RuleEngineResult;
}

export interface RuleVersion {
  version_id: string;
  rules: unknown;
  [key: string]: unknown;
}

export interface VersionManager {
  get_version_at_time(timestamp: Date): Promise<RuleVersion | null> | RuleVersion | null;
  get_current_version(): Promise<RuleVersion | null> | RuleVersion | null;
}

export interface HistoricalEvaluationResults {
  submission_id: string;
  case_id: string | null;
  tx_id: string | null;
  evaluated_at: string; // ISO string
  rule_version: string;
  results: {
    submissionId: string;
    caseId: string | null;
    timestamp: string;
    overallStatus: string;
    checks: Array<{
      checkId: string;
      category: string;
      status: string;
      findings?: string;
      timestamp: string;
      data_points?: Record<string, unknown>;
    }>;
  };
}

export interface HistoricalComparisonResult {
  submission_id: string;
  comparison: {
    timestamp1: string;
    timestamp2: string;
    evaluation1: HistoricalEvaluationResults;
    evaluation2: HistoricalEvaluationResults;
    changes: Array<Record<string, unknown>>;
  };
}

/**
 * Historical evaluation service with proper ID resolution
 * Port of app/services/historical_evaluator.py
 */
export class HistoricalEvaluator {
  private db: Db;
  private ruleEngine: RuleEngine;
  private versionManager: VersionManager;
  private collectionName: string;

  constructor(db: Db, ruleEngine: RuleEngine, versionManager: VersionManager, collectionName?: string) {
    this.db = db;
    this.ruleEngine = ruleEngine;
    this.versionManager = versionManager;
    this.collectionName = collectionName || process.env.MONGODB_COLLECTION || "submissions";
  }

  /**
   * Find submission using the same logic as working routes.
   * Attempts case_id / tx_id lookups depending on collection.
   */
  async findSubmissionByAnyId(
    submissionId: string,
    collectionName: string
  ): Promise<Document | null> {
    try {
      let submissionDoc: Document | null = null;

      if (collectionName === "submissions_data") {
        // Try case_id first with latest history_sequence_id
        submissionDoc = await getLatestSubmissionByCaseId(this.db, submissionId);

        // If not found by case_id, try tx_id with history ordering
        if (!submissionDoc) {
          const collection: Collection = this.db.collection(collectionName);
          const query = {
            tx_id: submissionId,
            submission_data: { $exists: true },
          };

          const results = await collection
            .find(query)
            .sort({ history_sequence_id: -1 })
            .limit(1)
            .toArray();

          submissionDoc = results[0] || null;
        }
      } else {
        const collection: Collection = this.db.collection(collectionName);

        // Python code had duplicate "$or" keys – effectively a bug.
        // Here we implement the *intended* logic:
        // (case_id == submissionId OR tx_id == submissionId)
        // AND (bp_parsed_response exists OR submission_data exists)
        const query = {
          $and: [
            {
              $or: [{ case_id: submissionId }, { tx_id: submissionId }],
            },
            {
              $or: [
                { bp_parsed_response: { $exists: true } },
                { submission_data: { $exists: true } },
              ],
            },
          ],
        };

        submissionDoc = await collection.findOne(query, { projection: { _id: 0 } });
      }

      if (submissionDoc) {
        const caseId = getCaseId(submissionDoc);
        const txId = getTxId(submissionDoc);
        logCollectionUsage(
          collectionName,
          "historical_lookup",
          `found:case_id:${caseId},tx_id:${txId}`
        );
        console.log(
          `HistoricalEvaluator: Found submission - case_id: ${caseId}, tx_id: ${txId}`
        );
      } else {
        console.log(
          `HistoricalEvaluator: No submission found for ID: ${submissionId} in collection ${collectionName}`
        );
      }

      return submissionDoc;
    } catch (err) {
      console.error(
        `HistoricalEvaluator: Error finding submission ${submissionId}: ${(err as Error).message}`
      );
      return null;
    }
  }

  /**
   * Find existing evaluation for submission around the specified time
   * using both case_id and tx_id.
   */
  async findEvaluationBySubmissionAndTime(
    submissionId: string,
    timestamp: Date
  ): Promise<Document | null> {

    try {
      const auditCollection: Collection = this.db.collection("audit_evaluations");

      const start = new Date(timestamp);
      start.setHours(0, 0, 0, 0);
      const end = new Date(timestamp);
      end.setHours(23, 59, 59, 999);

      const query = {
        $or: [
          { submission_id: submissionId },
          { case_id: submissionId },
          { tx_id: submissionId },
        ],
        evaluated_at: {
          $gte: start,
          $lte: end,
        },
      };

      const evaluation = await auditCollection.findOne(query, {
        sort: { evaluated_at: -1 },
      });

      if (evaluation) {
        console.log(
          `HistoricalEvaluator: Found existing evaluation ${evaluation["evaluation_id"]}`
        );
      }

      return evaluation;
    } catch (err) {
      console.error(
        `HistoricalEvaluator: Error finding evaluation: ${(err as Error).message}`
      );
      return null;
    }
  }

  /**
   * Evaluate submission at a specific time with proper ID resolution.
   */
  async evaluateAtTime(
    submissionId: string,
    timestamp: Date
  ): Promise<HistoricalEvaluationResults> {
    try {
      console.log(
        `HistoricalEvaluator: Starting evaluation for ${submissionId} at ${timestamp.toISOString()}`
      );

      const collectionName = this.collectionName;

      const submissionDoc = await this.findSubmissionByAnyId(submissionId, collectionName);
      if (!submissionDoc) {
        throw new Error(`Submission ${submissionId} not found`);
      }

      // Get the actual IDs from the found document
      const caseId = getCaseId(submissionDoc);
      const txId = getTxId(submissionDoc);
      const primaryId = getPrimaryId(submissionDoc);

      console.log(
        `HistoricalEvaluator: Found submission - primary_id: ${primaryId}, case_id: ${caseId}, tx_id: ${txId}`
      );

      // Check for existing evaluation near this time
      const existingEval = await this.findEvaluationBySubmissionAndTime(
        submissionId,
        timestamp
      );

      if (existingEval) {
        console.log(
          `HistoricalEvaluator: Returning existing evaluation ${existingEval["evaluation_id"]}`
        );

        return {
          submission_id: submissionId,
          case_id: caseId,
          tx_id: txId,
          evaluated_at: (existingEval["evaluated_at"] as Date).toISOString(),
          rule_version: existingEval["rule_version"] as string,
          results: existingEval["results"] as HistoricalEvaluationResults["results"],
        };
      }

      // Find rule version active at the timestamp
      let ruleVersion =
        (await this.versionManager.get_version_at_time(timestamp)) ||
        (await this.versionManager.get_current_version());

      if (!ruleVersion) {
        throw new Error("No rule version available for evaluation");
      }

      console.log(
        `HistoricalEvaluator: Using rule version ${String(ruleVersion["version_id"])}`
      );

      // Extract submission data using compatibility layer
      const submissionData = extractSubmissionData(submissionDoc);

      // Perform evaluation with the rule engine
      const resultOrPromise = this.ruleEngine.evaluate_submission(submissionData, {
        enhanced_mode: true,
      });
      const evaluationResult: RuleEngineResult =
        resultOrPromise instanceof Promise ? await resultOrPromise : resultOrPromise;

      // Convert checks to serializable format
      const timestampIso = timestamp.toISOString();

      const checksData = (evaluationResult.checks || []).map((check) => {
        const checkId =
          (check as any).checkId ||
          (check as any).check_id ||
          `check-${cryptoRandomId(8)}`;

        return {
          checkId,
          category: check.category ?? "Unknown",
          status: check.status ?? "unknown",
          findings: check.findings ?? "",
          timestamp: timestampIso,
          data_points: check.data_points ?? {},
        };
      });

      const evaluationDoc: Document = {
        evaluation_id: `eval-${cryptoRandomId(32)}`,
        submission_id: primaryId,
        case_id: caseId,
        tx_id: txId,
        evaluated_at: timestamp,
        rule_version: ruleVersion.version_id,
        rule_config_used: ruleVersion.rules,
        results: {
          submissionId: primaryId,
          caseId: caseId,
          timestamp: timestampIso,
          overallStatus: evaluationResult.overall_status,
          checks: checksData,
        },
        created_at: new Date(),
        engine_type: "enhanced_historical",
      };

      // Save to audit_evaluations collection
      try {
        const auditCollection: Collection = this.db.collection("audit_evaluations");
        await auditCollection.insertOne(evaluationDoc);
        console.log(
          `HistoricalEvaluator: Saved evaluation ${evaluationDoc["evaluation_id"]}`
        );
      } catch (saveError) {
        console.error(
          `HistoricalEvaluator: Warning - failed to save evaluation: ${
            (saveError as Error).message
          }`
        );
        // Continue even if save fails
      }

      return {
        submission_id: submissionId,
        case_id: caseId,
        tx_id: txId,
        evaluated_at: timestampIso,
        rule_version: ruleVersion.version_id,
        results: evaluationDoc.results as HistoricalEvaluationResults["results"],
      };
    } catch (err) {
      console.error(
        `HistoricalEvaluator: Error in evaluateAtTime: ${(err as Error).message}`
      );
      console.error(err);
      throw err;
    }
  }

  /**
   * Compare evaluations at two different timestamps for a given submission.
   */
  async compareEvaluations(
    submissionId: string,
    timestamp1: Date,
    timestamp2: Date
  ): Promise<HistoricalComparisonResult> {
    try {
      console.log(
        `HistoricalEvaluator: Comparing evaluations for ${submissionId} at ${timestamp1.toISOString()} and ${timestamp2.toISOString()}`
      );

      const eval1 = await this.evaluateAtTime(submissionId, timestamp1);
      const eval2 = await this.evaluateAtTime(submissionId, timestamp2);

      const changes = this.calculateChanges(eval1.results, eval2.results);

      return {
        submission_id: submissionId,
        comparison: {
          timestamp1: timestamp1.toISOString(),
          timestamp2: timestamp2.toISOString(),
          evaluation1: eval1,
          evaluation2: eval2,
          changes,
        },
      };
    } catch (err) {
      console.error(
        `HistoricalEvaluator: Error in compareEvaluations: ${(err as Error).message}`
      );
      throw err;
    }
  }

  /**
   * Calculate changes between two evaluation result objects.
   */
  calculateChanges(
    results1: HistoricalEvaluationResults["results"],
    results2: HistoricalEvaluationResults["results"]
  ): Array<Record<string, unknown>> {
    const changes: Array<Record<string, unknown>> = [];

    // Compare overall status
    const status1 = results1.overallStatus ?? "Unknown";
    const status2 = results2.overallStatus ?? "Unknown";

    if (status1 !== status2) {
      changes.push({
        type: "overall_status",
        from: status1,
        to: status2,
      });
    }

    // Compare individual checks
    const checks1 = new Map(
      (results1.checks || []).map((check) => [check.checkId, check])
    );
    const checks2 = new Map(
      (results2.checks || []).map((check) => [check.checkId, check])
    );

    const commonCheckIds = new Set(
      [...checks1.keys()].filter((id) => checks2.has(id))
    );

    for (const checkId of commonCheckIds) {
      const check1 = checks1.get(checkId)!;
      const check2 = checks2.get(checkId)!;

      if (check1.status !== check2.status) {
        changes.push({
          type: "check_status",
          check_id: checkId,
          category: check1.category ?? "Unknown",
          from: check1.status,
          to: check2.status,
          from_findings: check1.findings ?? "",
          to_findings: check2.findings ?? "",
        });
      }
    }

    // Added checks
    for (const [checkId, check] of checks2.entries()) {
      if (!checks1.has(checkId)) {
        changes.push({
          type: "check_added",
          check_id: checkId,
          category: check.category ?? "Unknown",
          status: check.status,
          findings: check.findings ?? "",
        });
      }
    }

    // Removed checks
    for (const [checkId, check] of checks1.entries()) {
      if (!checks2.has(checkId)) {
        changes.push({
          type: "check_removed",
          check_id: checkId,
          category: check.category ?? "Unknown",
          status: check.status,
          findings: check.findings ?? "",
        });
      }
    }

    return changes;
  }
}

/**
 * Simple crypto-like ID generator (not security-grade, just uniqueness for IDs).
 * Using Math.random here is fine for evaluation IDs — they are not secrets.
 */
function cryptoRandomId(length: number): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}
