// src/rules/models/ComplianceCheck.ts
export interface ComplianceCheck {
  checkId: string;
  category: string;
  status: "compliant" | "at-risk" | "non-compliant" | string;
  findings: string;
  timestamp: Date;
  dataPoints: Record<string, unknown>;
}
