import { Hono } from "hono";
import type { AppConfig } from "../config";
import { getSourceDb } from "../db/mongodb";

// --- DB helpers -------------------------------------------------------------

function getAuditEvaluationsCollection() {
  const db = getSourceDb();
  return db.collection("audit_evaluations");
}

function getSubmissionsCollection(config: AppConfig) {
  const db = getSourceDb();
  const name = config.mongo?.collection || "submissions";
  return db.collection(name);
}

// --- Data compatibility helpers (TS equivalents) ----------------------------

function getCaseId(doc: any): string | null {
  if (!doc) return null;
  return doc.case_id || doc.caseId || null;
}

function getTxId(doc: any): string | null {
  if (!doc) return null;
  return doc.tx_id || doc.transaction_id || null;
}

function getCompanyName(doc: any): string | null {
  if (!doc) return null;
  return (
    doc.company_name ||
    doc.insured_name ||
    doc.insuredName ||
    doc.customer_name ||
    null
  );
}

function getNaicsCode(doc: any): string | null {
  if (!doc) return null;
  return (
    doc.naics_code ||
    doc.naicsCode ||
    doc.primary_naics ||
    doc.primaryNaics ||
    null
  );
}

function getSubmissionTimestamp(doc: any): Date | string | null {
  if (!doc) return null;

  const candidates = [
    doc.submission_timestamp,
    doc.submissionTimestamp,
    doc.timestamp,
    doc.created_at,
    doc.createdAt,
  ].filter(Boolean);

  if (candidates.length === 0) return null;

  const value = candidates[0];
  if (value instanceof Date) return value;
  if (typeof value === "string") return value;

  return null;
}

// Approximate of Python get_latest_submission_by_case_id
async function getLatestSubmissionByCaseId(
  collection: any,
  caseId: string
): Promise<any | null> {
  const docs = await collection
    .find({ case_id: caseId })
    .sort({ history_sequence_id: -1 })
    .limit(1)
    .toArray();
  return docs[0] ?? null;
}

// Simple logger equivalent to log_collection_usage
function logCollectionUsage(
  collectionName: string,
  feature: string,
  details: string
) {
  console.info(
    `[COLLECTION_USAGE] collection=${collectionName} feature=${feature} details=${details}`
  );
}

// --- Core helpers from Python logic ----------------------------------------

async function findLatestEvaluation(submissionId: string) {
  try {
    const auditCollection = getAuditEvaluationsCollection();

    const evaluation = await auditCollection.findOne(
      {
        $or: [{ submission_id: submissionId }, { case_id: submissionId }],
      },
      { sort: { evaluated_at: -1 } }
    );

    return evaluation;
  } catch (err) {
    console.error(
      `Error finding evaluation for submission ${submissionId}:`,
      err
    );
    return null;
  }
}

async function getSubmissionDocument(
  submissionId: string,
  config: AppConfig
): Promise<any | null> {
  try {
    const db = getSourceDb();
    const collectionName = config.mongo?.collection || "submissions";
    const collection = db.collection(collectionName);

    let submissionDoc: any | null = null;

    if (collectionName === "submissions_data") {
      // Try case_id first (latest history_sequence_id)
      submissionDoc = await getLatestSubmissionByCaseId(
        collection,
        submissionId
      );

      // If not found by case_id, try tx_id
      if (!submissionDoc) {
        const results = await collection
          .find({ tx_id: submissionId })
          .sort({ history_sequence_id: -1 })
          .limit(1)
          .toArray();
        submissionDoc = results[0] ?? null;
      }
    } else {
      // Default case: submissions collection
      // NOTE: can't have duplicate $or keys, so we use $and
      submissionDoc = await collection.findOne(
        {
          $and: [
            { $or: [{ case_id: submissionId }, { tx_id: submissionId }] },
            {
              $or: [
                { bp_parsed_response: { $exists: true } },
                { submission_data: { $exists: true } },
              ],
            },
          ],
        },
        { projection: { _id: 0 } }
      );
    }

    return submissionDoc;
  } catch (err) {
    console.error(
      `Error fetching submission document for ${submissionId}:`,
      err
    );
    return null;
  }
}

