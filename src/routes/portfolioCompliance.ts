// src/routes/portfolioCompliance.ts
import { Hono } from "hono";
import type { AppConfig } from "../config";
import { getSourceDb, getInsuranceMonitoringDb } from "../db/mongodb";

async function getAllLatestSubmissionsCompatible(collectionName: string, limit = 100): Promise<any[]> {
  const db = getSourceDb();
  const collection = db.collection(collectionName);

  // Flask parity: BP_DATA/submissions_data => Initial-only + latest per case_id (history-aware)
  if (collectionName === "BP_DATA" || collectionName === "submissions_data") {
    const pipeline = [
      { $match: { submission_data: { $exists: true }, transaction_type: "Initial" } },
      { $sort: { case_id: 1, history_sequence_id: -1, created_on: -1, created_at: -1 } },
      { $group: { _id: "$case_id", latest_doc: { $first: "$$ROOT" } } },
      { $replaceRoot: { newRoot: "$latest_doc" } },
      { $sort: { created_on: -1, created_at: -1 } },
      { $limit: limit },
      { $project: { _id: 0 } },
    ];
    return await collection.aggregate(pipeline).toArray();
  }

  // Fallback parity for legacy collections
  return await collection
    .find(
      {
        $or: [{ submission_data: { $exists: true } }, { bp_parsed_response: { $exists: true } }],
      },
      { projection: { _id: 0 } }
    )
    .sort({ created_on: -1, created_at: -1 })
    .limit(limit)
    .toArray();
}

// ---------- Collection helpers ----------

function getSubmissionsCollection(config: AppConfig) {
  const db = getSourceDb();
  const name = config.mongo?.collection || "submissions";
  return db.collection(name);
}

function getAuditEvaluationsCollection() {
  const db = getInsuranceMonitoringDb();
  return db.collection("audit_evaluations");
}

function getAgentEvaluationsCollection() {
  const db = getInsuranceMonitoringDb();
  return db.collection("agent_evaluations");
}

// ---------- Compatibility helpers ----------

function getPrimaryId(doc: any): string | null {
  if (!doc) return null;
  return (
    doc.submissionId ||
    doc.submission_id ||
    doc.case_id ||
    doc.caseId ||
    doc.tx_id ||
    doc.transaction_id ||
    null
  );
}

function getCaseId(doc: any): string | null {
  if (!doc) return null;
  return doc.case_id || doc.caseId || null;
}

function extractSubmissionData(raw: any) {
  if (!raw) return {};
  return {
    company_name:
      raw.company_name ||
      raw.insured_name ||
      raw.insuredName ||
      raw.customer_name ||
      "Unknown",
    industry_description:
      raw.industry_description ||
      raw.industryDescription ||
      raw.naics_description ||
      "",
  };
}

// ---------- Status helpers ----------

function normalizeStatus(status: any): string {
  if (!status) return "not-evaluated";

  const normalized = String(status).toLowerCase().trim();
  const clean = normalized.replace(/[\s\-_]/g, "");

  console.debug(
    `STATUS: Normalizing '${status}' -> '${normalized}' -> '${clean}'`
  );

  // Shell / lifecycle statuses
  if (normalized.includes("not_started") || normalized.includes("notstarted")) {
    return "not-evaluated";
  }
  if (
    normalized.includes("evaluating") ||
    normalized.includes("evaluation_in_progress") ||
    normalized.includes("evaluationinprogress")
  ) {
    return "evaluating";
  }
  if (normalized.includes("completed") && !normalized.includes("non")) {
    return "completed";
  }
  if (normalized.includes("failed")) {
    return "failed";
  }

  // At-risk variants
  if (
    ["atrisk", "risk", "warning", "caution", "medium", "yellow", "concern"].some(
      (v) => clean.includes(v)
    )
  ) {
    return "at-risk";
  }

  // Non-compliant variants
  if (
    ["noncompliant", "fail", "failed", "violation", "critical", "high", "red", "issue"].some(
      (v) => clean.includes(v)
    )
  ) {
    return "non-compliant";
  }

  // Compliant variants
  if (clean.includes("compliant") && !clean.includes("non")) {
    return "compliant";
  }

  // Legacy / pending
  if (
    normalized.includes("under_review") ||
    normalized.includes("underreview") ||
    normalized.includes("under review")
  ) {
    return "under-review";
  }
  if (normalized.includes("pending")) {
    return "pending";
  }
  if (normalized.includes("submitted")) {
    return "submitted";
  }

  console.warn(
    `STATUS: Unknown status variant: '${status}' -> defaulting to 'not-evaluated'`
  );
  return "not-evaluated";
}

