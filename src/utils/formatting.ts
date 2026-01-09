import type {
  Submission,
  NormalizedSubmission,
  SubmissionStatus,
} from "../types/submission";
import type { AgentEvaluation } from "../types/evaluation";
import {
  getCaseId,
  getTxId,
  getCompanyName,
  getNaicsInfo,
  getBrokerName,
  getComplianceStatusFromDoc,
} from "./dataExtraction";

function normalizeStatus(raw: string | null): SubmissionStatus {
  if (!raw) return "unknown";
  const status = raw.toLowerCase().replace("_", "-");
  if (status === "non-compliant") return "non-compliant";
  if (status === "compliant") return "compliant";
  if (status === "at-risk") return "at-risk";
  if (status === "evaluating") return "evaluating";
  if (status === "not-started") return "not_started";
  return "unknown";
}

export function buildNormalizedSubmission(
  doc: Submission,
  latestEval?: AgentEvaluation | null
): NormalizedSubmission {
  const caseId = getCaseId(doc) || "";
  const txId = getTxId(doc) || "";
  const { code, description } = getNaicsInfo(doc);
  const companyName = getCompanyName(doc);
  const brokerName = getBrokerName(doc);

  const statusFromDoc = getComplianceStatusFromDoc(doc);
  const statusFromEval = latestEval?.agentReasoning?.overallStatus || null;

  const finalStatus = normalizeStatus(statusFromEval || statusFromDoc);

  return {
    submissionId: caseId || txId || (doc.submissionId || doc.submission_id) || "",
    caseId,
    txId,
    companyName,
    naicsCode: code,
    naicsDescription: description,
    brokerName,
    status: finalStatus,
    createdAt: doc.timestamp || doc["created_at"] || null,
    evaluationMetadata: latestEval
      ? {
          lastEvaluatedAt: latestEval.evaluationDate,
          lastEvaluationType: "agent",
          guidelineVersion: latestEval.guidelineVersion,
        }
      : undefined,
  };
}
