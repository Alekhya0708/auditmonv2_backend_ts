export type SubmissionStatus =
  | "not_started"
  | "evaluating"
  | "completed"
  | "failed"
  | "compliant"
  | "non-compliant"
  | "at-risk"
  | "unknown";

export interface Submission {
  // IDs (different upstream fields)
  submissionId?: string;
  submission_id?: string;
  case_id?: string;
  caseId?: string;
  tx_id?: string;
  txId?: string;

  // Raw Mongo doc fields
  submission_data?: any;
  bp_parsed_response?: any;
  agent_auditsummary_response?: any;
  [key: string]: any;

  // Normalized shape used for responses
  normalized?: NormalizedSubmission;
}

export interface NormalizedSubmission {
  submissionId: string;
  caseId: string;
  txId: string;
  companyName: string | null;
  naicsCode: string | null;
  naicsDescription: string | null;
  brokerName: string | null;
  status: SubmissionStatus;
  createdAt?: string | null;
  evaluationMetadata?: EvaluationMetadata;
}

export interface EvaluationMetadata {
  lastEvaluatedAt?: string;
  lastEvaluationType?: "agent" | "rule_engine";
  guidelineVersion?: string;
}