function createAuditDataFromEvaluation(
  submissionDoc: any,
  evaluationResult: any
) {
  try {
    const companyName = getCompanyName(submissionDoc) || "Unknown Company";
    const naicsCode = getNaicsCode(submissionDoc) || "Unknown";
    let submissionDate: any =
      getSubmissionTimestamp(submissionDoc) || new Date();

    if (typeof submissionDate === "string") {
      // Handle ISO with optional Z
      submissionDate = new Date(
        submissionDate.replace("Z", "+00:00").replace(" ", "T")
      );
    }
    if (!(submissionDate instanceof Date) || isNaN(submissionDate.getTime())) {
      submissionDate = new Date();
    }

    const naicsDescriptions: Record<string, string> = {
      "611310": "Colleges, Universities, and Professional Schools",
      "221119": "Other Electric Power Generation",
      "238210": "Electrical Contractors",
      "238220": "Plumbing, Heating, and Air-Conditioning Contractors",
    };
    const naicsDesc =
      naicsDescriptions[naicsCode] || `NAICS ${String(naicsCode)}`;

    const checks = evaluationResult?.results?.checks ?? [];

    let documentStatus = "Complete";
    let riskDecision = "Proceed";
    let financialRecommendation = "Acceptable";
    let lossRecommendation = "Acceptable";

    for (const check of checks) {
      const category = String(check?.category || "").toLowerCase();
      const status = String(check?.status || "unknown");

      if (category.includes("document")) {
        if (["non-compliant", "at-risk"].includes(status)) {
          documentStatus = "Incomplete";
        }
      } else if (category.includes("financial")) {
        if (["non-compliant", "at-risk"].includes(status)) {
          financialRecommendation = "Needs Review";
        }
      } else if (
        category.includes("risk") ||
        category.includes("naics") ||
        category.includes("industry")
      ) {
        if (status === "non-compliant") {
          riskDecision = "Decline";
        } else if (status === "at-risk") {
          riskDecision = "Manual Review Required";
        }
      } else if (category.includes("loss")) {
        if (["non-compliant", "at-risk"].includes(status)) {
          lossRecommendation = "Needs Review";
        }
      }
    }

    const baseDate = submissionDate;

    const auditData = {
      document_tracking: {
        document_receipts: [
          {
            document_id: "doc-app-001",
            document_name: "ACORD Application",
            status: documentStatus === "Complete" ? "Complete" : "Pending",
            received_timestamp: baseDate.toISOString(),
            page_count: 12,
            file_size: "2.3 MB",
          },
          {
            document_id: "doc-loss-001",
            document_name: "5-Year Loss Runs",
            status: "Complete",
            received_timestamp: new Date(
              baseDate.getTime() + 15 * 60 * 1000
            ).toISOString(),
            page_count: 8,
            file_size: "1.1 MB",
          },
          {
            document_id: "doc-fin-001",
            document_name: "Financial Statements",
            status:
              financialRecommendation === "Acceptable"
                ? "Complete"
                : "Pending Review",
            received_timestamp: new Date(
              baseDate.getTime() + 30 * 60 * 1000
            ).toISOString(),
            page_count: 24,
            file_size: "4.7 MB",
          },
        ],
        completeness_check: {
          status: documentStatus,
          timestamp: new Date(
            baseDate.getTime() + 60 * 60 * 1000
          ).toISOString(),
          missing_required:
            documentStatus === "Complete" ? [] : ["Financial Statements"],
          total_documents: 3,
          processed_documents: documentStatus === "Complete" ? 3 : 2,
          pending_documents: documentStatus === "Complete" ? 0 : 1,
        },
      },
      risk_selection: {
        decision: riskDecision,
        timestamp: new Date(
          baseDate.getTime() + 2 * 60 * 60 * 1000
        ).toISOString(),
        rationale:
          `Risk assessment completed for ${naicsDesc}. ` +
          (riskDecision === "Proceed"
            ? "Industry classification acceptable with standard terms."
            : "Requires manual review due to compliance findings."),
        risk_level: riskDecision === "Proceed" ? "Standard" : "High",
        automated_flags: checks
          .filter((c: any) => c?.status === "non-compliant")
          .map((c: any) => c?.findings)
          .filter(Boolean),
        manual_review_required: riskDecision !== "Proceed",
      },
      financial_analysis: {
        timestamp: new Date(
          baseDate.getTime() + 2.5 * 60 * 60 * 1000
        ).toISOString(),
        credit_report: {
          score: financialRecommendation === "Acceptable" ? 745 : 650,
          rating: financialRecommendation === "Acceptable" ? "Good" : "Fair",
          provider: "Dun & Bradstreet",
        },
        recommendation: financialRecommendation,
        key_metrics: {
          debt_to_equity: 0.35,
          current_ratio: financialRecommendation === "Acceptable" ? 2.1 : 1.0,
          revenue_trend:
            financialRecommendation === "Acceptable"
              ? "Stable"
              : "Declining",
        },
      },
      loss_history_analysis: {
        timestamp: new Date(
          baseDate.getTime() + 2.75 * 60 * 60 * 1000
        ).toISOString(),
        analysis: {
          loss_ratio: lossRecommendation === "Acceptable" ? 0.42 : 0.65,
          claim_frequency: lossRecommendation === "Acceptable" ? "Low" : "High",
          severity_trend:
            lossRecommendation === "Acceptable" ? "Stable" : "Increasing",
        },
        recommendation: lossRecommendation,
        five_year_summary: {
          total_claims: lossRecommendation === "Acceptable" ? 3 : 8,
          total_incurred:
            lossRecommendation === "Acceptable" ? 125_000 : 350_000,
          largest_loss: lossRecommendation === "Acceptable" ? 75_000 : 150_000,
        },
      },
      industry_classification: {
        primary_naics: naicsCode,
        naics_description: naicsDesc,
        risk_category:
          naicsCode === "611310" ? "Educational Institution" : "Commercial",
        validation_status: "Confirmed",
        validation_timestamp: new Date(
          baseDate.getTime() + 2.25 * 60 * 60 * 1000
        ).toISOString(),
      },
      stage_summary: {
        overall_status:
          riskDecision === "Proceed"
            ? "Completed Successfully"
            : "Requires Review",
        next_steps:
          riskDecision === "Proceed"
            ? "Proceed to underwriting review"
            : "Manual underwriter review required",
        key_findings: [
          documentStatus === "Complete"
            ? "All required documents received"
            : "Document review pending",
          riskDecision === "Proceed"
            ? "Risk profile acceptable"
            : "Risk profile requires review",
          financialRecommendation === "Acceptable"
            ? "Financial metrics within guidelines"
            : "Financial metrics need review",
          lossRecommendation === "Acceptable"
            ? "Loss history favorable"
            : "Loss history concerning",
        ],
        completion_time: new Date(
          baseDate.getTime() + 3 * 60 * 60 * 1000
        ).toISOString(),
        processing_duration_hours: 3.0,
        evaluation_metadata: {
          rule_engine_status:
            evaluationResult?.results?.overallStatus ?? "Unknown",
          evaluation_id: evaluationResult?.evaluation_id,
          rule_version: evaluationResult?.rule_version,
        },
      },
    };

    return auditData;
  } catch (err) {
    console.error("Error creating audit data from evaluation:", err);
    return null;
  }
}

