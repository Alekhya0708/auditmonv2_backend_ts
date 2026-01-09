import crypto from "crypto";
import type { AppConfig } from "../config";
import { getAgentEvaluationsCollection } from "../db/mongodb";
import type { AgentEvaluation } from "../types/evaluation";

export class AgentEvaluationService {
  constructor(private config: AppConfig) {}

  private createShell(submissionId: string, caseId: string): AgentEvaluation {
    const now = new Date().toISOString();

    return {
      evaluationId: `eval-${crypto.randomUUID()}`,
      submissionId,
      caseId,
      status: "pending",
      evaluationDate: now,
      agentReasoning: {
        inProgress: true,
        overallStatus: "evaluating",
      },
      // If AgentEvaluation requires more fields (guidelineVersion, etc.),
      // TS will tell you; add them here to match the type.
    } as AgentEvaluation;
  }

  /**
   * Return ALL evaluations for a submission/case, newest → oldest.
   */
  async listEvaluations(
    submissionIdOrCaseId: string
  ): Promise<AgentEvaluation[]> {
    const coll = getAgentEvaluationsCollection();

    const docs = await coll
      .find(
        {
          $or: [
            { submissionId: submissionIdOrCaseId },
            { caseId: submissionIdOrCaseId },
          ],
        },
        { projection: { _id: 0 } }
      )
      .sort({ evaluationDate: -1 })
      .toArray();

    // Explicit per-item cast to avoid TS2352
    return docs.map(
      (d) => d as unknown as AgentEvaluation
    );
  }

  /**
   * Create and persist a shell evaluation.
   */
  async createShellEvaluation(submissionId: string, caseId: string) {
    const coll = getAgentEvaluationsCollection();
    const shell = this.createShell(submissionId, caseId);
    await coll.insertOne(shell as any);
    return shell;
  }

  /**
   * Call external agent API (if configured). If not configured, return stub.
   * We cast config to `any` for AGENT_* to avoid touching AppConfig.
   */
  async callAgent(submissionId: string): Promise<any> {
    const cfg = this.config as any;

    const timeoutSeconds =
      typeof cfg.AGENT_TIMEOUT_SECONDS === "number" &&
      cfg.AGENT_TIMEOUT_SECONDS > 0
        ? cfg.AGENT_TIMEOUT_SECONDS
        : 300;

    if (!cfg.AGENT_ENDPOINT || !cfg.AGENT_ID) {
      return {
        status: "simulated",
        message:
          "Agent endpoint not configured; this is a stub response for submission " +
          submissionId,
      };
    }

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      timeoutSeconds * 1000
    );

    try {
      const resp = await fetch(cfg.AGENT_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: cfg.AGENT_ID,
          message: `analyze submission ${submissionId}`,
          thread_id: Math.floor(Math.random() * 999999),
        }),
        signal: controller.signal,
      });

      const json = await resp.json();
      return json;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Latest evaluation for a submission/case.
   */
  async getLatestEvaluation(
    submissionIdOrCaseId: string
  ): Promise<AgentEvaluation | null> {
    const coll = getAgentEvaluationsCollection();
    const doc = await coll
      .find(
        {
          $or: [
            { submissionId: submissionIdOrCaseId },
            { caseId: submissionIdOrCaseId },
          ],
        },
        { projection: { _id: 0 } }
      )
      .sort({ evaluationDate: -1 })
      .limit(1)
      .next();

    return (doc as unknown as AgentEvaluation) ?? null;
  }

  /**
   * Distinct guideline versions for a submission/case.
   */
  async getGuidelineVersions(
    submissionIdOrCaseId: string
  ): Promise<
    { guidelineVersion?: string; guidelineEffectiveDate?: string }[]
  > {
    const coll = getAgentEvaluationsCollection();
    const evals = await coll
      .find(
        {
          $or: [
            { submissionId: submissionIdOrCaseId },
            { caseId: submissionIdOrCaseId },
          ],
        },
        {
          projection: {
            _id: 0,
            guidelineVersion: 1,
            guidelineEffectiveDate: 1,
            evaluationDate: 1,
          },
        }
      )
      .sort({ guidelineEffectiveDate: -1, evaluationDate: -1 })
      .toArray();

    return evals.map((e: any) => ({
      guidelineVersion: e.guidelineVersion,
      guidelineEffectiveDate: e.guidelineEffectiveDate,
    }));
  }
}
