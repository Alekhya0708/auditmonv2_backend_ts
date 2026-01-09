import { Hono } from "hono";
import type { AppConfig } from "../config";
// Adjust this import to match your actual TS rule engine implementation
import { ruleEngine } from "../rules/engine"; 
// ruleEngine should expose a method equivalent to Python's rule_engine.evaluate_submission

export function createRuleRoutes(_config: AppConfig) {
  const app = new Hono();

  // POST /api/rules/evaluate
  app.post("/api/rules/evaluate", async (c) => {
    const submission = await c.req.json(); // submission body from client
    const result: any = await ruleEngine.evaluateSubmission(submission);

    // Convert Date -> ISO string for JSON response
    return c.json({
      submissionId: result.submissionId,
      overallStatus: result.overallStatus,
      timestamp:
        result.timestamp instanceof Date
          ? result.timestamp.toISOString()
          : String(result.timestamp ?? new Date().toISOString()),
      checks: (result.checks ?? []).map((chk: any) => ({
        ...chk,
        timestamp:
          chk?.timestamp instanceof Date
            ? chk.timestamp.toISOString()
            : chk?.timestamp ?? null,
      })),
    });
  });

  // POST /api/evaluate-compliance
  app.post("/api/evaluate-compliance", async (c) => {
    try {
      const body = await c.req.json<{ submission?: any }>();

      if (!body || !body.submission) {
        return c.json({ error: "Invalid request data" }, 400);
      }

      const submission = body.submission;

      // Call TS rule engine – implement this similar to Python's rule_engine.evaluate_submission
      const result: any = await ruleEngine.evaluateSubmission(submission);

      const response = {
        submissionId: result.submissionId,
        overallStatus: result.overallStatus,
        checks: (result.checks ?? []).map((check: any) =>
          typeof check?.toJSON === "function" ? check.toJSON() : check
        ),
        timestamp:
          result.timestamp instanceof Date
            ? result.timestamp.toISOString()
            : String(result.timestamp ?? new Date().toISOString()),
      };

      return c.json(response);
    } catch (err: any) {
      console.error("Error in /api/evaluate-compliance:", err);
      return c.json(
        {
          error: "Failed to evaluate compliance",
          details: err?.message || String(err),
        },
        500
      );
    }
  });

  // No /api/restricted-naics here. That lives in unified routes now.
  // No /api/health here. You already have /api/health elsewhere.

  return app;
}
