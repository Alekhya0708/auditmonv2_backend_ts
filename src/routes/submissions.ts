import { Hono } from "hono";
import type { AppConfig } from "../config";
import {
  getSourceDb,
  getInsuranceMonitoringDb,
  getAgentEvaluationsCollection,
  getAuditEvaluationsCollection,
} from "../db/mongodb";
import { AgentEvaluationService } from "../services/AgentEvaluationService";

type AnyDict = Record<string, any>;

function getPayload(submissionDoc: AnyDict): AnyDict {
  return (
    submissionDoc?.submission_data ||
    submissionDoc?.submissionData ||
    submissionDoc?.submission ||
    submissionDoc?.data ||
    submissionDoc
  );
}

function unwrap(v: any) {
  if (v === null || v === undefined) return v;
  if (typeof v === "object" && v !== null && "value" in v) return (v as any).value;
  return v;
}

function safeArray<T = any>(v: any): T[] {
  if (!v) return [];
  return Array.isArray(v) ? v : [];
}

function uniqStrings(values: any[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of values) {
    const s = v == null ? "" : String(v).trim();
    if (!s) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/**
 * Flask parity:
 * Python often returns "naive" ISO like: 2026-01-08T00:58:44.698000 (NO Z)
 * This avoids browser timezone day-rollbacks and matches your Flask output.
 */
function toPythonNaiveIsoFromDateUTC(d: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const yyyy = d.getUTCFullYear();
  const mm = pad(d.getUTCMonth() + 1);
  const dd = pad(d.getUTCDate());
  const hh = pad(d.getUTCHours());
  const mi = pad(d.getUTCMinutes());
  const ss = pad(d.getUTCSeconds());
  const micros = String(d.getUTCMilliseconds() * 1000).padStart(6, "0");
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}.${micros}`;
}

function normalizeTimestampForFlaskParity(ts: any): string | null {
  if (!ts) return null;

  if (ts instanceof Date) return toPythonNaiveIsoFromDateUTC(ts);

  const s = String(ts).trim();

  // Date-only -> pin midnight like typical naive python date handling
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T00:00:00.000000`;

  // If it's already naive (no Z / no offset), keep as-is (Flask-like)
  const hasTZ = /Z$|[+-]\d{2}:\d{2}$/.test(s);
  if (!hasTZ) return s;

  // If it has timezone, convert to UTC instant then output naive (no Z)
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  return toPythonNaiveIsoFromDateUTC(d);
}

function getSubmissionTimestamp(submissionDoc: AnyDict): string | null {
  const ts =
    unwrap(submissionDoc?.created_on) ||
    unwrap(submissionDoc?.created_at) ||
    unwrap(submissionDoc?.createdAt) ||
    null;
  return normalizeTimestampForFlaskParity(ts);
}

function getDisplaySubmissionId(submissionDoc: AnyDict): string {
  const p = getPayload(submissionDoc);
  // Flask: submissionId is usually "SUB...." (submission_id)
  return (
    unwrap(submissionDoc?.submission_id) ||
    unwrap(p?.submission_id) ||
    unwrap(submissionDoc?.submissionId) ||
    unwrap(p?.submissionId) ||
    // fallbacks
    unwrap(submissionDoc?.case_id) ||
    unwrap(p?.case_id) ||
    unwrap(submissionDoc?.tx_id) ||
    unwrap(p?.tx_id) ||
    unwrap(submissionDoc?.artifi_id) ||
    unwrap(p?.artifi_id) ||
    "UNKNOWN"
  );
}

function getCaseId(submissionDoc: AnyDict): string | null {
  const p = getPayload(submissionDoc);
  return (
    unwrap(submissionDoc?.case_id) ||
    unwrap(p?.case_id) ||
    unwrap(submissionDoc?.caseId) ||
    unwrap(p?.caseId) ||
    null
  );
}

function getTxId(submissionDoc: AnyDict): string | null {
  const p = getPayload(submissionDoc);
  return (
    unwrap(submissionDoc?.tx_id) ||
    unwrap(p?.tx_id) ||
    unwrap(submissionDoc?.txId) ||
    unwrap(p?.txId) ||
    null
  );
}

function getAllCandidateIds(submissionDoc: AnyDict): string[] {
  const p = getPayload(submissionDoc);
  return uniqStrings([
    unwrap(submissionDoc?.submission_id),
    unwrap(submissionDoc?.case_id),
    unwrap(submissionDoc?.tx_id),
    unwrap(submissionDoc?.artifi_id),
    unwrap(submissionDoc?.submissionId),
    unwrap(submissionDoc?.caseId),
    unwrap(submissionDoc?.txId),

    unwrap(p?.submission_id),
    unwrap(p?.case_id),
    unwrap(p?.tx_id),
    unwrap(p?.artifi_id),
    unwrap(p?.submissionId),
    unwrap(p?.caseId),
    unwrap(p?.txId),
  ]);
}

function getInsuredInfo(submissionDoc: AnyDict) {
  const p = getPayload(submissionDoc);

  const common = p?.Common || p?.common || {};
  const firm = common?.Firmographics || common?.firmographics || {};

  const companyName =
    unwrap(firm?.company_name) ||
    unwrap(firm?.companyName) ||
    unwrap(firm?.insured_name) ||
    unwrap(firm?.insuredName) ||
    unwrap(p?.insured_name) ||
    unwrap(p?.insuredName) ||
    unwrap(submissionDoc?.insured_name) ||
    unwrap(submissionDoc?.insuredName) ||
    null;

  const naicsArr =
    safeArray(firm?.primary_naics_2017) ||
    safeArray(firm?.primaryNaics2017) ||
    safeArray(firm?.primary_naics) ||
    safeArray(firm?.naics) ||
    [];

  const firstNaics = naicsArr[0] || {};
  const naicsCode =
    unwrap(firstNaics?.naics_code) ||
    unwrap(firstNaics?.naicsCode) ||
    unwrap(firstNaics?.code) ||
    null;

  const naicsDesc =
    unwrap(firstNaics?.naics_desc) ||
    unwrap(firstNaics?.naicsDesc) ||
    unwrap(firstNaics?.description) ||
    null;

  const insured = p?.insured || p?.Insured || submissionDoc?.insured || submissionDoc?.Insured || {};
  const address = insured?.address || insured?.Address || firm?.address || firm?.Address || {};

  const yearsInBusiness =
    unwrap(firm?.years_in_business) ||
    unwrap(firm?.yearsInBusiness) ||
    unwrap(firm?.years_in_business_value) ||
    null;

  const employeeCount =
    unwrap(firm?.total_full_time_employees) ||
    unwrap(firm?.employee_count) ||
    unwrap(firm?.employeeCount) ||
    null;

  const annualRevenue =
    unwrap(firm?.annual_revenue) ||
    unwrap(firm?.annualRevenue) ||
    unwrap(firm?.annual_gross_revenue) ||
    unwrap(firm?.annualGrossRevenue) ||
    null;

  return {
    name: companyName,
    industry: naicsCode || naicsDesc ? { code: naicsCode, description: naicsDesc } : { code: null, description: null },
    address: {
      street: unwrap(address?.street) || unwrap(address?.Street) || null,
      city: unwrap(address?.city) || unwrap(address?.City) || null,
      state: unwrap(address?.state) || unwrap(address?.State) || null,
      zip:
        unwrap(address?.zip) ||
        unwrap(address?.postal_code) ||
        unwrap(address?.postalCode) ||
        null,
    },
    yearsInBusiness,
    employeeCount,
    annualRevenue,
  };
}

function getBrokerInfo(submissionDoc: AnyDict) {
  const p = getPayload(submissionDoc);

  const common = p?.Common || p?.common || {};
  const brokerDetails = common?.Broker_Details || common?.broker_details || {};
  const brokerName =
    unwrap(brokerDetails?.broker_name) ||
    unwrap(brokerDetails?.brokerName) ||
    unwrap(p?.broker_name) ||
    unwrap(p?.brokerName) ||
    unwrap(submissionDoc?.broker_name) ||
    unwrap(submissionDoc?.brokerName) ||
    null;

  const brokerEmail =
    unwrap(brokerDetails?.broker_email) ||
    unwrap(brokerDetails?.brokerEmail) ||
    unwrap(p?.broker_email) ||
    unwrap(p?.brokerEmail) ||
    unwrap(submissionDoc?.broker_email) ||
    unwrap(submissionDoc?.brokerEmail) ||
    null;

  return { name: brokerName, email: brokerEmail };
}

function normalizeStatusSnake(raw: any): "compliant" | "at_risk" | "non_compliant" | "unknown" {
  if (!raw) return "unknown";
  const s = String(raw).toLowerCase().replace(/[\s-]/g, "_").trim();
  if (s.includes("non") || s.includes("fail")) return "non_compliant";
  if (s.includes("risk") || s.includes("attention")) return "at_risk";
  if (s.includes("compliant") || s.includes("pass") || s.includes("ok")) return "compliant";
  return "unknown";
}

function formatBasicSubmissionForFrontend(submissionDoc: AnyDict, displayId: string, programId: string): AnyDict {
  const insured = getInsuredInfo(submissionDoc);
  const broker = getBrokerInfo(submissionDoc);
  const ts = getSubmissionTimestamp(submissionDoc);
  
  return {
    _format: "basic_submission_no_evaluation",

    submissionId: displayId,
    caseId: getCaseId(submissionDoc),
    txId: getTxId(submissionDoc),

    timestamp: ts,
    status: "not_started",

    broker,
    insured,

    insuredName: insured?.name ?? null,
    industryCode: insured?.industry?.code ?? null,
    industry: insured?.industry?.description ?? null,

    evaluation: null,

    evaluationMetadata: {
      status: "not_started",
      in_progress: false,
      evaluation_date: null,

      can_trigger_evaluation: true,
      needs_evaluation: true,
      enginePreference: "agent",
      evaluationType: "agent",
      guideline_version: null,

      button_text: "Evaluate",
      programId,
      guidelineEffectiveDate: null,

      submissionTimestamp: ts,
      triggerEndpoint: `/api/submissions/${displayId}/trigger-agent-evaluation`,
    },

    complianceChecks: [],
    coverage: {},
    documents: [],
  };
}

function formatEvaluationForFrontend(
  submissionDoc: AnyDict,
  evalDoc: AnyDict,
  evaluationType: "agent" | "audit",
  displayId: string,
  programId: string
): AnyDict {
  const insured = getInsuredInfo(submissionDoc);
  const broker = getBrokerInfo(submissionDoc);
  const submissionTs = getSubmissionTimestamp(submissionDoc);

  // Flask parity: if evaluation exists, timestamp becomes evaluation_date/evaluated_at (if present)
  const evalTsRaw =
    (evalDoc as AnyDict)?.evaluation_date ??
    (evalDoc as AnyDict)?.evaluated_at ??
    (evalDoc as AnyDict)?.evaluatedAt ??
    (evalDoc as AnyDict)?.evaluationDate ??
    null;

  const ts = evalTsRaw
    ? normalizeTimestampForFlaskParity(evalTsRaw)
    : submissionTs;


  const checksPerformedRaw =
    evalDoc?.checks_performed ??
    evalDoc?.checksPerformed ??
    evalDoc?.agent_auditsummary_response?.checks_performed ??
    evalDoc?.agent_auditsummary_response?.checksPerformed ??
    evalDoc?.enhanced_analysis?.checks_performed ??
    evalDoc?.parsed_data?.checks_performed ??
    [];

  const checksPerformed = safeArray(checksPerformedRaw);

  const complianceChecks = checksPerformed.map((check) => ({
    checkId: unwrap(check?.check_id) || unwrap(check?.checkId) || unwrap(check?.id) || null,
    category: String(unwrap(check?.category) || "Unknown"),
    status: normalizeStatusSnake(unwrap(check?.status) || "unknown"),
    findings: String(unwrap(check?.findings) || ""),
    timestamp: unwrap(check?.timestamp) ? String(unwrap(check?.timestamp)) : null,
    dataPoints: unwrap(check?.data_points) || unwrap(check?.dataPoints) || null,
  }));

  const status =
    normalizeStatusSnake(
      evalDoc?.agent_reasoning?.overall_status ??
      evalDoc?.parsed_data?.overall_status ??
      evalDoc?.overall_status ??
      evalDoc?.status
    ) || "unknown";

  const inProgress = Boolean(evalDoc?.in_progress);

  const evaluationDate =
    evalDoc?.evaluation_date ||
    evalDoc?.updated_at ||
    evalDoc?.updated_on ||
    evalDoc?.created_at ||
    evalDoc?.created_on ||
    null;

  const evaluationDateNorm = normalizeTimestampForFlaskParity(evaluationDate);

  const guidelineEffectiveDate = evalDoc?.guideline_effective_date ?? null;

  const agentSummary = evalDoc?.agent_auditsummary_response || evalDoc?.enhanced_analysis || null;

  return {
    _format: "shell_pattern_evaluation_system_with_versioning",

    submissionId: displayId,
    caseId: getCaseId(submissionDoc),
    txId: getTxId(submissionDoc),

    timestamp: ts,
    status,

    broker,
    insured,

    evaluation: null,

    evaluationMetadata: {
      status: inProgress ? "evaluating" : "completed",
      in_progress: inProgress,
      evaluation_date: evaluationDateNorm,

      can_trigger_evaluation: false,
      needs_evaluation: false,
      enginePreference: "agent",
      evaluationType,
      guideline_version: evalDoc?.guideline_version ?? null,

      button_text: inProgress ? "Evaluating..." : "View Evaluation",
      programId,
      guidelineEffectiveDate,

      submissionTimestamp: ts,
      triggerEndpoint: `/api/submissions/${displayId}/trigger-agent-evaluation`,
    },

    complianceChecks,
    coverage: {},
    documents: [],

    agent_auditsummary_response: agentSummary,
  };
}

async function getCurrentProgramId(config: AppConfig): Promise<string> {
  const fallback = process.env.DEFAULT_PROGRAM_ID || "GENERAL_LIABILITY_2024";

  try {
    const programs = getInsuranceMonitoringDb().collection("programs");
    const active = await programs.findOne(
      { active: true },
      { projection: { program_id: 1, _id: 0 } }
    );

    return (active?.program_id as string) || fallback;
  } catch {
    return fallback;
  }
}

async function findCurrentEvaluation(
  candidateIds: string[],
  programId: string
): Promise<{ doc: AnyDict | null; type: "agent" | "audit" | null }> {
  const agentColl = getAgentEvaluationsCollection();
  const auditColl = getAuditEvaluationsCollection();

  const or = candidateIds.flatMap((id) => [
    { submission_id: id },
    { case_id: id },
    { tx_id: id },
    { artifi_id: id },
    { submissionId: id },
    { caseId: id },
    { txId: id },
  ]);

  const sort = {
    guideline_effective_date: -1,
    evaluation_date: -1,
    updated_at: -1,
    updated_on: -1,
    created_at: -1,
    created_on: -1,
  } as any;

  let agent = await agentColl.findOne({ program_id: programId, $or: or }, { sort }).catch(() => null);
  if (!agent) agent = await agentColl.findOne({ $or: or }, { sort }).catch(() => null);
  if (agent) return { doc: agent, type: "agent" };

  let audit = await auditColl.findOne({ program_id: programId, $or: or }, { sort }).catch(() => null);
  if (!audit) audit = await auditColl.findOne({ $or: or }, { sort }).catch(() => null);
  if (audit) return { doc: audit, type: "audit" };

  return { doc: null, type: null };
}

async function getLatestInitialSubmissions(collectionName: string, limit = 50): Promise<AnyDict[]> {
  const db = getSourceDb();
  const collection = db.collection(collectionName);

  const pipeline = [
    { $match: { submission_data: { $exists: true }, transaction_type: "Initial" } },
    { $sort: { case_id: 1, history_sequence_id: -1, created_on: -1, created_at: -1 } },
    { $group: { _id: "$case_id", latest_doc: { $first: "$$ROOT" } } },
    { $replaceRoot: { newRoot: "$latest_doc" } },
    { $sort: { created_on: -1, created_at: -1 } },
    { $limit: limit },
    { $project: { _id: 0 } },
  ];

  return (await collection.aggregate(pipeline).toArray()) as AnyDict[];
}

async function getSubmissionDocById(collectionName: string, submissionId: string): Promise<AnyDict | null> {
  const db = getSourceDb();
  const collection = db.collection(collectionName);

  return (await collection.findOne(
    {
      $or: [
        { submissionId },
        { submission_id: submissionId },
        { artifi_id: submissionId },
        { case_id: submissionId },
        { tx_id: submissionId },
      ],
    },
    { projection: { _id: 0 } }
  )) as AnyDict | null;
}

export function createSubmissionRoutes(config: AppConfig) {
  const app = new Hono();

  const collectionName = process.env.MONGODB_COLLECTION || config.mongo?.collection || "BP_DATA";

  // GET /api/submissions (Dashboard list)
  app.get("/api/submissions", async (c) => {
    try {
      const programId = await getCurrentProgramId(config);

      const rawSubmissions =
        collectionName === "BP_DATA" || collectionName === "submissions_data"
          ? await getLatestInitialSubmissions(collectionName, 50)
          : await getSourceDb()
              .collection(collectionName)
              .find({ submission_data: { $exists: true } }, { projection: { _id: 0 } })
              .sort({ created_on: -1, created_at: -1 })
              .limit(50)
              .toArray();

      const out: AnyDict[] = [];

      for (const sub of rawSubmissions) {
        const displayId = getDisplaySubmissionId(sub);
        const candidateIds = uniqStrings([displayId, ...getAllCandidateIds(sub)]);
        const { doc: evalDoc, type } = await findCurrentEvaluation(candidateIds, programId);

        if (evalDoc && type) out.push(formatEvaluationForFrontend(sub, evalDoc, type, displayId, programId));
        else out.push(formatBasicSubmissionForFrontend(sub, displayId, programId));
      }

      return c.json(out);
    } catch (err: any) {
      console.error("GET /api/submissions error:", err);
      return c.json({ error: err?.message || String(err) }, 500);
    }
  });

  // GET /api/submissions/:submission_id (Overview page)
  app.get("/api/submissions/:submission_id", async (c) => {
    const id = c.req.param("submission_id");
    try {
      const submissionDoc = await getSubmissionDocById(collectionName, id);
      if (!submissionDoc) return c.json({ error: "Submission not found" }, 404);

      const programId = await getCurrentProgramId(config);

      const displayId = getDisplaySubmissionId(submissionDoc);
      const candidateIds = uniqStrings([id, displayId, ...getAllCandidateIds(submissionDoc)]);
      const { doc: evalDoc, type } = await findCurrentEvaluation(candidateIds, programId);

      if (evalDoc && type) return c.json(formatEvaluationForFrontend(submissionDoc, evalDoc, type, displayId, programId));
      return c.json(formatBasicSubmissionForFrontend(submissionDoc, displayId, programId));
    } catch (err: any) {
      console.error("GET /api/submissions/:submission_id error:", err);
      return c.json({ error: err?.message || String(err) }, 500);
    }
  });

  // GET /api/submissions/:submissionId/status
  app.get("/api/submissions/:submissionId/status", async (c) => {
    const submissionId = c.req.param("submissionId");
    try {
      const programId = await getCurrentProgramId(config);
      const candidateIds = uniqStrings([submissionId]);

      const { doc: evalDoc, type } = await findCurrentEvaluation(candidateIds, programId);
      if (!evalDoc || !type) return c.json({ status: "not_started" });

      return c.json({
        status: evalDoc?.in_progress ? "evaluating" : evalDoc?.status ?? "unknown",
        guideline_version: evalDoc?.guideline_version,
        in_progress: Boolean(evalDoc?.in_progress),
        evaluation_date: evalDoc?.evaluation_date,
        full_evaluation: evalDoc,
      });
    } catch (err: any) {
      console.error("GET /api/submissions/:submissionId/status error:", err);
      return c.json({ error: err?.message || String(err) }, 500);
    }
  });

  // POST /api/submissions/:id/trigger-evaluation
  app.post("/api/submissions/:id/trigger-evaluation", async (c) => {
    try {
      const submissionId = c.req.param("id");
      const body = (await c.req.json().catch(() => ({}))) as AnyDict;

      const programIdOverride = body.program_id as string | undefined;
      const programId = programIdOverride || (await getCurrentProgramId(config));

      const service = new AgentEvaluationService(getInsuranceMonitoringDb());
      const guidelineVersion = await service.getCurrentGuidelineVersion();

      const evaluation = await service.evaluateSubmissionWithAgent(submissionId, programId, "user_triggered");

      return c.json({
        success: true,
        submissionId,
        programId,
        guidelineVersion,
        evaluation,
      });
    } catch (err: any) {
      console.error("POST /api/submissions/:id/trigger-evaluation error:", err);
      return c.json({ success: false, error: err?.message || String(err) }, 500);
    }
  });

  // POST /api/submissions/:id/trigger-agent-evaluation
  app.post("/api/submissions/:id/trigger-agent-evaluation", async (c) => {
    try {
      const submissionId = c.req.param("id");
      const body = (await c.req.json().catch(() => ({}))) as AnyDict;

      const guidelineVersionOverride = body.guideline_version as string | undefined;
      const programIdOverride = body.program_id as string | undefined;

      const service = new AgentEvaluationService(getInsuranceMonitoringDb());
      const guidelineVersion = guidelineVersionOverride || (await service.getCurrentGuidelineVersion());
      const programId = programIdOverride || (await getCurrentProgramId(config));

      const evaluation = await service.evaluateSubmissionWithAgent(submissionId, programId, "user_triggered");

      return c.json({
        success: true,
        submissionId,
        programId,
        guidelineVersion,
        evaluation,
      });
    } catch (err: any) {
      console.error("POST /api/submissions/:id/trigger-agent-evaluation error:", err);
      return c.json(
        {
          success: false,
          error: String(err?.message ?? err),
        },
        500
      );
    }
  });

  return app;
}
