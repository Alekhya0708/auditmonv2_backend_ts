import { Hono } from "hono";
import type { Db, Document } from "mongodb";

import {
  AgentEvaluationService,
  AgentEvaluationError,
} from "../services/AgentEvaluationService";

type BatchRoutesConfig = {
  rulesDb: Db; // insurance_monitoring
  submissionsDb: Db; // Submission_Intake
  submissionsCollectionName: string; // from .env MONGODB_COLLECTION
  agentTimeoutSeconds?: number; // default 300
  sleepMsBetweenSubmissions?: number; // default 1000
};

type AnyDict = Record<string, any>;

function envInt(name: string, fallback: number) {
  const v = process.env[name];
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function nowIso() {
  return new Date().toISOString();
}

async function getCurrentProgramId(rulesDb: Db): Promise<string> {
  try {
    const active = await rulesDb
      .collection("programs")
      .findOne({ active: true }, { projection: { program_id: 1, _id: 0 } });

    return (active?.program_id as string) || (process.env.DEFAULT_PROGRAM_ID || "GENERAL_LIABILITY_2024");
  } catch {
    return process.env.DEFAULT_PROGRAM_ID || "GENERAL_LIABILITY_2024";
  }
}

async function getAllSubmissionIds(submissionsDb: Db, collectionName: string): Promise<string[]> {
  const bp = submissionsDb.collection(collectionName);

  const pipeline: Document[] = [
    {
      $project: {
        cid: { $ifNull: ["$case_id.value", "$case_id"] },
      },
    },
    { $match: { cid: { $exists: true, $ne: null } } },
    { $group: { _id: "$cid" } },
    { $project: { case_id: "$_id", _id: 0 } },
  ];

  const rows = await bp.aggregate(pipeline).toArray();
  return rows.map((r: any) => String(r.case_id).trim()).filter(Boolean);
}


async function getEvaluatedSubmissionIds(rulesDb: Db): Promise<Set<string>> {
  const evaluations = rulesDb.collection("agent_evaluations");

  const pipeline: Document[] = [
    {
      $match: {
        $and: [
          {
            $or: [
              { submission_id: { $exists: true, $ne: null } },
              { submissionId: { $exists: true, $ne: null } },
              { case_id: { $exists: true, $ne: null } }, // optional, but helps parity
            ],
          },
          {
            $or: [
              { "agent_reasoning.overall_status": { $exists: true } },
              { "parsed_data.overall_status": { $exists: true } },
              { "agent_auditsummary_response.parsed_data.overall_status": { $exists: true } },
              { "enhanced_analysis.parsed_data.overall_status": { $exists: true } },

              // keep lifecycle status support too (just in case)
              { status: { $regex: /^(completed|success)$/i } },
            ],
          },
        ],
      },
    },
    {
      $project: {
        sid: {
          $ifNull: [
            "$case_id.value",
            "$case_id",
            "$submission_id.value",
            "$submission_id",
            "$submissionId.value",
            "$submissionId",
            "$caseId.value",
            "$caseId",
            "$tx_id.value",
            "$tx_id",
            "$txId.value",
            "$txId",
            "$artifi_id.value",
            "$artifi_id",
            "$artifiId.value",
            "$artifiId",
          ],
        },
      },
    },
    { $group: { _id: "$sid" } },
  ];

  const rows = await evaluations.aggregate(pipeline).toArray();
  return new Set(rows.map((r: any) => r._id).filter(Boolean));
}


async function getUnevaluatedSubmissions(
  submissionsDb: Db,
  rulesDb: Db,
  submissionsCollectionName: string
): Promise<string[]> {
  const all = new Set(await getAllSubmissionIds(submissionsDb, submissionsCollectionName));
  const evaluated = await getEvaluatedSubmissionIds(rulesDb);

  const unevaluated: string[] = [];
  for (const id of all) {
    if (!evaluated.has(id)) unevaluated.push(id);
  }
  return unevaluated;
}

export function createBatchEvaluationRoutes(cfg: BatchRoutesConfig) {
  const app = new Hono();

  // NOTE: AgentEvaluationService constructor in this repo is: new AgentEvaluationService(db: Db)
  // Timeout is read from env AGENT_TIMEOUT_SECONDS inside the service.
  if (cfg.agentTimeoutSeconds != null) {
    process.env.AGENT_TIMEOUT_SECONDS = String(cfg.agentTimeoutSeconds);
  }

  const agentTimeoutSeconds =
    cfg.agentTimeoutSeconds ?? envInt("AGENT_TIMEOUT_SECONDS", 300);
  const sleepMsBetween = cfg.sleepMsBetweenSubmissions ?? 1000;

  const agentService = new AgentEvaluationService(cfg.rulesDb);

  // POST /api/batch/evaluate
  app.post("/api/batch/evaluate", async (c) => {
    const jobId = `BATCH_${new Date()
      .toISOString()
      .replace(/[-:]/g, "")
      .slice(0, 15)}`;
    const startedAt = new Date();

    try {
      const body = (await c.req.json().catch(() => ({}))) as AnyDict;

      const maxSubmissions = body.max_submissions ?? null;
      const dryRun = Boolean(body.dry_run ?? false);
      const specificIds: string[] = Array.isArray(body.submission_ids)
        ? body.submission_ids
        : [];

      let submissionsToEvaluate: string[] = [];

      if (specificIds.length) {
        submissionsToEvaluate = specificIds;
      } else {
        submissionsToEvaluate = await getUnevaluatedSubmissions(
          cfg.submissionsDb,
          cfg.rulesDb,
          cfg.submissionsCollectionName
        );
      }

      if (maxSubmissions && submissionsToEvaluate.length > maxSubmissions) {
        submissionsToEvaluate = submissionsToEvaluate.slice(0, maxSubmissions);
      }

      if (dryRun) {
        return c.json({
          status: "dry_run",
          job_id: jobId,
          timestamp: startedAt.toISOString(),
          total_submissions_to_evaluate: submissionsToEvaluate.length,
          submission_ids: submissionsToEvaluate,
        });
      }

      const total = submissionsToEvaluate.length;
      const results: AnyDict[] = [];
      let successful = 0;
      let failed = 0;

      for (let i = 0; i < total; i++) {
        const submissionId = submissionsToEvaluate[i];
        const start = Date.now();

        try {
          const guidelineVersion = await agentService.getCurrentGuidelineVersion();
          const programId = await getCurrentProgramId(cfg.rulesDb);

          const evalDoc = await agentService.evaluateSubmissionWithAgent(
            submissionId,
            programId,
            "api_trigger"
          );

          const elapsedSeconds = (Date.now() - start) / 1000;

          results.push({
            submission_id: submissionId,
            status: "success",
            elapsed_seconds: Number(elapsedSeconds.toFixed(2)),
            guideline_version: guidelineVersion,
            overall_status:
              evalDoc?.agent_reasoning?.overall_status ??
              evalDoc?.parsed_data?.overall_status ??
              "unknown",
            confidence_level:
              evalDoc?.parsed_data?.confidence_level ??
              evalDoc?.agent_reasoning?.confidence_score ??
              0,
          });
          successful++;
        } catch (e: any) {
          const elapsedSeconds = (Date.now() - start) / 1000;

          if (e instanceof AgentEvaluationError) {
            results.push({
              submission_id: submissionId,
              status: "failed",
              elapsed_seconds: Number(elapsedSeconds.toFixed(2)),
              error: String(e.message ?? e),
              error_stage: e.context?.stage ?? "unknown",
              error_details: e.context
                ? Object.fromEntries(
                    Object.entries(e.context).filter(
                      ([k]) =>
                        !["raw_response", "request_payload"].includes(k)
                    )
                  )
                : undefined,
            });
          } else {
            results.push({
              submission_id: submissionId,
              status: "error",
              elapsed_seconds: Number(elapsedSeconds.toFixed(2)),
              error: String(e?.message ?? e),
            });
          }

          failed++;
        }

        if (i < total - 1) await sleep(sleepMsBetween);
      }

      const completedAt = new Date();
      const elapsedSeconds =
        (completedAt.getTime() - startedAt.getTime()) / 1000;

      return c.json({
        status: "completed",
        job_id: jobId,
        started_at: startedAt.toISOString(),
        completed_at: completedAt.toISOString(),
        elapsed_seconds: Number(elapsedSeconds.toFixed(2)),
        total_submissions: total,
        successful,
        failed,
        success_rate:
          total > 0 ? Number(((successful / total) * 100).toFixed(1)) : 0,
        agent_timeout_seconds: agentTimeoutSeconds,
        results,
      });
    } catch (e: any) {
      return c.json(
        {
          status: "error",
          job_id: jobId,
          started_at: startedAt.toISOString(),
          error: String(e?.message ?? e),
        },
        500
      );
    }
  });

  // GET /api/batch/status
  app.get("/api/batch/status", async (c) => {
  try {
    const all = await getAllSubmissionIds(cfg.submissionsDb, cfg.submissionsCollectionName);
    const evaluated = await getEvaluatedSubmissionIds(cfg.rulesDb);
    const unevaluated = all.filter((id) => !evaluated.has(id));

    const evaluations = cfg.rulesDb.collection("agent_evaluations");

    // Count by status
    const statusRows = await evaluations
      .aggregate([
        { $match: { status: { $exists: true } } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ])
      .toArray();
    const evaluation_status_counts = Object.fromEntries(statusRows.map((r: any) => [r._id, r.count]));

    // Count by compliance overall_status
    const complianceRows = await evaluations
      .aggregate([
        {
          $match: {
            $or: [
              { "agent_reasoning.overall_status": { $exists: true } },
              { "parsed_data.overall_status": { $exists: true } },
              { "agent_auditsummary_response.parsed_data.overall_status": { $exists: true } },
              { "enhanced_analysis.parsed_data.overall_status": { $exists: true } },
            ],
          },
        },
        {
          $group: {
            _id: {
              $ifNull: [
                "$agent_reasoning.overall_status",
                {
                  $ifNull: [
                    "$parsed_data.overall_status",
                    {
                      $ifNull: [
                        "$agent_auditsummary_response.parsed_data.overall_status",
                        "$enhanced_analysis.parsed_data.overall_status",
                      ],
                    },
                  ],
                },
              ],
            },
            count: { $sum: 1 },
          },
        },
      ])
      .toArray();
    const compliance_status_counts = Object.fromEntries(complianceRows.map((r: any) => [r._id, r.count]));

    // Recent evaluations (best-effort)
    const recent_evaluations = await evaluations
      .find(
        {},
        {
          projection: {
            submission_id: 1,
            submissionId: 1,
            evaluation_date: 1,
            "agent_reasoning.overall_status": 1,
            _id: 0,
          },
        }
      )
      .sort({ evaluation_date: -1 })
      .limit(10)
      .toArray();

    return c.json({
      status: "ok",
      timestamp: nowIso(),
      statistics: {
        total_submissions: all.length,
        evaluated: evaluated.size,
        pending_evaluation: unevaluated.length,
        coverage_percentage: all.length ? Number(((evaluated.size / all.length) * 100).toFixed(1)) : 0,
      },
      evaluation_status_counts,
      compliance_status_counts,
      recent_evaluations,
      pending_submission_ids: unevaluated.slice(0, 50),
    });
  } catch (e: any) {
    return c.json({ status: "error", error: String(e?.message ?? e) }, 500);
  }
});


  // GET /api/batch/health
  app.get("/api/batch/health", async (c) => {
    try {
      await cfg.rulesDb.command({ ping: 1 });
      return c.json({
        status: "healthy",
        timestamp: nowIso(),
        mongodb: "connected",
        agent_service: "initialized",
        agent_timeout_seconds: agentTimeoutSeconds,
      });
    } catch (e: any) {
      return c.json({ status: "unhealthy", error: String(e?.message ?? e) }, 500);
    }
  });

  return app;
}
