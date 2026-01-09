// src/routes/unifiedSubmissions.ts

import { Hono } from "hono";
import type { AppConfig } from "../config";
import {
  getSubmissionsCollection,
  getAgentEvaluationsCollection,
} from "../db/mongodb";
import { enhancedRuleEngine } from "../rules/enhancedRuleEngine";
import type { Submission } from "../types/submission";

// Shape stored in agent_evaluations (or equivalent) collection
interface AgentEvaluationDoc {
  evaluationId: string;
  submissionId: string;
  caseId: string | null;
  status: "QUEUED" | "COMPLETED" | "FAILED";
  guidelineVersion: string | null;
  evaluationDate: Date;
  createdAt: Date;
  ruleEngineStatus?: string;
  ruleEnginePayload?: unknown;
}

// Simple ID generator for evaluationId
function cryptoRandomId(length: number): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

export function createUnifiedSubmissionRoutes(_config: AppConfig) {
  const app = new Hono();

  // ---------- Helpers -------------------------------------------------------

  async function findSubmissionByAnyId(id: string): Promise<Submission | null> {
    const coll = getSubmissionsCollection();

    const doc = await coll.findOne(
      {
        $or: [
          { submissionId: id },
          { submission_id: id },
          { tx_id: id },
          { txId: id },
          { case_id: id },
          { caseId: id },
        ],
      },
      { projection: { _id: 0 } }
    );

    return doc as Submission | null;
  }

  function resolveCaseId(submission: Submission, fallback: string): string {
    return (
      (submission as any).case_id ||
      (submission as any).caseId ||
      (submission as any).submissionId ||
      (submission as any).submission_id ||
      fallback
    );
  }

  async function createShellEvaluationRecord(
    submission: Submission,
    submissionId: string
  ): Promise<AgentEvaluationDoc> {
    const coll = getAgentEvaluationsCollection();
    const caseId = resolveCaseId(submission, submissionId);
    const now = new Date();

    // If enhancedRuleEngine exposes a version, use it; otherwise default
    const guidelineVersion =
      (enhancedRuleEngine as any).version ||
      (enhancedRuleEngine as any).engineVersion ||
      "v1";

    const evaluationId = `eval-${cryptoRandomId(16)}`;

    const doc: AgentEvaluationDoc = {
      evaluationId,
      submissionId,
      caseId,
      status: "COMPLETED", // rule engine is run synchronously below
      guidelineVersion,
      evaluationDate: now,
      createdAt: now,
    };

    await coll.insertOne(doc as any);
    return doc;
  }

  async function getLatestAgentEvaluation(
    submissionId: string
  ): Promise<AgentEvaluationDoc | null> {
    const coll = getAgentEvaluationsCollection();

    const doc = await coll
      .find(
        {
          submissionId,
        },
        { projection: { _id: 0 } }
      )
      .sort({ evaluationDate: -1 })
      .limit(1)
      .next();

    return doc as unknown as AgentEvaluationDoc | null;
  }

  async function listAgentEvaluations(
    submissionId: string
  ): Promise<AgentEvaluationDoc[]> {
    const coll = getAgentEvaluationsCollection();

    const docs = await coll
      .find(
        {
          submissionId,
        },
        { projection: { _id: 0 } }
      )
      .sort({ evaluationDate: -1 })
      .toArray();

    // Explicit double-cast to avoid TS2352
    return docs as unknown as AgentEvaluationDoc[];
  }

  async function listGuidelineVersions(submissionId: string): Promise<string[]> {
    const coll = getAgentEvaluationsCollection();
    const versions = (await coll.distinct("guidelineVersion", {
      submissionId,
    })) as (string | null)[];

    return versions.filter((v): v is string => v !== null);
  }

  async function getEvaluationByGuidelineVersion(
    submissionId: string,
    version: string
  ): Promise<AgentEvaluationDoc | null> {
    const coll = getAgentEvaluationsCollection();

    const doc = await coll
      .find(
        {
          submissionId,
          guidelineVersion: version,
        },
        { projection: { _id: 0 } }
      )
      .sort({ evaluationDate: -1 })
      .limit(1)
      .next();

    return doc as unknown as AgentEvaluationDoc | null;
  }

  // ---------- Routes --------------------------------------------------------

  /**
   * POST /api/unified-submissions/:id/evaluate
   *
   * Runs the local enhanced rule engine and persists a summary
   * to the agent evaluations collection.
   */
  app.post("/unified-submissions/:id/evaluate", async (c) => {
    const id = c.req.param("id");

    try {
      const submission = await findSubmissionByAnyId(id);
      if (!submission) {
        return c.json(
          { error: `Submission matching identifier ${id} not found` },
          404
        );
      }

      // Run rule engine
      const ruleEval = await enhancedRuleEngine.evaluateSubmission(
        submission as any
      );

      const ruleEngineStatus =
        (ruleEval as any).overallStatus ||
        (ruleEval as any).overall_status ||
        "unknown";

      // Persist a shell evaluation + rule metadata
      const shell = await createShellEvaluationRecord(submission, id);

      const coll = getAgentEvaluationsCollection();
      await coll.updateOne(
        { evaluationId: shell.evaluationId },
        {
          $set: {
            status: "COMPLETED",
            ruleEngineStatus,
            ruleEnginePayload: ruleEval,
          },
        }
      );

      return c.json({
        success: true,
        submissionId: id,
        evaluationId: shell.evaluationId,
        agentStatus: "COMPLETED",
        ruleEngineStatus,
        createdAt: shell.evaluationDate,
      });
    } catch (err: any) {
      console.error("POST /unified-submissions/:id/evaluate error:", err);
      return c.json({ error: err.message || String(err) }, 500);
    }
  });

  /**
   * GET /api/unified-submissions/:id/evaluation/latest
   */
  app.get("/unified-submissions/:id/evaluation/latest", async (c) => {
    const id = c.req.param("id");

    try {
      const latest = await getLatestAgentEvaluation(id);
      if (!latest) {
        return c.json(
          { error: `No evaluations found for submission ${id}` },
          404
        );
      }
      return c.json(latest);
    } catch (err: any) {
      console.error(
        "GET /unified-submissions/:id/evaluation/latest error:",
        err
      );
      return c.json({ error: err.message || String(err) }, 500);
    }
  });

  /**
   * GET /api/unified-submissions/:id/evaluations
   */
  app.get("/unified-submissions/:id/evaluations", async (c) => {
    const id = c.req.param("id");

    try {
      const evals = await listAgentEvaluations(id);
      return c.json({
        submissionId: id,
        count: evals.length,
        evaluations: evals,
      });
    } catch (err: any) {
      console.error("GET /unified-submissions/:id/evaluations error:", err);
      return c.json({ error: err.message || String(err) }, 500);
    }
  });

  /**
   * GET /api/unified-submissions/:id/guideline-versions
   */
  app.get("/unified-submissions/:id/guideline-versions", async (c) => {
    const id = c.req.param("id");

    try {
      const versions = await listGuidelineVersions(id);
      return c.json({ submissionId: id, versions });
    } catch (err: any) {
      console.error(
        "GET /unified-submissions/:id/guideline-versions error:",
        err
      );
      return c.json({ error: err.message || String(err) }, 500);
    }
  });

  /**
   * GET /api/unified-submissions/:id/guideline/:version
   */
  app.get("/unified-submissions/:id/guideline/:version", async (c) => {
    const id = c.req.param("id");
    const version = c.req.param("version");

    try {
      const doc = await getEvaluationByGuidelineVersion(id, version);

      if (!doc) {
        return c.json(
          {
            error: `No evaluation for submission ${id} with guideline version ${version}`,
          },
          404
        );
      }

      return c.json(doc);
    } catch (err: any) {
      console.error(
        "GET /unified-submissions/:id/guideline/:version error:",
        err
      );
      return c.json({ error: err.message || String(err) }, 500);
    }
  });

  return app;
}