function extractCheckStatusWithDebug(
  check: any,
  submissionId: string,
  questionId: string
): { status: string; findings: string } {
  if (!check) {
    console.debug(`DEBUG: ${submissionId} -> ${questionId}: No check data`);
    return { status: "not-evaluated", findings: "No check data" };
  }

  const statusFields = [
    "status",
    "compliance_status",
    "result",
    "outcome",
    "evaluation_result",
    "check_status",
    "assessment_result",
    "verdict",
    "conclusion",
    "finding_status",
  ];

  let rawStatus: any = null;
  let statusFieldUsed: string | null = null;

  for (const field of statusFields) {
    if (
      Object.prototype.hasOwnProperty.call(check, field) &&
      check[field] !== null &&
      String(check[field]).trim() !== ""
    ) {
      rawStatus = check[field];
      statusFieldUsed = field;
      break;
    }
  }

  if (!rawStatus) {
    console.debug(
      `DEBUG: ${submissionId} -> ${questionId}: No status found in fields ${statusFields.join(
        ", "
      )}`
    );
    console.debug(
      `DEBUG: Available check fields: ${Object.keys(check).join(", ")}`
    );
    return { status: "not-evaluated", findings: "No status field found" };
  }

  const normalizedStatus = normalizeStatus(rawStatus);

  const findingsFields = [
    "findings",
    "description",
    "details",
    "reason",
    "explanation",
    "notes",
    "comment",
  ];
  let findings: string | null = null;

  for (const field of findingsFields) {
    if (check[field]) {
      findings = String(check[field]);
      break;
    }
  }

  if (!findings) {
    findings = `Status: ${rawStatus}`;
  }

  console.debug(
    `DEBUG: ${submissionId} -> ${questionId}: '${rawStatus}' (${statusFieldUsed}) -> '${normalizedStatus}'`
  );

  return { status: normalizedStatus, findings };
}

function mapSubmissionToComplianceStatus(submission: { status?: any }): string {
  const normalized = normalizeStatus(submission.status ?? "unknown");
  if (normalized === "compliant") return "compliant";
  if (normalized === "at-risk") return "at-risk";
  if (normalized === "non-compliant") return "non-compliant";
  return "not-evaluated";
}

// ---------- Category mapping & portfolio load ----------

async function getQuestionCategoryMapping() {
  try {
    console.info("MAPPING: Starting enhanced category mapping analysis...");

    const agentCollection = getAgentEvaluationsCollection();
    const auditCollection = getAuditEvaluationsCollection();

    const agentEvaluations = await agentCollection
      .find({}, { projection: { checks_performed: 1, submission_id: 1 } })
      .toArray();

    const ruleEvaluations = await auditCollection
      .find({}, { projection: { checks_performed: 1, submission_id: 1 } })
      .toArray();

    console.info(
      `MAPPING: Found ${agentEvaluations.length} agent evaluations, ${ruleEvaluations.length} rule evaluations`
    );

    const categoriesAnalysis: Record<string, Set<string>> = {};
    const allCategories = new Set<string>();

    const addCategory = (category: string, submissionId: string) => {
      allCategories.add(category);
      if (!categoriesAnalysis[category]) {
        categoriesAnalysis[category] = new Set();
      }
      categoriesAnalysis[category].add(submissionId);
    };

    for (const agentEval of agentEvaluations) {
      const submissionId = (agentEval as any).submission_id ?? "unknown";
      const checks = (agentEval as any).checks_performed || [];
      for (const check of checks) {
        if (check && check.category) {
          addCategory(check.category, submissionId);
        }
      }
    }

    for (const ruleEval of ruleEvaluations) {
      const submissionId = (ruleEval as any).submission_id ?? "unknown";
      const checks = (ruleEval as any).checks_performed || [];
      for (const check of checks) {
        if (check && check.category) {
          addCategory(check.category, submissionId);
        }
      }
    }

    console.info("MAPPING: Category analysis results:");
    for (const [category, submissionIds] of Object.entries(categoriesAnalysis)) {
      console.info(
        `  '${category}': used in ${submissionIds.size} submissions`
      );
    }

    const questionMapping: Record<string, string[]> = {
      "doc-completeness": [],
      "industry-classification": [],
      "risk-appetite": [],
      "financial-strength": [],
      "loss-history": [],
      "risk-engineering": [],
      "cat-exposure": [],
    };

    for (const category of allCategories) {
      const lower = category.toLowerCase();
      const clean = lower.replace(/[\s\-_]/g, "");

      let mapped = false;

      if (
        ["document", "doc", "completeness", "complete"].some((t) =>
          clean.includes(t)
        )
      ) {
        questionMapping["doc-completeness"].push(category);
        mapped = true;
        console.info(`MAPPING: '${category}' -> doc-completeness`);
      } else if (
        ["industry", "classification", "classify", "sector"].some((t) =>
          clean.includes(t)
        )
      ) {
        questionMapping["industry-classification"].push(category);
        mapped = true;
        console.info(`MAPPING: '${category}' -> industry-classification`);
      } else if (
        ["financial", "finance", "strength", "fiscal", "economic"].some((t) =>
          clean.includes(t)
        )
      ) {
        questionMapping["financial-strength"].push(category);
        mapped = true;
        console.info(`MAPPING: '${category}' -> financial-strength`);
      } else if (
        ["loss", "history", "losses", "claims", "claim"].some((t) =>
          clean.includes(t)
        )
      ) {
        questionMapping["loss-history"].push(category);
        mapped = true;
        console.info(`MAPPING: '${category}' -> loss-history`);
      } else if (
        ["risk", "selection", "appetite", "property", "concentration", "portfolio"].some(
          (t) => clean.includes(t)
        )
      ) {
        questionMapping["risk-appetite"].push(category);
        mapped = true;
        console.info(`MAPPING: '${category}' -> risk-appetite`);
      } else if (
        ["engineering", "technical", "inspection"].some((t) =>
          clean.includes(t)
        )
      ) {
        questionMapping["risk-engineering"].push(category);
        mapped = true;
        console.info(`MAPPING: '${category}' -> risk-engineering`);
      } else if (
        ["cat", "catastrophe", "exposure", "natural", "disaster"].some((t) =>
          clean.includes(t)
        )
      ) {
        questionMapping["cat-exposure"].push(category);
        mapped = true;
        console.info(`MAPPING: '${category}' -> cat-exposure`);
      }

      if (!mapped) {
        console.warn(`MAPPING: Unmapped category: '${category}'`);
      }
    }

    const totalMappings = Object.values(questionMapping).reduce(
      (sum, arr) => sum + arr.length,
      0
    );

    console.info("MAPPING: Final mapping summary:");
    for (const [qid, categories] of Object.entries(questionMapping)) {
      console.info(`  ${qid}: ${categories.length} categories -> ${categories}`);
    }
    console.info(
      `MAPPING: Total ${totalMappings} category mappings across ${
        Object.keys(questionMapping).length
      } questions`
    );

    if (totalMappings > 0) {
      return questionMapping;
    }

    console.warn("MAPPING: No backend categories found, using fallback mapping");
    return {
      "doc-completeness": ["Document Completeness"],
      "industry-classification": ["Industry Classification"],
      "risk-appetite": ["Risk Selection", "Property Concentration"],
      "financial-strength": ["Financial Strength"],
      "loss-history": ["Loss History"],
      "risk-engineering": [],
      "cat-exposure": [],
    };
  } catch (err) {
    console.error("MAPPING: Error in enhanced category mapping:", err);
    return {
      "doc-completeness": ["Document Completeness"],
      "industry-classification": ["Industry Classification"],
      "risk-appetite": ["Risk Selection", "Property Concentration"],
      "financial-strength": ["Financial Strength"],
      "loss-history": ["Loss History"],
      "risk-engineering": [],
      "cat-exposure": [],
    };
  }
}

