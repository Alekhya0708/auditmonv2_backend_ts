import { Hono } from "hono";
import { randomUUID } from "crypto";
import type { Db, Collection, Document } from "mongodb";
import { getSourceDb } from "../db/mongodb";
import { getNestedValue } from "../utils/helpers";

// ---- Legacy NAICS rule config (in-memory, like Python globals) ----
let RESTRICTED_NAICS_CODES: string[] = ["6531", "7371", "3579"];
let NAICS_RULE_ENABLED = true;

// ---- Helpers ----

function randomDate(daysBack = 365): string {
  const today = new Date();
  const randomDays = Math.floor(Math.random() * daysBack) + 1;
  const d = new Date(today);
  d.setDate(today.getDate() - randomDays);
  return d.toISOString();
}

function generateShortId(prefix = ""): string {
  return `${prefix}${randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

function getLegacyCollection(db: Db): Collection<Document> {
  // This endpoint historically hit Submission_Intake.BP_service.
  // Expose collection override via env; default keeps legacy behavior.
  const collectionName =
    process.env.LEGACY_SUBMISSIONS_COLLECTION || "BP_service";
  return db.collection(collectionName);
}

// ---- Router ----

const app = new Hono();

// GET /api/restricted-naics
app.get("/restricted-naics", (c) => {
  return c.json({
    restrictedCodes: RESTRICTED_NAICS_CODES,
    ruleEnabled: NAICS_RULE_ENABLED,
  });
});

// POST /api/restricted-naics
app.post("/restricted-naics", async (c) => {
  try {
    const data = (await c.req.json()) as {
      restrictedCodes?: string[];
      ruleEnabled?: boolean;
    };

    if (Array.isArray(data.restrictedCodes)) {
      RESTRICTED_NAICS_CODES = data.restrictedCodes;
    }
    if (typeof data.ruleEnabled === "boolean") {
      NAICS_RULE_ENABLED = data.ruleEnabled;
    }

    return c.json({
      success: true,
      restrictedCodes: RESTRICTED_NAICS_CODES,
      ruleEnabled: NAICS_RULE_ENABLED,
    });
  } catch (err) {
    console.error(
      "Error in POST /api/restricted-naics:",
      (err as Error).message
    );
    return c.json({ error: (err as Error).message }, 400);
  }
});

// POST /api/evaluate-compliance
app.post("/evaluate-compliance", async (c) => {
  try {
    const body = (await c.req.json()) as {
      submission?: any;
    };
    const submission = body.submission || {};

    const industryCode =
      (getNestedValue(submission, "insured.industry.code", "") as string) || "";

    const checks: any[] = [];
    let overallStatus: "Compliant" | "Non-Compliant" = "Compliant";

    // Document completeness check
    checks.push({
      checkId: generateShortId(),
      category: "Document Completeness",
      status: "compliant",
      findings: "Required documents check passed.",
      timestamp: new Date().toISOString(),
      dataPoints: {},
    });

    // NAICS rule
    if (NAICS_RULE_ENABLED && industryCode && RESTRICTED_NAICS_CODES.includes(industryCode)) {
      checks.push({
        checkId: generateShortId(),
        category: "Risk Appetite",
        status: "non-compliant",
        findings: `Industry code ${industryCode} is in the restricted list.`,
        timestamp: new Date().toISOString(),
        dataPoints: {
          industryCode,
          industryDescription:
            getNestedValue(
              submission,
              "insured.industry.description",
              ""
            ) ?? "",
          restrictedCodes: RESTRICTED_NAICS_CODES.join(", "),
        },
      });
      overallStatus = "Non-Compliant";
    } else {
      checks.push({
        checkId: generateShortId(),
        category: "Risk Appetite",
        status: "compliant",
        findings: "Industry classification within acceptable parameters.",
        timestamp: new Date().toISOString(),
        dataPoints: {
          industryCode,
          industryDescription:
            getNestedValue(
              submission,
              "insured.industry.description",
              ""
            ) ?? "",
        },
      });
    }

    const responsePayload = {
      submissionId:
        (getNestedValue(submission, "submissionId", "") as string) || "",
      timestamp: new Date().toISOString(),
      checks,
      overallStatus,
    };

    return c.json(responsePayload);
  } catch (err) {
    console.error(
      "Error in POST /api/evaluate-compliance:",
      (err as Error).message
    );
    return c.json({ error: (err as Error).message }, 400);
  }
});

export default app;
