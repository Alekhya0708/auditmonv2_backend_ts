import dotenv from "dotenv";

// ✅ must run before reading process.env anywhere
dotenv.config({ override: true });

import { Hono } from "hono";
import { serve } from "@hono/node-server";

import { getConfig } from "./config";
import { corsMiddleware } from "./middleware/cors";
import { loggingMiddleware } from "./middleware/logging";
//import { normalizeResponseMiddleware } from "./middleware/responseNormalize";

import { initDb, getSourceDb, getInsuranceMonitoringDb } from "./db/mongodb";

import { healthRoutes } from "./routes/health";
import { createSubmissionRoutes } from "./routes/submissions";

import naicsRoutes from "./routes/naics";
import guidelineRoutes from "./routes/guidelines";
import { createBatchEvaluationRoutes } from "./routes/batchEvaluation";

import { createEnhancedRoutes } from "./routes/enhancedRoutes";
import { createPortfolioComplianceRoutes } from "./routes/portfolioCompliance";
import { createRuleRoutes } from "./routes/rules";
import { createStage1Routes } from "./routes/stage1";
import { createTimeStudyAnalyticsRoutes } from "./routes/timeStudyAnalytics";

import { envInt } from "./utils/env";

async function main() {
  const config = getConfig();

  console.log("🔌 Connecting to MongoDB using .env only...");
  await initDb(); // ✅ env is source of truth
  console.log("✅ MongoDB connected successfully");

  const submissionsDb = getSourceDb();
  const insuranceDb = getInsuranceMonitoringDb();

  const app = new Hono();

  app.use("*", loggingMiddleware);
  //app.use("*", normalizeResponseMiddleware);

  // CORS only for /api/*
  app.use("/api/*", corsMiddleware);

  // Base routes
  app.route("/", healthRoutes);

  // ✅ Only ONE submissions router must own /api/submissions
  app.route("/", createSubmissionRoutes(config));

  // Other routes
  app.route("/", naicsRoutes);
  app.route("/", guidelineRoutes);
  app.route("/", createEnhancedRoutes(config));
  app.route("/", createPortfolioComplianceRoutes(config));
  app.route("/", createRuleRoutes(config));
  app.route("/", createStage1Routes(config));
  app.route("/", createTimeStudyAnalyticsRoutes(config));

  const submissionsCollectionName = process.env.MONGODB_COLLECTION;
  if (!submissionsCollectionName) throw new Error("Missing MONGODB_COLLECTION in .env");

  app.route(
    "/",
    createBatchEvaluationRoutes({
      rulesDb: insuranceDb,
      submissionsDb,
      submissionsCollectionName: submissionsCollectionName || "BP_DATA",
    })
  );

  const port = envInt("PORT", 5001);

  serve({ fetch: app.fetch, port }, () => {
    console.log(`TS backend running at http://localhost:${port}`);
    console.log("Using (.env):");
    console.log("- Source:", process.env.MONGODB_DB, process.env.MONGODB_COLLECTION);
    console.log("- Insurance:", process.env.MONGODB_INSURANCE_DB);
  });
}

main().catch((err) => {
  console.error("Startup failure:", err);
  process.exit(1);
});