async function getPortfolioSubmissions(config: AppConfig) {
  try {
    console.info("PORTFOLIO: Starting enhanced submission retrieval...");

    const collectionName =
      process.env.MONGODB_COLLECTION || config.mongo?.collection || "submissions";

    // ✅ Flask parity: latest Initial per case_id (for BP_DATA/submissions_data)
    const rawSubmissions = await getAllLatestSubmissionsCompatible(collectionName, 100);

    console.info(`PORTFOLIO: Found ${rawSubmissions.length} raw submissions`);

    const agentCollection = getAgentEvaluationsCollection();
    const auditCollection = getAuditEvaluationsCollection();

    // ✅ Sort so “latest wins” (Flask parity)
    const evalSort = {
      guideline_effective_date: -1,
      evaluation_date: -1,
      evaluated_at: -1,
      evaluation_timestamp: -1,
      updated_at: -1,
      updated_on: -1,
      created_at: -1,
      created_on: -1,
    } as any;

    const agentEvaluations = await agentCollection
      .find(
        {},
        {
          projection: {
            _id: 0,
            submission_id: 1,
            case_id: 1,
            checks_performed: 1,
            agent_reasoning: 1,
            guideline_effective_date: 1,
            evaluation_date: 1,
            evaluated_at: 1,
            evaluation_timestamp: 1,
            updated_at: 1,
            updated_on: 1,
            created_at: 1,
            created_on: 1,
          },
        }
      )
      .sort(evalSort)
      .toArray();

    const ruleEvaluations = await auditCollection
      .find(
        {},
        {
          projection: {
            _id: 0,
            submission_id: 1,
            case_id: 1,
            checks_performed: 1,
            guideline_effective_date: 1,
            evaluation_date: 1,
            evaluated_at: 1,
            evaluation_timestamp: 1,
            updated_at: 1,
            updated_on: 1,
            created_at: 1,
            created_on: 1,
          },
        }
      )
      .sort(evalSort)
      .toArray();

    console.info(
      `PORTFOLIO: Found ${agentEvaluations.length} agent evaluations, ${ruleEvaluations.length} rule evaluations`
    );

    // ✅ Build “latest eval per id” maps (first seen is latest because we sorted DESC)
    const agentById = new Map<string, any>();
    for (const ev of agentEvaluations) {
      const sid = (ev as any).submission_id;
      const cid = (ev as any).case_id;
      if (sid && !agentById.has(sid)) agentById.set(sid, ev);
      if (cid && !agentById.has(cid)) agentById.set(cid, ev);
    }

    const ruleById = new Map<string, any>();
    for (const ev of ruleEvaluations) {
      const sid = (ev as any).submission_id;
      const cid = (ev as any).case_id;
      if (sid && !ruleById.has(sid)) ruleById.set(sid, ev);
      if (cid && !ruleById.has(cid)) ruleById.set(cid, ev);
    }

    const submissionsWithEvaluations: any[] = [];

    for (const submissionDoc of rawSubmissions) {
      const submissionId = getPrimaryId(submissionDoc);
      const caseId = getCaseId(submissionDoc);

      if (!submissionId && !caseId) continue;

      // ✅ O(1) lookup, latest only
      const agentEval = (submissionId && agentById.get(submissionId)) || (caseId && agentById.get(caseId)) || null;
      const ruleEval = (submissionId && ruleById.get(submissionId)) || (caseId && ruleById.get(caseId)) || null;

      const evaluation = agentEval || ruleEval;
      const evaluationType = agentEval ? "agent" : ruleEval ? "rule_engine" : null;

      submissionsWithEvaluations.push({
        submission_id: submissionId || caseId,
        raw_submission: submissionDoc,
        evaluation,
        evaluation_type: evaluationType,
        has_evaluation: !!evaluation,
      });
    }

    console.info(`PORTFOLIO: Processed ${submissionsWithEvaluations.length} submissions`);
    console.info(
      `PORTFOLIO: ${submissionsWithEvaluations.filter((s) => s.has_evaluation).length} have evaluations`
    );

    return submissionsWithEvaluations;
  } catch (err) {
    console.error("PORTFOLIO: Error in enhanced submission retrieval:", err);
    return [];
  }
}

