// src/routes/enhancedRoutes.ts
import { Hono } from "hono";
import type { AppConfig } from "../config";
import { getSourceDb } from "../db/mongodb";
import { enhancedRuleEngine } from "../rules/enhancedRuleEngine";

// TS equivalent of app/api/enhanced_routes_fixed.py
// Serves the enhanced v2 submissions API.

export function createEnhancedRoutes(config: AppConfig) {
  const app = new Hono();

  // Use the normalized config shape (mongo.collection)
  const getCollection = () => {
    const db = getSourceDb();
    const name = config.mongo?.collection || "BP_service";
    return db.collection(name);
  };

  // ---------- GET /api/v2/health ----------
  app.get("/api/v2/health", (c: any) => {
    return c.json({
      status: "healthy",
      mode: "enhanced",
      timestamp: new Date().toISOString(),
    });
  });

  // ---------- POST /api/rules/enhanced-evaluate ----------
  app.post("/api/rules/enhanced-evaluate", async (c: any) => {
    const submission = await c.req.json();
    // Our EnhancedRuleEngine only expects (submission), no boolean flag
    const result = await enhancedRuleEngine.evaluateSubmission(submission);

    return c.json({
      submissionId: result.submissionId,
      overallStatus: result.overallStatus,
      timestamp: result.timestamp.toISOString(),
      checks: result.checks.map((chk: any) => ({
        ...chk,
        timestamp:
          chk.timestamp instanceof Date
            ? chk.timestamp.toISOString()
            : chk.timestamp,
      })),
    });
  });

  // ---------- GET /api/v2/submissions ----------
  // Return ALL enhanced submissions as-is from the collection
  app.get("/api/v2/submissions", async (c: any) => {
    try {
      const coll = getCollection();

      const rawSubmissions = await coll
        .find({}, { projection: { _id: 0 } })
        .toArray();

      console.info(
        `[enhancedRoutes] Found ${rawSubmissions.length} submissions from MongoDB for enhanced API`
      );

      return c.json(rawSubmissions);
    } catch (err: any) {
      console.error("[enhancedRoutes] get_enhanced_submissions error:", err);
      return c.json({ error: err.message || String(err) }, 500);
    }
  });

  // ---------- GET /api/v2/submissions/:submissionId ----------
  app.get("/api/v2/submissions/:submissionId", async (c: any) => {
    const submissionId = c.req.param("submissionId");

    try {
      const coll = getCollection();

      const submission = await coll.findOne(
        { submissionId },
        { projection: { _id: 0 } }
      );

      if (!submission) {
        return c.json(
          { error: `Submission with ID ${submissionId} not found` },
          404
        );
      }

      return c.json(submission);
    } catch (err: any) {
      console.error(
        "[enhancedRoutes] get_enhanced_submission_detail error:",
        err
      );
      return c.json({ error: err.message || String(err) }, 500);
    }
  });

  // ---------- GET /api/v2/submissions/:submissionId/stage1-audit ----------
  app.get("/api/v2/submissions/:submissionId/stage1-audit", async (c: any) => {
    const submissionId = c.req.param("submissionId");

    try {
      const coll = getCollection();

      const submission: any = await coll.findOne(
        { submissionId },
        { projection: { _id: 0 } }
      );

      if (!submission) {
        return c.json({ error: "Submission not found" }, 404);
      }

      // If we already have enhanced stage_1_audit, return it directly
      if ("stage_1_audit" in submission) {
        return c.json({
          submission_id: submissionId,
          stage: "submission_risk_assessment",
          audit_data: submission.stage_1_audit,
          data_version: "enhanced",
        });
      }

      // Fallback from documents/timestamp
      const documents = Array.isArray(submission.documents)
        ? submission.documents
        : [];

      const documentReceipts = documents.map((doc: any) => ({
        document_id: doc?.id ?? "",
        document_name: doc?.name ?? "",
        status: doc?.status ?? "",
        received_timestamp: null,
      }));

      const fallbackAudit = {
        document_tracking: {
          document_receipts: documentReceipts,
          completeness_check: {
            status: "Incomplete",
            timestamp:
              submission?.timestamp ?? new Date().toISOString(),
          },
        },
        message:
          "This is fallback data. Enhanced audit data not available.",
      };

      return c.json({
        submission_id: submissionId,
        stage: "submission_risk_assessment",
        audit_data: fallbackAudit,
        data_version: "fallback",
      });
    } catch (err: any) {
      console.error("[enhancedRoutes] get_stage1_audit error:", err);
      return c.json({ error: err.message || String(err) }, 500);
    }
  });

  return app;
}
