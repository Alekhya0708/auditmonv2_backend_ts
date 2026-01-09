// src/rules/models/rule.ts

export type CheckStatus =
  | "compliant"
  | "non-compliant"
  | "at-risk"
  | "unknown";

export interface ComplianceCheck {
  checkId: string;
  category: string;
  status: CheckStatus | string;
  findings: string;
  timestamp: Date;
  dataPoints?: Record<string, any>;
}

export interface EvaluationResult {
  submissionId: string;
  overallStatus: CheckStatus | string;
  timestamp: Date;
  checks: ComplianceCheck[];
  engineVersion?: string;
}
