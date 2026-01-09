import type { Submission } from "../types/submission";

function safeGet(obj: any, path: string[]): any {
  let current = obj;
  for (const part of path) {
    if (!current || typeof current !== "object") return null;
    current = current[part];
  }
  return current ?? null;
}

export function getCaseId(doc: Submission): string | null {
  return (
    doc.case_id ||
    (doc as any).caseId ||
    (doc as any).submissionId ||
    (doc as any).submission_id ||
    null
  );
}

export function getTxId(doc: Submission): string | null {
  return doc.tx_id || (doc as any).txId || null;
}

export function getCompanyName(doc: Submission): string | null {
  return (
    safeGet(doc, [
      "submission_data",
      "Common",
      "Firmographics",
      "company_name",
      "value",
    ]) || null
  );
}

export function getNaicsInfo(
  doc: Submission
): { code: string | null; description: string | null } {
  const arr =
    safeGet(doc, [
      "submission_data",
      "Common",
      "Firmographics",
      "primary_naics_2017",
    ]) || [];
  if (!Array.isArray(arr) || arr.length === 0) {
    return { code: null, description: null };
  }
  const first = arr[0] || {};
  return {
    code: first.naics_code || null,
    description: first.naics_desc || null,
  };
}

export function getBrokerName(doc: Submission): string | null {
  return (
    safeGet(doc, [
      "submission_data",
      "Common",
      "Broker_Details",
      "broker_name",
      "value",
    ]) || null
  );
}

// The spec says: never trust submission.status; use agent_auditsummary_response.parsed_data.overall_status
export function getComplianceStatusFromDoc(doc: Submission): string | null {
  const parsed =
    doc.agent_auditsummary_response?.parsed_data ||
    doc.bp_parsed_response?.parsed_data;
  if (!parsed) return null;

  let status = parsed.overall_status || parsed.overallStatus;
  if (!status || typeof status !== "string") return null;

  status = status.toLowerCase().replace("_", "-");
  if (
    ![
      "compliant",
      "non-compliant",
      "at-risk",
      "evaluating",
      "not-started",
    ].includes(status)
  ) {
    return null;
  }
  return status;
}
