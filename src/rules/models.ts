// src/rules/models.ts
export type OverallStatus = "Compliant" | "At Risk" | "Non-Compliant" | "Unknown";

export interface ComplianceCheck {
  id: string;
  name: string;
  status: "pass" | "fail" | "warning" | "info";
  details?: string;
}

export interface EvaluationResult {
  submission_id: string;
  checks: ComplianceCheck[];
  overall_status: OverallStatus;
  timestamp: string;
}