// ---------- Metrics helpers ----------

function calculateQuestionMetrics(
  submissionsData: any[],
  questionMapping: Record<string, string[]>
) {
  try {
    console.info(
      "PORTFOLIO: Starting enhanced question metrics calculation..."
    );

    const questionMetrics: Record<string, { [status: string]: number }> = {};
    const detailedResults: Record<string, any[]> = {};

    for (const questionId of Object.keys(questionMapping)) {
      questionMetrics[questionId] = {
        compliant: 0,
        "at-risk": 0,
        "non-compliant": 0,
        "not-evaluated": 0,
      };
      detailedResults[questionId] = [];
    }

    for (const submissionData of submissionsData) {
      const evaluation = submissionData.evaluation;
      const submissionId = submissionData.submission_id;

      if (!evaluation) {
        for (const qid of Object.keys(questionMapping)) {
          questionMetrics[qid]["not-evaluated"] += 1;
          detailedResults[qid].push({
            submission_id: submissionId,
            status: "not-evaluated",
            reason: "no_evaluation",
          });
        }
        continue;
      }

      const checksData = evaluation.checks_performed || [];
      console.debug(
        `METRICS: ${submissionId} has ${checksData ? checksData.length : 0} checks`
      );

      for (const [questionId, categories] of Object.entries(questionMapping)) {
        if (!categories || categories.length === 0) {
          questionMetrics[questionId]["not-evaluated"] += 1;
          detailedResults[questionId].push({
            submission_id: submissionId,
            status: "not-evaluated",
            reason: "stage_2_not_implemented",
          });
          continue;
        }

        const relevantChecks: any[] = [];
        for (const check of checksData) {
          if (check && check.category && categories.includes(check.category)) {
            relevantChecks.push(check);
            console.debug(
              `METRICS: ${submissionId} -> ${questionId}: Found matching check '${check.category}'`
            );
          }
        }

        if (relevantChecks.length > 0) {
          const checkStatuses: string[] = [];
          for (const check of relevantChecks) {
            const { status } = extractCheckStatusWithDebug(
              check,
              submissionId,
              questionId
            );
            checkStatuses.push(status);
          }

          console.debug(
            `METRICS: ${submissionId} -> ${questionId}: Check statuses: ${checkStatuses.join(
              ", "
            )}`
          );

          let finalStatus = "not-evaluated";
          if (checkStatuses.includes("non-compliant")) {
            finalStatus = "non-compliant";
          } else if (checkStatuses.includes("at-risk")) {
            finalStatus = "at-risk";
          } else if (checkStatuses.includes("compliant")) {
            finalStatus = "compliant";
          }

          questionMetrics[questionId][finalStatus] += 1;
          detailedResults[questionId].push({
            submission_id: submissionId,
            status: finalStatus,
            reason: "check_based",
            check_statuses: checkStatuses,
          });
        } else {
          questionMetrics[questionId]["not-evaluated"] += 1;
          detailedResults[questionId].push({
            submission_id: submissionId,
            status: "not-evaluated",
            reason: "no_matching_checks",
            categories_expected: categories,
          });
          console.debug(
            `METRICS: ${submissionId} -> ${questionId}: No matching checks for categories ${categories.join(
              ", "
            )}`
          );
        }
      }
    }

    console.info("PORTFOLIO: Final question metrics:");
    for (const [qid, metrics] of Object.entries(questionMetrics)) {
      const total = Object.values(metrics).reduce((a, b) => a + b, 0);
      console.info(`  ${qid}: ${total} submissions ->`, metrics);
    }

    return questionMetrics;
  } catch (err) {
    console.error(
      "PORTFOLIO: Error in enhanced question metrics calculation:",
      err
    );
    return {};
  }
}

