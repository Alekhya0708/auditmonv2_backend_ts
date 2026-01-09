export interface ComplianceCheck {
  checkId: string;
  category: string;
  status: "compliant" | "non-compliant" | "at-risk" | "unknown";
  findings: string;
  timestamp: string;
  dataPoints: Record<string, any>;
}

export interface AgentReasoning {
  overallStatus: string;
  inProgress: boolean;
  confidenceScore?: number;
  summary?: string;
}

export interface AgentEvaluation {
  evaluationId: string;
  submissionId: string;
  caseId: string;
  programId?: string;
  guidelineVersion?: string;
  guidelineEffectiveDate?: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  evaluationDate: string;
  checksPerformed?: ComplianceCheck[];
  agentReasoning: AgentReasoning;
  agentAuditsummaryResponse?: any;
}

export interface RuleEvaluationResult {
  submissionId: string;
  checks: ComplianceCheck[];
  overallStatus: "compliant" | "non-compliant" | "at-risk" | "unknown";
  evaluatedAt: string;
  ruleVersionId?: string;
}