// --- Route factory ----------------------------------------------------------

export function createStage1Routes(config: AppConfig) {
  const app = new Hono();

  // GET /api/v2/submissions/:submissionId/stage1-audit
  app.get("/api/v2/submissions/:submissionId/stage1-audit", async (c) => {
    const submissionId = c.req.param("submissionId");

    try {
      console.info(
        `Stage1: Getting Stage 1 audit data for submission ${submissionId}`
      );

      const submissionDoc = await getSubmissionDocument(submissionId, config);
      if (!submissionDoc) {
        console.error(`Submission with ID ${submissionId} not found`);
        return c.json(
          { error: `Submission with ID ${submissionId} not found` },
          404
        );
      }

      const caseId = getCaseId(submissionDoc);
      const collectionName = config.mongo?.collection || "submissions";
      logCollectionUsage(
        collectionName,
        "stage1_audit",
        `case_id:${caseId}`
      );

      const evaluationResult = await findLatestEvaluation(submissionId);

      if (evaluationResult) {
        const auditData = createAuditDataFromEvaluation(
          submissionDoc,
          evaluationResult
        );

        if (auditData) {
          const response = {
            submission_id: submissionId,
            case_id: caseId,
            stage: "submission_risk_assessment_completed",
            audit_data: auditData,
            data_version: "comprehensive_evaluator",
          };

          console.info(
            `Stage1: Returning Stage 1 audit data from comprehensive evaluator for ${submissionId}`
          );
          return c.json(response);
        }
      }

      // Fallback
      console.warn(
        `Stage1: No evaluation found for ${submissionId}, returning fallback audit data`
      );

      const companyName = getCompanyName(submissionDoc) || "Unknown Company";

      const fallbackData = {
        document_tracking: {
          document_receipts: [],
          completeness_check: {
            status: "Pending",
            timestamp: new Date().toISOString(),
            missing_required: ["Evaluation not available"],
          },
        },
        message: `Comprehensive evaluation not yet available for ${companyName}. Please check back later.`,
      };

      return c.json({
        submission_id: submissionId,
        case_id: caseId,
        stage: "submission_risk_assessment",
        audit_data: fallbackData,
        data_version: "fallback",
      });
    } catch (err: any) {
      console.error("Error in Stage1 /stage1-audit:", err);
      return c.json(
        {
          submission_id: submissionId,
          stage: "submission_risk_assessment",
          audit_data: null,
          data_version: "error",
          error: err.message || String(err),
        },
        500
      );
    }
  });

  // GET /api/v2/submissions/:submissionId/stage1-status
  app.get("/api/v2/submissions/:submissionId/stage1-status", async (c) => {
    const submissionId = c.req.param("submissionId");

    try {
      console.info(
        `Stage1: Getting Stage 1 status for submission ${submissionId}`
      );

      const submissionDoc = await getSubmissionDocument(submissionId, config);
      if (!submissionDoc) {
        console.error(`Submission with ID ${submissionId} not found`);
        return c.json(
          { error: `Submission with ID ${submissionId} not found` },
          404
        );
      }

      const caseId = getCaseId(submissionDoc);
      const collectionName = config.mongo?.collection || "submissions";
      logCollectionUsage(
        collectionName,
        "stage1_status",
        `case_id:${caseId}`
      );

      const evaluationResult = await findLatestEvaluation(submissionId);

      let stage1Completed = false;
      let completionDate: string | null = null;
      let currentStage = "document_validation_in_progress";
      let evaluationStatus: string | null = null;

      if (evaluationResult) {
        stage1Completed = true;
        const rawCompletion = evaluationResult.evaluated_at;
        if (rawCompletion instanceof Date) {
          completionDate = rawCompletion.toISOString();
        } else if (typeof rawCompletion === "string") {
          completionDate = new Date(
            rawCompletion.replace("Z", "+00:00").replace(" ", "T")
          ).toISOString();
        }

        evaluationStatus =
          evaluationResult?.results?.overallStatus ?? "Unknown";

        if (evaluationStatus === "Compliant") {
          currentStage = "submission_risk_assessment_completed";
        } else if (
          evaluationStatus === "Non-Compliant" ||
          evaluationStatus === "At Risk"
        ) {
          currentStage = "manual_review_required";
        } else {
          currentStage = "evaluation_in_progress";
        }
      }

      const progressPercentage = stage1Completed ? 100 : 50;

      const response = {
        submission_id: submissionId,
        case_id: caseId,
        stage_1_completed: stage1Completed,
        completion_date: completionDate,
        current_stage: currentStage,
        progress_percentage: progressPercentage,
        evaluation_status: evaluationStatus,
        estimated_completion: stage1Completed
          ? null
          : new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      };

      console.info(
        `Stage1: Returning Stage 1 status for ${submissionId} - Completed: ${stage1Completed}`
      );
      return c.json(response);
    } catch (err: any) {
      console.error("Error in Stage1 /stage1-status:", err);
      return c.json(
        {
          submission_id: submissionId,
          stage_1_completed: false,
          completion_date: null,
          current_stage: "error",
          error: err.message || String(err),
        },
        500
      );
    }
  });

  return app;
}