function calculateStageMetrics(submissionsData: any[]) {
  try {
    const stageMetrics: Record<string, { [status: string]: number }> = {
      stage_1: {
        compliant: 0,
        "at-risk": 0,
        "non-compliant": 0,
        "not-evaluated": 0,
      },
      stage_2: {
        compliant: 0,
        "at-risk": 0,
        "non-compliant": 0,
        "not-evaluated": 0,
      },
    };

    for (const submissionData of submissionsData) {
      const evaluation = submissionData.evaluation;
      const submissionId = submissionData.submission_id;

      if (evaluation) {
        let overallStatus = "unknown";

        if (
          submissionData.evaluation_type === "agent" &&
          evaluation.agent_reasoning
        ) {
          overallStatus =
            evaluation.agent_reasoning.overall_status ?? "unknown";
        } else {
          overallStatus = submissionData.raw_submission?.status ?? "unknown";
        }

        const complianceStatus = mapSubmissionToComplianceStatus({
          status: overallStatus,
        });

        stageMetrics.stage_1[complianceStatus] += 1;
        console.debug(
          `STAGE: ${submissionId} -> Stage 1: ${overallStatus} -> ${complianceStatus}`
        );
      } else {
        stageMetrics.stage_1["not-evaluated"] += 1;
        console.debug(`STAGE: ${submissionId} -> Stage 1: not-evaluated`);
      }

      // Stage 2 not implemented yet
      stageMetrics.stage_2["not-evaluated"] += 1;
    }

    console.info("PORTFOLIO: Stage metrics calculated:", stageMetrics);
    return stageMetrics;
  } catch (err) {
    console.error("PORTFOLIO: Error calculating stage metrics:", err);
    return {};
  }
}

// ---------- Route factory ----------

