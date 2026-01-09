import { Hono } from "hono";
import type { AppConfig } from "../config";
import {
  getSourceDb,
  getInsuranceMonitoringDb,
  getAuditEvaluationsCollection,
} from "../db/mongodb";

// If you already ported data_compatibility utilities, use those instead.
// For now, we implement a local helper equivalent to get_submission_timestamp.
function getSubmissionTimestampFromDoc(submission: any): Date | null {
  if (!submission) return null;

  const candidates = [
    submission.submission_timestamp,
    submission.submissionDate,
    submission.created_at,
    submission.createdAt,
    submission.timestamp,
  ];

  for (const c of candidates) {
    if (!c) continue;
    if (c instanceof Date && !isNaN(c.getTime())) return c;
    if (typeof c === "string") {
      const d = new Date(c);
      if (!isNaN(d.getTime())) return d;
    }
  }

  return null;
}

function parseDate(value: any): Date | null {
  if (!value) return null;
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "string") {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

// ---------- Core helpers (TS equivalents of Python functions) ----------

async function getSubmissionEvaluationHistory(submissionId: string) {
  const insuranceDb = getInsuranceMonitoringDb();
  const auditCollection = getAuditEvaluationsCollection();

  // Agent evaluations
  const agentCollection = insuranceDb.collection("agent_evaluations");
  const agentEvaluations = await agentCollection
    .find(
      {
        $or: [{ submission_id: submissionId }, { case_id: submissionId }],
      },
      { projection: { _id: 0 } },
    )
    .sort({ guideline_effective_date: -1, evaluation_date: -1 })
    .toArray();

  // Rule-engine evaluations
  const ruleEvaluations = await auditCollection
    .find(
      {
        $or: [{ submission_id: submissionId }, { case_id: submissionId }],
      },
      { projection: { _id: 0 } },
    )
    .sort({ guideline_effective_date: -1, evaluated_at: -1 })
    .toArray();

  const all: any[] = [];

  // Agent → normalized entries
  for (const agentEval of agentEvaluations) {
    all.push({
      evaluation_id: agentEval.evaluation_id,
      submission_id: agentEval.submission_id,
      case_id: agentEval.case_id,
      evaluated_at: agentEval.evaluation_date,
      evaluation_type: "agent",
      engine_version: "AI Agent",
      overall_status:
        agentEval.agent_reasoning?.overall_status ?? "unknown",
      confidence_score: extractConfidenceScore(agentEval),
      checks_count: Array.isArray(agentEval.checks_performed)
        ? agentEval.checks_performed.length
        : 0,
      evaluation_data: agentEval,
      guideline_version: agentEval.guideline_version ?? "unknown",
      guideline_effective_date: agentEval.guideline_effective_date,
      guideline_change_type: agentEval.guideline_change_type,
      guideline_change_impact: agentEval.guideline_change_impact ?? "",
    });
  }

  // Rule-engine → normalized entries
  for (const ruleEval of ruleEvaluations) {
    all.push({
      evaluation_id: ruleEval.evaluation_id,
      submission_id: ruleEval.submission_id,
      case_id: ruleEval.case_id,
      evaluated_at: ruleEval.evaluated_at,
      evaluation_type: "rule_engine",
      engine_version: ruleEval.rule_version ?? "Database Rules",
      overall_status:
        ruleEval.agent_reasoning?.overall_status ?? "unknown",
      confidence_score: null,
      checks_count: Array.isArray(ruleEval.checks_performed)
        ? ruleEval.checks_performed.length
        : 0,
      evaluation_data: ruleEval,
      guideline_version: ruleEval.guideline_version ?? "unknown",
      guideline_effective_date: ruleEval.guideline_effective_date,
      guideline_change_type: ruleEval.guideline_change_type,
      guideline_change_impact: ruleEval.guideline_change_impact ?? "",
    });
  }

  // Sort by guideline_effective_date then evaluated_at (both desc)
  all.sort((a, b) => {
    const ga = parseDate(a.guideline_effective_date) ?? new Date(0);
    const gb = parseDate(b.guideline_effective_date) ?? new Date(0);
    if (ga.getTime() !== gb.getTime()) {
      return gb.getTime() - ga.getTime();
    }
    const ea = parseDate(a.evaluated_at) ?? new Date(0);
    const eb = parseDate(b.evaluated_at) ?? new Date(0);
    return eb.getTime() - ea.getTime();
  });

  return all;
}

function extractConfidenceScore(agentEvaluation: any): number | null {
  try {
    const summaryResponse = agentEvaluation.agent_auditsummary_response ?? {};
    const fullSummary = summaryResponse.full_summary as string | undefined;

    if (fullSummary) {
      const patterns = [
        /confidence_in_overall_evaluation:\s*([0-9.]+)%?/i,
        /CONFIDENCE LEVEL:\s*([0-9.]+)\s*\(([0-9]+)%\)/i,
        /confidence[:\s]+([0-9.]+)/i,
      ];
      for (const pattern of patterns) {
        const match = fullSummary.match(pattern);
        if (match && match[1]) {
          let confidenceStr = match[1].replace(/[^\d.]/g, "");
          if (confidenceStr) {
            const val = parseFloat(confidenceStr);
            if (!isNaN(val)) {
              return val > 1 ? val / 100 : val;
            }
          }
        }
      }
    }

    const parsedData = summaryResponse.parsed_data ?? {};
    if (parsedData.confidence_level != null) {
      const val = parseFloat(String(parsedData.confidence_level));
      if (!isNaN(val)) return val <= 1 ? val : val / 100;
    }

    const reasoning = agentEvaluation.agent_reasoning ?? {};
    if (reasoning.confidence_score != null) {
      const val = parseFloat(String(reasoning.confidence_score));
      if (!isNaN(val)) return val;
    }

    return null;
  } catch {
    return null;
  }
}

async function getAvailableRuleVersions() {
  const insuranceDb = getInsuranceMonitoringDb();
  const programsCollection = insuranceDb.collection("programs");

  const programs = await programsCollection
    .find({}, { projection: { _id: 0 } })
    .toArray();

  if (programs.length > 0) {
    return programs.map((program: any) => ({
      version_id: program.program_id ?? "GENERAL_LIABILITY_2024",
      created_at: program.created_at ?? "2024-01-01T00:00:00.000Z",
      created_by: program.created_by ?? "system",
      active_from: program.active_from ?? "2024-01-01T00:00:00.000Z",
      active_to: program.active_to ?? null,
      description:
        program.description ?? "General Liability Program Rules",
      change_summary:
        program.change_summary ?? ["Rule version from programs collection"],
      rules: {
        program_rules: program.rules ?? {},
        active: program.active ?? true,
      },
    }));
  }

  // Fallback demo versions (same as Python)
  return [
    {
      version_id: "v20240401_baseline",
      created_at: "2024-04-01T00:00:00.000Z",
      created_by: "admin@insurance.com",
      active_from: "2024-04-01T00:00:00.000Z",
      active_to: "2024-07-01T00:00:00.000Z",
      description: "Baseline rules - Initial rule configuration",
      change_summary: ["Initial baseline version"],
      rules: {
        naics_rules: {
          restricted_codes: ["238210", "238220"],
          require_review: ["236220", "722511"],
        },
        financial_rules: {
          min_revenue: 500000,
          min_years_in_business: 2,
        },
      },
    },
    {
      version_id: "v20240701_updated",
      created_at: "2024-07-01T00:00:00.000Z",
      created_by: "admin@insurance.com",
      active_from: "2024-07-01T00:00:00.000Z",
      active_to: null,
      description: "Updated rules - Enhanced risk criteria",
      change_summary: ["Added enhanced risk evaluation criteria"],
      rules: {
        naics_rules: {
          restricted_codes: ["238210", "238220"],
          require_review: ["236220", "722511", "611310"],
        },
        financial_rules: {
          min_revenue: 750000,
          min_years_in_business: 3,
        },
      },
    },
  ];
}

async function simulateHistoricalEvaluation(
  submissionId: string,
  timestamp: string,
  ruleVersion?: string,
) {
  const db = getSourceDb();
  const collectionName = (db as any).options?.collectionName ?? "submissions";
  const collection = db.collection(collectionName);

  const submissionDoc = await collection.findOne(
    {
      $or: [{ case_id: submissionId }, { tx_id: submissionId }],
    },
    { projection: { _id: 0 } },
  );

  if (!submissionDoc) {
    return {
      error: "submission_not_existed",
      message: `Submission ${submissionId} not found`,
      submission_created: null,
      requested_time: timestamp,
    };
  }

  const submissionTs = getSubmissionTimestampFromDoc(submissionDoc);
  const requestedTime = parseDate(timestamp);

  if (submissionTs && requestedTime && submissionTs > requestedTime) {
    return {
      error: "submission_not_existed",
      message:
        "Submission was created after the requested evaluation time",
      submission_created: submissionTs.toISOString(),
      requested_time: requestedTime.toISOString(),
    };
  }

  const ruleVersions = await getAvailableRuleVersions();
  let chosenVersion = ruleVersion;

  if (!chosenVersion && requestedTime) {
    for (const version of ruleVersions) {
      const activeFrom = parseDate(version.active_from);
      const activeTo = version.active_to
        ? parseDate(version.active_to)
        : null;
      if (!activeFrom) continue;

      if (activeTo) {
        if (activeFrom <= requestedTime && requestedTime <= activeTo) {
          chosenVersion = version.version_id;
          break;
        }
      } else if (activeFrom <= requestedTime) {
        chosenVersion = version.version_id;
      }
    }
  }

  return {
    evaluation_id: `historical-${submissionId}-${timestamp}`,
    submission_id: submissionId,
    case_id: submissionDoc.case_id,
    tx_id: submissionDoc.tx_id,
    evaluated_at: timestamp,
    rule_version: chosenVersion ?? "unknown",
    rule_config_used: {},
    evaluation_type: "historical_simulation",
    results: {
      submissionId: submissionId,
      caseId: submissionDoc.case_id,
      timestamp,
      overallStatus: "Simulated",
      checks: [
        {
          checkId: "historical-check-1",
          category: "Historical Analysis",
          status: "simulated",
          findings: `Historical evaluation simulation for ${
            chosenVersion ?? "unknown rule version"
          }`,
          timestamp,
        },
      ],
    },
    created_at: new Date().toISOString(),
    simulation_note:
      "This is a simulated historical evaluation based on available rule versions",
  };
}

function compareTwoEvaluations(submissionId: string, eval1: any, eval2: any) {
  const changes: any[] = [];

  const status1 = eval1.overall_status ?? "unknown";
  const status2 = eval2.overall_status ?? "unknown";
  if (status1 !== status2) {
    changes.push({
      type: "overall_status",
      from: status1,
      to: status2,
    });
  }

  const guideline1 = eval1.guideline_version ?? "unknown";
  const guideline2 = eval2.guideline_version ?? "unknown";
  if (guideline1 !== guideline2) {
    changes.push({
      type: "guideline_version",
      from: guideline1,
      to: guideline2,
      impact: eval2.guideline_change_impact ?? "Unknown impact",
      change_type: eval2.guideline_change_type ?? "Unknown change type",
    });
  }

  const checks1: any[] = eval1.evaluation_data?.checks_performed ?? [];
  const checks2: any[] = eval2.evaluation_data?.checks_performed ?? [];

  const map1 = new Map<string, any>();
  const map2 = new Map<string, any>();

  for (const c of checks1) {
    if (!c) continue;
    const key = String(c.category ?? "");
    if (key) map1.set(key, c);
  }
  for (const c of checks2) {
    if (!c) continue;
    const key = String(c.category ?? "");
    if (key) map2.set(key, c);
  }

  const allCategories = new Set([
    ...Array.from(map1.keys()),
    ...Array.from(map2.keys()),
  ]);

  for (const category of allCategories) {
    const c1 = map1.get(category);
    const c2 = map2.get(category);

    if (c1 && !c2) {
      changes.push({
        type: "check_removed",
        category,
        status: c1.status,
        findings: c1.findings,
      });
    } else if (!c1 && c2) {
      changes.push({
        type: "check_added",
        category,
        status: c2.status,
        findings: c2.findings,
      });
    } else if (c1 && c2) {
      const s1 = c1.status;
      const s2 = c2.status;
      if (s1 !== s2) {
        changes.push({
          type: "check_status",
          check_id: c2.check_id ?? category,
          category,
          from: s1,
          to: s2,
          from_findings: c1.findings,
          to_findings: c2.findings,
        });
      }
    }
  }

  const conf1 = eval1.confidence_score;
  const conf2 = eval2.confidence_score;
  if (
    typeof conf1 === "number" &&
    typeof conf2 === "number" &&
    Math.abs(conf1 - conf2) > 0.05
  ) {
    changes.push({
      type: "confidence_change",
      from: conf1,
      to: conf2,
      change: conf2 - conf1,
    });
  }

  return changes;
}

// ---------- Hono router factory ----------

export function createTimeStudyAnalyticsRoutes(config: AppConfig) {
  const app = new Hono();

  const ALLOW_ORIGIN = "http://localhost:3000";
  const baseHeaders = {
    "Access-Control-Allow-Origin": ALLOW_ORIGIN,
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Evaluation-Engine",
  } as const;

  const okOptions = (c: any) => c.text("", 200, baseHeaders);

  // OPTIONS routes (preflight)
  app.options("/api/v2/submissions/:submissionId/evaluation-history", okOptions);
  app.options("/api/v2/submissions/:submissionId/guideline-versions", okOptions);
  app.options(
    "/api/v2/submissions/:submissionId/guideline/:guidelineVersion/evaluation",
    okOptions,
  );
  app.options(
    "/api/v2/submissions/:submissionId/compare-guideline-versions",
    okOptions,
  );
  app.options("/api/v2/rule-versions", okOptions);
  app.options("/api/v2/time-study/evaluate", okOptions);
  app.options("/api/v2/time-study/compare", okOptions);
  app.options("/api/v2/submissions/:submissionId/compare-engines", okOptions);
  app.options("/api/v2/time-study/health", okOptions);

  // ---------- GET /evaluation-history ----------
  app.get("/api/v2/submissions/:submissionId/evaluation-history", async (c) => {
    try {
      const submissionId = c.req.param("submissionId");
      const history = await getSubmissionEvaluationHistory(submissionId);

      const evolutionMetrics = {
        total_evaluations: history.length,
        agent_evaluations: history.filter((e) => e.evaluation_type === "agent")
          .length,
        rule_engine_evaluations: history.filter(
          (e) => e.evaluation_type === "rule_engine",
        ).length,
        status_changes: 0,
        evaluation_span_days: 0,
        guideline_versions_used: new Set(
          history.map((e) => e.guideline_version ?? "unknown"),
        ).size,
        guideline_version_changes: 0,
      };

      if (history.length > 1) {
        const statuses = history.map((e) => e.overall_status);
        evolutionMetrics.status_changes =
          new Set(statuses).size - 1;

        const gv = history.map(
          (e) => e.guideline_version ?? "unknown",
        );
        const uniqueSequential: string[] = [];
        for (const v of gv) {
          if (!uniqueSequential.length || uniqueSequential[uniqueSequential.length - 1] !== v) {
            uniqueSequential.push(v);
          }
        }
        evolutionMetrics.guideline_version_changes =
          uniqueSequential.length - 1;

        const first = parseDate(history[0].evaluated_at);
        const last = parseDate(history[history.length - 1].evaluated_at);
        if (first && last) {
          evolutionMetrics.evaluation_span_days = Math.floor(
            (last.getTime() - first.getTime()) / (1000 * 60 * 60 * 24),
          );
        }
      }

      return c.json(
        {
          submission_id: submissionId,
          evaluation_history: history,
          evolution_metrics: evolutionMetrics,
          data_source:
            "backend_evaluation_collections_with_versioning",
          timestamp: new Date().toISOString(),
        },
        200,
        baseHeaders,
      );
    } catch (err: any) {
      console.error("TIME_STUDY API: evaluation-history error", err);
      return c.json(
        {
          error: "Failed to get evaluation history",
          details: err.message ?? String(err),
        },
        500,
        baseHeaders,
      );
    }
  });

  // ---------- GET /guideline-versions ----------
  app.get(
    "/api/v2/submissions/:submissionId/guideline-versions",
    async (c) => {
      try {
        const submissionId = c.req.param("submissionId");
        const history = await getSubmissionEvaluationHistory(submissionId);

        const versionsMap = new Map<string, any>();

        for (const evaluation of history) {
          const v = evaluation.guideline_version ?? "unknown";
          const existing = versionsMap.get(v);
          if (!existing) {
            versionsMap.set(v, evaluation);
          } else {
            const existingDate = parseDate(existing.evaluated_at);
            const newDate = parseDate(evaluation.evaluated_at);
            if (
              newDate &&
              (!existingDate || newDate.getTime() > existingDate.getTime())
            ) {
              versionsMap.set(v, evaluation);
            }
          }
        }

        const guidelineVersions = Array.from(versionsMap.entries()).map(
          ([version, evaluation]) => ({
            guideline_version: version,
            evaluation_id: evaluation.evaluation_id,
            evaluation_type: evaluation.evaluation_type,
            overall_status: evaluation.overall_status,
            evaluated_at: evaluation.evaluated_at,
            confidence_score: evaluation.confidence_score,
            checks_count: evaluation.checks_count ?? 0,
            guideline_effective_date: evaluation.guideline_effective_date,
            guideline_change_type: evaluation.guideline_change_type,
            guideline_change_impact:
              evaluation.guideline_change_impact ?? "",
            engine_version: evaluation.engine_version,
          }),
        );

        guidelineVersions.sort((a, b) => {
          const ga = parseDate(a.guideline_effective_date) ?? new Date(0);
          const gb = parseDate(b.guideline_effective_date) ?? new Date(0);
          return gb.getTime() - ga.getTime();
        });

        return c.json(
          {
            submission_id: submissionId,
            guideline_versions: guidelineVersions,
            total_versions: guidelineVersions.length,
            data_source: "evaluation_history_grouped_by_guideline",
            timestamp: new Date().toISOString(),
          },
          200,
          baseHeaders,
        );
      } catch (err: any) {
        console.error("TIME_STUDY API: guideline-versions error", err);
        return c.json(
          {
            error: "Failed to get guideline versions",
            details: err.message ?? String(err),
          },
          500,
          baseHeaders,
        );
      }
    },
  );

  // ---------- GET /guideline/:guidelineVersion/evaluation ----------
  app.get(
    "/api/v2/submissions/:submissionId/guideline/:guidelineVersion/evaluation",
    async (c) => {
      try {
        const submissionId = c.req.param("submissionId");
        const guidelineVersion = c.req.param("guidelineVersion");

        const history = await getSubmissionEvaluationHistory(submissionId);
        const target = history.find(
          (e) => e.guideline_version === guidelineVersion,
        );

        if (!target) {
          return c.json(
            {
              error: `No evaluation found for guideline version ${guidelineVersion}`,
              submission_id: submissionId,
              guideline_version: guidelineVersion,
            },
            404,
            baseHeaders,
          );
        }

        const allVersions = Array.from(
          new Set(
            history.map(
              (e) => e.guideline_version ?? "unknown",
            ),
          ),
        );
        const idx = allVersions.indexOf(guidelineVersion);

        const comparativeContext = {
          previous_version:
            idx > 0 ? allVersions[idx - 1] : null,
          next_version:
            idx >= 0 && idx < allVersions.length - 1
              ? allVersions[idx + 1]
              : null,
          total_versions: allVersions.length,
          version_position: idx >= 0 ? idx + 1 : null,
        };

        return c.json(
          {
            submission_id: submissionId,
            guideline_version: guidelineVersion,
            evaluation: target,
            comparative_context: comparativeContext,
            data_source: "version_specific_evaluation_with_context",
            timestamp: new Date().toISOString(),
          },
          200,
          baseHeaders,
        );
      } catch (err: any) {
        console.error(
          "TIME_STUDY API: guideline evaluation error",
          err,
        );
        return c.json(
          {
            error: "Failed to get evaluation for guideline version",
            details: err.message ?? String(err),
          },
          500,
          baseHeaders,
        );
      }
    },
  );

  // ---------- POST /compare-guideline-versions ----------
  app.post(
    "/api/v2/submissions/:submissionId/compare-guideline-versions",
    async (c) => {
      try {
        const submissionId = c.req.param("submissionId");
        const body = await c.req.json<{
          version1?: string;
          version2?: string;
        }>();

        const version1 = body.version1;
        const version2 = body.version2;

        if (!submissionId || !version1 || !version2) {
          return c.json(
            {
              error:
                "submission_id, version1, and version2 are required",
            },
            400,
            baseHeaders,
          );
        }

        const history = await getSubmissionEvaluationHistory(submissionId);

        const eval1 = history.find(
          (e) => e.guideline_version === version1,
        );
        const eval2 = history.find(
          (e) => e.guideline_version === version2,
        );

        if (!eval1 || !eval2) {
          const missing: string[] = [];
          if (!eval1) missing.push(version1);
          if (!eval2) missing.push(version2);

          return c.json(
            {
              error:
                "Missing evaluations for requested guideline versions",
              missing_versions: missing,
              available_versions: Array.from(
                new Set(
                  history.map(
                    (e) => e.guideline_version ?? "unknown",
                  ),
                ),
              ),
            },
            400,
            baseHeaders,
          );
        }

        const changes = compareTwoEvaluations(submissionId, eval1, eval2);

        const guidelineAnalysis = {
          version1_metadata: {
            version: version1,
            effective_date: eval1.guideline_effective_date,
            change_type: eval1.guideline_change_type,
            change_impact: eval1.guideline_change_impact ?? "",
          },
          version2_metadata: {
            version: version2,
            effective_date: eval2.guideline_effective_date,
            change_type: eval2.guideline_change_type,
            change_impact: eval2.guideline_change_impact ?? "",
          },
          guideline_driven_changes: changes.filter((c) =>
            ["guideline_version", "check_added", "check_removed"].includes(
              c.type,
            ),
          ).length,
          status_impact: changes.some(
            (c) => c.type === "overall_status",
          ),
          compliance_impact_summary:
            changes.length === 0
              ? "No significant impact"
              : "Changes detected",
        };

        return c.json(
          {
            submission_id: submissionId,
            comparison: {
              version1,
              version2,
              evaluation1: eval1,
              evaluation2: eval2,
              changes,
              guideline_analysis: guidelineAnalysis,
              summary: {
                total_changes: changes.length,
                status_changed: changes.some(
                  (c) => c.type === "overall_status",
                ),
                checks_changed: changes.filter((c) =>
                  ["check_status", "check_added", "check_removed"].includes(
                    c.type,
                  ),
                ).length,
                guideline_version_changed: changes.some(
                  (c) => c.type === "guideline_version",
                ),
                confidence_changed: changes.some(
                  (c) => c.type === "confidence_change",
                ),
              },
            },
            data_source: "guideline_version_comparison",
            timestamp: new Date().toISOString(),
          },
          200,
          baseHeaders,
        );
      } catch (err: any) {
        console.error(
          "TIME_STUDY API: compare-guideline-versions error",
          err,
        );
        return c.json(
          {
            error: "Failed to compare guideline versions",
            details: err.message ?? String(err),
          },
          500,
          baseHeaders,
        );
      }
    },
  );

  // ---------- GET /api/v2/rule-versions ----------
  app.get("/api/v2/rule-versions", async (c) => {
    try {
      const ruleVersions = await getAvailableRuleVersions();
      return c.json(
        {
          rule_versions: ruleVersions,
          total_versions: ruleVersions.length,
          data_source: "backend_programs_and_configs",
          timestamp: new Date().toISOString(),
        },
        200,
        baseHeaders,
      );
    } catch (err: any) {
      console.error("TIME_STUDY API: rule-versions error", err);
      return c.json(
        {
          error: "Failed to get rule versions",
          details: err.message ?? String(err),
        },
        500,
        baseHeaders,
      );
    }
  });

  // ---------- POST /time-study/evaluate ----------
  app.post("/api/v2/time-study/evaluate", async (c) => {
    try {
      const body = await c.req.json<{
        submission_id?: string;
        timestamp?: string;
        rule_version?: string;
      }>();

      const submissionId = body.submission_id;
      const timestamp = body.timestamp;
      const ruleVersion = body.rule_version;

      if (!submissionId || !timestamp) {
        return c.json(
          { error: "submission_id and timestamp are required" },
          400,
          baseHeaders,
        );
      }

      const history = await getSubmissionEvaluationHistory(submissionId);
      const targetTime = parseDate(timestamp);

      let closest: any = null;
      let minDiffMs = 60 * 60 * 1000; // 1h

      if (targetTime) {
        for (const evaluation of history) {
          const evalTime = parseDate(evaluation.evaluated_at);
          if (!evalTime) continue;
          const diff = Math.abs(evalTime.getTime() - targetTime.getTime());
          if (diff < minDiffMs) {
            minDiffMs = diff;
            closest = evaluation;
          }
        }
      }

      let result: any;

      if (closest && minDiffMs < 60 * 60 * 1000) {
        result = {
          evaluation_id: closest.evaluation_id,
          submission_id: submissionId,
          evaluated_at: closest.evaluated_at,
          rule_version: closest.engine_version,
          evaluation_type: closest.evaluation_type,
          guideline_version: closest.guideline_version ?? "unknown",
          results: {
            submissionId: submissionId,
            overallStatus: closest.overall_status,
            timestamp: closest.evaluated_at,
            checks: closest.evaluation_data?.checks_performed ?? [],
          },
          created_at: new Date().toISOString(),
          data_source: "actual_evaluation",
        };
      } else {
        result = await simulateHistoricalEvaluation(
          submissionId,
          timestamp,
          ruleVersion,
        );
        if (result.error) {
          return c.json(result, 400, baseHeaders);
        }
      }

      return c.json(result, 200, baseHeaders);
    } catch (err: any) {
      console.error("TIME_STUDY API: evaluate error", err);
      return c.json(
        {
          error: "Failed to evaluate at specified time",
          details: err.message ?? String(err),
        },
        500,
        baseHeaders,
      );
    }
  });

  // ---------- POST /time-study/compare ----------
  app.post("/api/v2/time-study/compare", async (c) => {
    try {
      const body = await c.req.json<{
        submission_id?: string;
        timestamp1?: string;
        timestamp2?: string;
      }>();

      const submissionId = body.submission_id;
      const timestamp1 = body.timestamp1;
      const timestamp2 = body.timestamp2;

      if (!submissionId || !timestamp1 || !timestamp2) {
        return c.json(
          {
            error:
              "submission_id, timestamp1, and timestamp2 are required",
          },
          400,
          baseHeaders,
        );
      }

      const history = await getSubmissionEvaluationHistory(submissionId);
      const t1 = parseDate(timestamp1);
      const t2 = parseDate(timestamp2);

      let eval1: any = null;
      let eval2: any = null;
      let min1 = Number.POSITIVE_INFINITY;
      let min2 = Number.POSITIVE_INFINITY;

      for (const e of history) {
        const et = parseDate(e.evaluated_at);
        if (!et) continue;
        if (t1) {
          const d1 = Math.abs(et.getTime() - t1.getTime());
          if (d1 < min1) {
            min1 = d1;
            eval1 = e;
          }
        }
        if (t2) {
          const d2 = Math.abs(et.getTime() - t2.getTime());
          if (d2 < min2) {
            min2 = d2;
            eval2 = e;
          }
        }
      }

      if (!eval1 || !eval2) {
        return c.json(
          {
            error: "Insufficient evaluation data for comparison",
            available_evaluations: history.length,
          },
          400,
          baseHeaders,
        );
      }

      const changes = compareTwoEvaluations(submissionId, eval1, eval2);

      return c.json(
        {
          submission_id: submissionId,
          comparison: {
            timestamp1,
            timestamp2,
            evaluation1: eval1,
            evaluation2: eval2,
            changes,
            summary: {
              total_changes: changes.length,
              status_changed: changes.some(
                (c) => c.type === "overall_status",
              ),
              checks_changed: changes.filter((c) =>
                ["check_status", "check_added", "check_removed"].includes(
                  c.type,
                ),
              ).length,
              guideline_version_changed: changes.some(
                (c) => c.type === "guideline_version",
              ),
            },
          },
          data_source: "evaluation_history_comparison",
          timestamp: new Date().toISOString(),
        },
        200,
        baseHeaders,
      );
    } catch (err: any) {
      console.error("TIME_STUDY API: compare error", err);
      return c.json(
        {
          error: "Failed to compare evaluations",
          details: err.message ?? String(err),
        },
        500,
        baseHeaders,
      );
    }
  });

  // ---------- POST /compare-engines ----------
  app.post(
    "/api/v2/submissions/:submissionId/compare-engines",
    async (c) => {
      try {
        const submissionId = c.req.param("submissionId");
        const body = await c.req.json<{
          engine1?: string;
          engine2?: string;
        }>();

        const engine1 = body.engine1 ?? "agent";
        const engine2 = body.engine2 ?? "rule_engine";

        const history = await getSubmissionEvaluationHistory(submissionId);

        const engine1Evals = history.filter(
          (e) => e.evaluation_type === engine1,
        );
        const engine2Evals = history.filter(
          (e) => e.evaluation_type === engine2,
        );

        if (!engine1Evals.length || !engine2Evals.length) {
          return c.json(
            {
              error: "Insufficient evaluation data for engine comparison",
              available_engines: Array.from(
                new Set(history.map((e) => e.evaluation_type)),
              ),
              engine1_evaluations: engine1Evals.length,
              engine2_evaluations: engine2Evals.length,
            },
            400,
            baseHeaders,
          );
        }

        const eval1 = engine1Evals[engine1Evals.length - 1];
        const eval2 = engine2Evals[engine2Evals.length - 1];

        const differences = compareTwoEvaluations(
          submissionId,
          eval1,
          eval2,
        );

        return c.json(
          {
            submission_id: submissionId,
            engine_comparison: {
              engine1,
              engine2,
              evaluation1: eval1,
              evaluation2: eval2,
              differences,
              methodology_comparison: {
                engine1_features: {
                  confidence_score:
                    typeof eval1.confidence_score === "number",
                  ai_reasoning: engine1 === "agent",
                  rule_based: engine1 === "rule_engine",
                  guideline_version: eval1.guideline_version ?? "unknown",
                },
                engine2_features: {
                  confidence_score:
                    typeof eval2.confidence_score === "number",
                  ai_reasoning: engine2 === "agent",
                  rule_based: engine2 === "rule_engine",
                  guideline_version: eval2.guideline_version ?? "unknown",
                },
              },
            },
            data_source:
              "evaluation_engine_comparison_with_versioning",
            timestamp: new Date().toISOString(),
          },
          200,
          baseHeaders,
        );
      } catch (err: any) {
        console.error("TIME_STUDY API: compare-engines error", err);
        return c.json(
          {
            error: "Failed to compare evaluation engines",
            details: err.message ?? String(err),
          },
          500,
          baseHeaders,
        );
      }
    },
  );

  // ---------- GET /time-study/health ----------
  app.get("/api/v2/time-study/health", async (c) => {
    try {
      const db = getSourceDb();
      const insuranceDb = getInsuranceMonitoringDb();
      const ruleVersions = await getAvailableRuleVersions();

      const agentCollection = insuranceDb.collection("agent_evaluations");
      const start = Date.now();
      const testEval = await agentCollection.findOne(
        {},
        {
          sort: {
            guideline_effective_date: -1,
            evaluation_date: -1,
          },
        },
      );
      const elapsed = Date.now() - start;

      return c.json(
        {
          status: "ok",
          service:
            "Time Study Analytics API - Phase 1 - CORS Ready with Guideline Versioning",
          timestamp: new Date().toISOString(),
          data_sources: {
            submissions_database: (db as any).databaseName ?? "unknown",
            insurance_monitoring_database:
              (insuranceDb as any).databaseName ?? "unknown",
            rule_versions_available: ruleVersions.length,
          },
          version_aware_queries: {
            enabled: true,
            sorting_strategy:
              "guideline_effective_date DESC, evaluation_date DESC",
            performance_ms: elapsed,
            test_evaluation_found: !!testEval,
            test_guideline_version:
              testEval?.guideline_version ?? null,
          },
          endpoints: [
            "/api/v2/submissions/<id>/evaluation-history",
            "/api/v2/submissions/<id>/guideline-versions",
            "/api/v2/submissions/<id>/guideline/<version>/evaluation",
            "/api/v2/submissions/<id>/compare-guideline-versions",
            "/api/v2/rule-versions",
            "/api/v2/time-study/evaluate",
            "/api/v2/time-study/compare",
            "/api/v2/submissions/<id>/compare-engines",
            "/api/v2/time-study/health",
          ],
          new_endpoints: [
            "/api/v2/submissions/<id>/guideline-versions",
            "/api/v2/submissions/<id>/guideline/<version>/evaluation",
            "/api/v2/submissions/<id>/compare-guideline-versions",
          ],
          features: [
            "evaluation_history_tracking",
            "agent_rule_engine_integration",
            "point_in_time_simulation",
            "evaluation_comparison",
            "engine_methodology_comparison",
            "confidence_score_evolution",
            "hybrid_time_study_approach",
            "cors_enabled",
            "guideline_version_tracking",
            "version_aware_sorting",
            "guideline_version_comparison",
            "version_specific_evaluation_retrieval",
            "guideline_change_impact_analysis",
          ],
          guideline_versioning: {
            version_metadata_captured: true,
            version_aware_sorting: true,
            version_comparison_supported: true,
            version_history_tracking: true,
            guideline_change_impact_analysis: true,
          },
        },
        200,
        baseHeaders,
      );
    } catch (err: any) {
      return c.json(
        {
          status: "error",
          service:
            "Time Study Analytics API - Phase 1 - CORS Ready with Guideline Versioning",
          error: err.message ?? String(err),
          timestamp: new Date().toISOString(),
        },
        500,
        baseHeaders,
      );
    }
  });

  return app;
}