export function createPortfolioComplianceRoutes(config: AppConfig) {
  const app = new Hono();

  // GET /api/compliance/portfolio-metrics
  app.get("/api/compliance/portfolio-metrics", async (c: any) => {
    try {
      console.info("PORTFOLIO API: Enhanced portfolio metrics requested");

      const submissionsData = await getPortfolioSubmissions(config);

      if (!submissionsData || submissionsData.length === 0) {
        return c.json({
          total_submissions: 0,
          evaluated_submissions: 0,
          pending_submissions: 0,
          overall_metrics: {
            compliant: 0,
            "at-risk": 0,
            "non-compliant": 0,
            "not-evaluated": 0,
          },
          evaluation_coverage: 0.0,
          data_source: "no_data",
        });
      }

      const totalSubmissions = submissionsData.length;
      const evaluatedSubmissions = submissionsData.filter(
        (s) => s.has_evaluation
      ).length;
      const pendingSubmissions = totalSubmissions - evaluatedSubmissions;

      const overallMetrics: Record<string, number> = {
        compliant: 0,
        "at-risk": 0,
        "non-compliant": 0,
        "not-evaluated": 0,
      };

      for (const submissionData of submissionsData) {
        const evaluation = submissionData.evaluation;
        const submissionId = submissionData.submission_id;

        if (evaluation) {
          let overallStatus = "unknown";

          if (
            submissionData.evaluation_type === "agent" &&
            evaluation.agent_reasoning
          ) {
            overallStatus =
              evaluation.agent_reasoning.overall_status ?? "unknown";
          } else {
            overallStatus =
              submissionData.raw_submission?.status ?? "unknown";
          }

          const complianceStatus = mapSubmissionToComplianceStatus({
            status: overallStatus,
          });

          overallMetrics[complianceStatus] += 1;

          console.debug(
            `PORTFOLIO: ${submissionId}: ${overallStatus} -> ${complianceStatus}`
          );
        } else {
          overallMetrics["not-evaluated"] += 1;
          console.debug(`PORTFOLIO: ${submissionId}: not-evaluated`);
        }
      }

      const evaluationCoverage =
        totalSubmissions > 0
          ? (evaluatedSubmissions / totalSubmissions) * 100
          : 0;

      return c.json({
        total_submissions: totalSubmissions,
        evaluated_submissions: evaluatedSubmissions,
        pending_submissions: pendingSubmissions,
        overall_metrics: overallMetrics,
        evaluation_coverage: Number(evaluationCoverage.toFixed(1)),
        data_source: "enhanced_backend_aggregation",
        timestamp: new Date().toISOString(),
        version: "2.0-enhanced",
      });
    } catch (err: any) {
      console.error(
        "PORTFOLIO API: Error in enhanced portfolio metrics:",
        err
      );
      return c.json(
        {
          error: "Failed to calculate portfolio metrics",
          details: err.message || String(err),
        },
        500
      );
    }
  });

  // GET /api/compliance/question-metrics
  app.get("/api/compliance/question-metrics", async (c: any) => {
    try {
      console.info("PORTFOLIO API: Enhanced question metrics requested");

      const submissionsData = await getPortfolioSubmissions(config);
      const questionMapping = await getQuestionCategoryMapping();

      if (!submissionsData || submissionsData.length === 0) {
        const emptyMetrics: Record<string, { [status: string]: number }> = {};
        for (const qid of Object.keys(questionMapping)) {
          emptyMetrics[qid] = {
            compliant: 0,
            "at-risk": 0,
            "non-compliant": 0,
            "not-evaluated": 0,
          };
        }

        return c.json({
          question_metrics: emptyMetrics,
          category_mapping: questionMapping,
          total_submissions: 0,
          data_source: "no_data",
        });
      }

      const questionMetrics = calculateQuestionMetrics(
        submissionsData,
        questionMapping
      );

      return c.json({
        question_metrics: questionMetrics,
        category_mapping: questionMapping,
        total_submissions: submissionsData.length,
        data_source: "enhanced_backend_aggregation",
        timestamp: new Date().toISOString(),
        version: "2.0-enhanced",
      });
    } catch (err: any) {
      console.error(
        "PORTFOLIO API: Error in enhanced question metrics:",
        err
      );
      return c.json(
        {
          error: "Failed to calculate question metrics",
          details: err.message || String(err),
        },
        500
      );
    }
  });

  // GET /api/compliance/stage-metrics
  app.get("/api/compliance/stage-metrics", async (c: any) => {
    try {
      console.info("PORTFOLIO API: Enhanced stage metrics requested");

      const submissionsData = await getPortfolioSubmissions(config);

      if (!submissionsData || submissionsData.length === 0) {
        return c.json({
          stage_metrics: {
            stage_1: {
              compliant: 0,
              "at-risk": 0,
              "non-compliant": 0,
              "not-evaluated": 0,
            },
            stage_2: {
              compliant: 0,
              "at-risk": 0,
              "non-compliant": 0,
              "not-evaluated": 0,
            },
          },
          stage_definitions: {
            stage_1: "Submission Risk Assessment",
            stage_2: "Risk Engineering & Technical Assessment",
          },
          total_submissions: 0,
          data_source: "no_data",
        });
      }

      const stageMetrics = calculateStageMetrics(submissionsData);

      return c.json({
        stage_metrics: stageMetrics,
        stage_definitions: {
          stage_1: "Submission Risk Assessment",
          stage_2: "Risk Engineering & Technical Assessment",
        },
        total_submissions: submissionsData.length,
        data_source: "enhanced_backend_aggregation",
        timestamp: new Date().toISOString(),
        version: "2.0-enhanced",
      });
    } catch (err: any) {
      console.error(
        "PORTFOLIO API: Error in enhanced stage metrics:",
        err
      );
      return c.json(
        {
          error: "Failed to calculate stage metrics",
          details: err.message || String(err),
        },
        500
      );
    }
  });

  // GET /api/compliance/category-mapping
  app.get("/api/compliance/category-mapping", async (c: any) => {
    try {
      console.info("PORTFOLIO API: Enhanced category mapping requested");
      const questionMapping = await getQuestionCategoryMapping();

      const stage1Questions = Object.entries(questionMapping)
        .filter(([, cats]) => cats && cats.length > 0)
        .map(([qid]) => qid);

      const stage2Questions = Object.entries(questionMapping)
        .filter(([, cats]) => !cats || cats.length === 0)
        .map(([qid]) => qid);

      return c.json({
        category_mapping: questionMapping,
        questions_supported: Object.keys(questionMapping),
        stage_1_questions: stage1Questions,
        stage_2_questions: stage2Questions,
        data_source: "enhanced_backend_evaluation_analysis",
        timestamp: new Date().toISOString(),
        version: "2.0-enhanced",
      });
    } catch (err: any) {
      console.error(
        "PORTFOLIO API: Error in enhanced category mapping:",
        err
      );
      return c.json(
        {
          error: "Failed to get category mapping",
          details: err.message || String(err),
        },
        500
      );
    }
  });

  // POST /api/compliance/affected-submissions
  app.post("/api/compliance/affected-submissions", async (c: any) => {
    try {
      const body = (await c.req.json()) as {
        question_id?: string;
        status_filter?: string;
      };

      const questionId = body.question_id;
      const statusFilter = body.status_filter || "all";

      console.info(
        `PORTFOLIO API: Enhanced affected submissions requested for question ${questionId}`
      );

      if (!questionId) {
        return c.json({ error: "question_id is required" }, 400);
      }

      const submissionsData = await getPortfolioSubmissions(config);
      const questionMapping = await getQuestionCategoryMapping();

      if (!questionMapping[questionId]) {
        return c.json(
          { error: `Unknown question_id: ${questionId}` },
          400
        );
      }

      const categories = questionMapping[questionId];
      const affectedSubmissions: any[] = [];

      for (const submissionData of submissionsData) {
        const submissionId = submissionData.submission_id;
        const evaluation = submissionData.evaluation;

        let status = "not-evaluated";
        let findings = "";

        if (!categories || categories.length === 0) {
          status = "not-evaluated";
          findings = "Stage 2 evaluations not yet implemented";
        } else if (!evaluation) {
          status = "not-evaluated";
          findings = "No evaluation found";
        } else {
          const checksData = evaluation.checks_performed || [];
          const relevantChecks: any[] = [];

          for (const check of checksData) {
            if (check && check.category && categories.includes(check.category)) {
              relevantChecks.push(check);
            }
          }

          if (relevantChecks.length > 0) {
            const checkStatuses: string[] = [];
            const allFindings: string[] = [];

            for (const check of relevantChecks) {
              const { status: s, findings: f } = extractCheckStatusWithDebug(
                check,
                submissionId,
                questionId
              );
              checkStatuses.push(s);
              if (f) allFindings.push(f);
            }

            if (checkStatuses.includes("non-compliant")) {
              status = "non-compliant";
            } else if (checkStatuses.includes("at-risk")) {
              status = "at-risk";
            } else if (checkStatuses.includes("compliant")) {
              status = "compliant";
            } else {
              status = "not-evaluated";
            }

            findings =
              allFindings.length > 0
                ? allFindings.join("; ")
                : `Status: ${status}`;
          } else {
            status = "not-evaluated";
            findings = `No checks found for categories: ${categories.join(
              ", "
            )}`;
          }
        }

        if (statusFilter !== "all" && status !== statusFilter) {
          continue;
        }

        const rawSub = submissionData.raw_submission;
        const extracted = extractSubmissionData(rawSub);

        affectedSubmissions.push({
          submission_id: submissionId,
          insured_name: extracted.company_name ?? "Unknown",
          industry_description: extracted.industry_description ?? "Unknown",
          status,
          findings,
          evaluation_type: submissionData.evaluation_type,
          has_evaluation: submissionData.has_evaluation ?? false,
        });
      }

      return c.json({
        question_id: questionId,
        status_filter: statusFilter,
        affected_submissions: affectedSubmissions,
        total_affected: affectedSubmissions.length,
        categories,
        data_source: "enhanced_backend_analysis",
        timestamp: new Date().toISOString(),
        version: "2.0-enhanced",
      });
    } catch (err: any) {
      console.error(
        "PORTFOLIO API: Error in enhanced affected submissions:",
        err
      );
      return c.json(
        {
          error: "Failed to get affected submissions",
          details: err.message || String(err),
        },
        500
      );
    }
  });

  // GET /api/compliance/aggregated-question-metrics
  app.get("/api/compliance/aggregated-question-metrics", async (c: any) => {
    try {
      console.info(
        "PORTFOLIO API: Aggregated question metrics requested for banner"
      );

      const submissionsData = await getPortfolioSubmissions(config);
      const questionMapping = await getQuestionCategoryMapping();

      if (!submissionsData || submissionsData.length === 0) {
        return c.json({
          aggregated_metrics: {
            compliant: 0,
            "at-risk": 0,
            "non-compliant": 0,
            "not-evaluated": 0,
          },
          total_question_evaluations: 0,
          implemented_questions: 0,
          data_source: "no_data",
        });
      }

      const questionMetrics = calculateQuestionMetrics(
        submissionsData,
        questionMapping
      );

      const implementedQuestions = Object.entries(questionMapping)
        .filter(([, cats]) => cats && cats.length > 0)
        .map(([qid]) => qid);

      const aggregatedMetrics: Record<string, number> = {
        compliant: 0,
        "at-risk": 0,
        "non-compliant": 0,
        "not-evaluated": 0,
      };

      let totalEvaluations = 0;

      for (const qid of implementedQuestions) {
        const metrics = questionMetrics[qid];
        if (!metrics) continue;

        for (const [status, count] of Object.entries(metrics)) {
          aggregatedMetrics[status] =
            (aggregatedMetrics[status] ?? 0) + count;
          totalEvaluations += count;
        }
      }

      return c.json({
        aggregated_metrics: aggregatedMetrics,
        total_question_evaluations: totalEvaluations,
        implemented_questions: implementedQuestions.length,
        question_breakdown: Object.fromEntries(
          implementedQuestions.map((qid) => [qid, questionMetrics[qid] || {}])
        ),
        data_source: "aggregated_question_level",
        timestamp: new Date().toISOString(),
        version: "2.0-enhanced",
      });
    } catch (err: any) {
      console.error(
        "PORTFOLIO API: Error in aggregated question metrics:",
        err
      );
      return c.json(
        {
          error: "Failed to calculate aggregated question metrics",
          details: err.message || String(err),
        },
        500
      );
    }
  });

  // GET /api/compliance/debug/:submissionId
  app.get("/api/compliance/debug/:submissionId", async (c: any) => {
    try {
      const submissionId = c.req.param("submissionId");
      console.info(
        `DEBUG API: Status analysis requested for ${submissionId}`
      );

      const submissionsData = await getPortfolioSubmissions(config);
      const questionMapping = await getQuestionCategoryMapping();

      const target = submissionsData.find(
        (s) => s.submission_id === submissionId
      );
      if (!target) {
        return c.json(
          { error: `Submission ${submissionId} not found` },
          404
        );
      }

      const debugInfo: any = {
        submission_id: submissionId,
        has_evaluation: target.has_evaluation ?? false,
        evaluation_type: target.evaluation_type,
        questions_analysis: {},
        raw_checks: [],
        category_mapping: questionMapping,
      };

      const evaluation = target.evaluation;
      if (evaluation) {
        const checksData = evaluation.checks_performed || [];
        debugInfo.raw_checks = checksData;

        for (const [questionId, categories] of Object.entries(
          questionMapping
        )) {
          const questionAnalysis: any = {
            categories_expected: categories,
            relevant_checks: [],
            final_status: "not-evaluated",
            status_reasoning: [] as string[],
          };

          if (!categories || categories.length === 0) {
            questionAnalysis.final_status = "not-evaluated";
            questionAnalysis.status_reasoning.push("Stage 2 not implemented");
          } else {
            for (const check of checksData) {
              if (
                check &&
                check.category &&
                categories.includes(check.category)
              ) {
                const { status, findings } = extractCheckStatusWithDebug(
                  check,
                  submissionId,
                  questionId
                );
                questionAnalysis.relevant_checks.push({
                  category: check.category,
                  raw_status: check.status,
                  normalized_status: status,
                  findings,
                });
              }
            }

            if (questionAnalysis.relevant_checks.length > 0) {
              const statuses = questionAnalysis.relevant_checks.map(
                (c: any) => c.normalized_status
              );

              if (statuses.includes("non-compliant")) {
                questionAnalysis.final_status = "non-compliant";
              } else if (statuses.includes("at-risk")) {
                questionAnalysis.final_status = "at-risk";
              } else if (statuses.includes("compliant")) {
                questionAnalysis.final_status = "compliant";
              }

              questionAnalysis.status_reasoning.push(
                `Based on ${statuses.length} relevant checks: ${statuses.join(
                  ", "
                )}`
              );
            } else {
              questionAnalysis.status_reasoning.push(
                "No matching checks found"
              );
            }
          }

          debugInfo.questions_analysis[questionId] = questionAnalysis;
        }
      }

      return c.json(debugInfo);
    } catch (err: any) {
      console.error(
        "DEBUG API: Error analyzing submission status:",
        err
      );
      return c.json(
        {
          error: "Failed to analyze submission status",
          details: err.message || String(err),
        },
        500
      );
    }
  });

  // GET /api/compliance/health
  app.get("/api/compliance/health", async (c: any) => {
    try {
      const db = getSourceDb();
      const insuranceDb = getInsuranceMonitoringDb();

      const submissionsCount = (await getPortfolioSubmissions(config)).length;
      const questionMapping = await getQuestionCategoryMapping();

      return c.json({
        status: "ok",
        service: "Enhanced Portfolio Compliance Analytics API",
        timestamp: new Date().toISOString(),
        version: "2.0-enhanced",
        data_sources: {
          submissions_database: db.databaseName,
          insurance_monitoring_database: insuranceDb.databaseName,
          submissions_found: submissionsCount,
          questions_mapped: Object.keys(questionMapping).length,
        },
        endpoints: [
          "/api/compliance/portfolio-metrics",
          "/api/compliance/question-metrics",
          "/api/compliance/aggregated-question-metrics",
          "/api/compliance/stage-metrics",
          "/api/compliance/category-mapping",
          "/api/compliance/affected-submissions",
          "/api/compliance/debug/<submission_id>",
          "/api/compliance/health",
        ],
        features: [
          "enhanced_backend_driven_metrics",
          "improved_status_normalization",
          "comprehensive_category_mapping",
          "detailed_debugging_support",
          "frontend_consistency",
          "agent_evaluation_support",
          "rule_engine_fallback",
          "portfolio_level_analytics",
        ],
      });
    } catch (err: any) {
      return c.json(
        {
          status: "error",
          service: "Enhanced Portfolio Compliance Analytics API",
          error: err.message || String(err),
          timestamp: new Date().toISOString(),
        },
        500
      );
    }
  });

  return app;
}
