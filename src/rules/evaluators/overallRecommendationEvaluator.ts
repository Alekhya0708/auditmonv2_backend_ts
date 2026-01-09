// src/rules/evaluators/overallRecommendationEvaluator.ts
import { ComplianceCheck } from "../models/ComplianceCheck";
import { generateId } from "../../utils/id";

export interface UnderwritingRiskAppetite {
  is_restricted_naics?: boolean;
  [key: string]: unknown;
}

export interface Underwriting {
  risk_appetite?: UnderwritingRiskAppetite;
  [key: string]: unknown;
}

export interface FirmographicsNaicsEntry {
  code?: string;
  desc?: string;
  [key: string]: unknown;
}

export interface Firmographics {
  primary_naics_2017?: Array<FirmographicsNaicsEntry | string>;
  [key: string]: unknown;
}

export interface BpParsedResponseCommon {
  Firmographics?: Firmographics;
  [key: string]: unknown;
}

export interface BpParsedResponse {
  Common?: BpParsedResponseCommon;
  [key: string]: unknown;
}

export interface InsuredIndustry {
  code?: string;
  description?: string;
  [key: string]: unknown;
}

export interface Insured {
  industry?: InsuredIndustry;
  [key: string]: unknown;
}

export interface SubmissionDocument {
  status?: string;
  document_type?: string;
  name?: string;
  [key: string]: unknown;
}

export interface LossHistorySummary {
  large_losses?: number;
  loss_ratio?: number;
  total_claims?: number;
  open_claims?: number;
  [key: string]: unknown;
}

export interface LossHistory {
  summary?: LossHistorySummary;
  [key: string]: unknown;
}

export interface PrimaryLocation {
  distance_to_coast?: number;
  construction_type?: string;
  special_hazards?: string[];
  [key: string]: unknown;
}

export interface Locations {
  primary_location?: PrimaryLocation;
  [key: string]: unknown;
}

export interface FinancialRevenue {
  current_year?: number;
  [key: string]: unknown;
}

export interface Financial {
  revenue?: FinancialRevenue;
  debt_to_equity?: number;
  current_ratio?: number;
  [key: string]: unknown;
}

export interface ExistingRecommendation {
  decision: "Accept" | "Refer" | "Decline" | string;
  critical_issues?: string[];
  warnings?: string[];
  notes?: string;
  [key: string]: unknown;
}

export interface OverallSubmission {
  underwriting?: Underwriting;
  bp_parsed_response?: BpParsedResponse;
  insured?: Insured;
  documents?: SubmissionDocument[];
  loss_history?: LossHistory;
  locations?: Locations;
  financial?: Financial;
  recommendation?: ExistingRecommendation;
  [key: string]: unknown;
}

export class OverallRecommendationEvaluator {
  private readonly category = "Overall Recommendation";
  private readonly checkIdPrefix = "REC-";

  public isApplicable(_submission: OverallSubmission): boolean {
    // Always applicable
    return true;
  }

  private collectIssuesFromChecks(
    checks: ComplianceCheck[]
  ): { criticalIssues: string[]; warnings: string[] } {
    const criticalIssues: string[] = [];
    const warnings: string[] = [];

    for (const check of checks) {
      // Skip our own checks to avoid recursion
      if (check.category === this.category) continue;

      if (check.status === "non-compliant") {
        criticalIssues.push(check.findings);
      } else if (check.status === "at-risk") {
        warnings.push(check.findings);
      }
    }

    return { criticalIssues, warnings };
  }

  public evaluateWithChecks(
    submission: OverallSubmission,
    previousChecks: ComplianceCheck[]
  ): ComplianceCheck {
    const { criticalIssues, warnings } =
      this.collectIssuesFromChecks(previousChecks);

    let recommendation: string;
    let notes: string;
    let status: ComplianceCheck["status"];

    if (criticalIssues.length > 0) {
      recommendation = "Decline";
      notes = "Submission has critical issues that fall outside of risk appetite";
      status = "non-compliant";
    } else if (warnings.length > 0) {
      recommendation = "Refer";
      notes = "Submission has potential issues requiring underwriter review";
      status = "at-risk";
    } else {
      recommendation = "Accept";
      notes = "Submission meets all underwriting guidelines";
      status = "compliant";
    }

    const dataPoints = {
      recommendation,
      critical_issues: criticalIssues,
      warnings,
      notes,
    };

    return {
      checkId: `${this.checkIdPrefix}${generateId()}`,
      category: this.category,
      status,
      findings: notes,
      timestamp: new Date(),
      dataPoints,
    };
  }

  public evaluate(submission: OverallSubmission): ComplianceCheck {
    const criticalIssues: string[] = [];
    const warnings: string[] = [];

    // 1. If submission already has a recommendation, use it directly
    if (submission.recommendation) {
      const rec = submission.recommendation;
      const recommendation = rec.decision;
      const details = {
        recommendation,
        critical_issues: rec.critical_issues ?? [],
        warnings: rec.warnings ?? [],
        notes: rec.notes ?? "",
      };

      const status: ComplianceCheck["status"] =
        recommendation === "Decline"
          ? "non-compliant"
          : recommendation === "Refer"
          ? "at-risk"
          : "compliant";

      return {
        checkId: `${this.checkIdPrefix}${generateId()}`,
        category: this.category,
        status,
        findings: details.notes || "Recommendation generated",
        timestamp: new Date(),
        dataPoints: details,
      };
    }

    // 2. Restricted NAICS (underwriting.risk_appetite.is_restricted_naics)
    const riskAppetite = submission.underwriting?.risk_appetite;
    if (riskAppetite?.is_restricted_naics) {
      criticalIssues.push("Business class in restricted NAICS code");
    }

    // 3. NAICS code: enhanced → original
    let naicsCode: string | undefined;

    const firm = submission.bp_parsed_response?.Common?.Firmographics;
    const naicsData = firm?.primary_naics_2017;
    if (naicsData && naicsData.length > 0) {
      const first = naicsData[0];
      if (typeof first === "object" && first && "code" in first) {
        naicsCode = (first as FirmographicsNaicsEntry).code;
      }
    }

    if (!naicsCode && submission.insured?.industry?.code) {
      naicsCode = submission.insured.industry.code;
    }

    if (
      naicsCode &&
      ["6531", "7371", "3579", "2834", "3332", "3339"].includes(naicsCode)
    ) {
      criticalIssues.push(`NAICS code ${naicsCode} is in the restricted list`);
    }

    // 4. Documents (missing / incomplete) – Application / Property / GL
    if (Array.isArray(submission.documents)) {
      let missingRequiredDocs = 0;
      let incompleteRequiredDocs = 0;

      for (const doc of submission.documents) {
        const status = doc.status;
        const docType = doc.document_type;

        const isRequiredType =
          docType === "Application" ||
          docType === "Property" ||
          docType === "GL";

        if (!isRequiredType) continue;

        if (status === "Missing") {
          missingRequiredDocs++;
        } else if (status === "Incomplete") {
          incompleteRequiredDocs++;
        }
      }

      if (missingRequiredDocs > 0) {
        criticalIssues.push(
          `Missing ${missingRequiredDocs} required documents`
        );
      }

      if (incompleteRequiredDocs > 0) {
        warnings.push(
          `Incomplete ${incompleteRequiredDocs} required documents`
        );
      }
    } else if (!submission.documents) {
      criticalIssues.push("No documents provided with submission");
    }

    // 5. Loss history
    const lossSummary = submission.loss_history?.summary;
    if (lossSummary) {
      const largeLosses = lossSummary.large_losses ?? 0;
      const lossRatio = lossSummary.loss_ratio ?? 0;

      if (largeLosses > 2) {
        criticalIssues.push(`Multiple large losses (${largeLosses})`);
      }

      if (lossRatio > 0.6) {
        const percent = (lossRatio * 100).toFixed(1);
        criticalIssues.push(`High loss ratio (${percent}%)`);
      }
    }

    // 6. Property exposures (locations.primary_location)
    const primaryLocation = submission.locations?.primary_location;
    if (primaryLocation) {
      const distanceToCoast = primaryLocation.distance_to_coast ?? 100;
      if (distanceToCoast < 5) {
        warnings.push(`Property within ${distanceToCoast} miles of coast`);
      }

      const preferredConstruction = [
        "Non-Combustible",
        "Masonry Non-Combustible",
        "Modified Fire Resistive",
        "Fire Resistive",
      ];

      const constructionType = primaryLocation.construction_type;
      if (
        constructionType &&
        !preferredConstruction.includes(constructionType)
      ) {
        warnings.push(`Construction type ${constructionType} not preferred`);
      }

      const highRiskHazards = [
        "Flammable Materials",
        "Chemical Storage",
        "No Sprinkler System",
      ];
      const specialHazards = primaryLocation.special_hazards ?? [];
      if (Array.isArray(specialHazards) && specialHazards.length > 0) {
        const detected = specialHazards.filter((h) =>
          highRiskHazards.includes(h)
        );
        if (detected.length > 0) {
          warnings.push(
            `High risk hazards present: ${detected.join(", ")}`
          );
        }
      }
    }

    // 7. Financial metrics
    const financial = submission.financial;
    if (financial) {
      const revenue = financial.revenue?.current_year;
      if (typeof revenue === "number") {
        if (revenue < 250_000) {
          warnings.push(
            `Revenue below minimum threshold ($${revenue.toLocaleString()} < $250,000)`
          );
        }
        if (revenue > 50_000_000) {
          warnings.push(
            `Revenue above maximum threshold ($${revenue.toLocaleString()} > $50,000,000)`
          );
        }
      }

      const debtToEquity = financial.debt_to_equity;
      if (typeof debtToEquity === "number" && debtToEquity > 2.0) {
        warnings.push(
          `Debt-to-equity ratio above maximum (${debtToEquity.toFixed(1)} > 2.0)`
        );
      }

      const currentRatio = financial.current_ratio;
      if (typeof currentRatio === "number" && currentRatio < 1.2) {
        warnings.push(
          `Current ratio below minimum (${currentRatio.toFixed(1)} < 1.2)`
        );
      }
    }

    // 8. Final recommendation
    let recommendation: string;
    let notes: string;
    let status: ComplianceCheck["status"];

    if (criticalIssues.length > 0) {
      recommendation = "Decline";
      notes = "Submission has critical issues that fall outside of risk appetite";
      status = "non-compliant";
    } else if (warnings.length > 0) {
      recommendation = "Refer";
      notes = "Submission has potential issues requiring underwriter review";
      status = "at-risk";
    } else {
      recommendation = "Accept";
      notes = "Submission meets all underwriting guidelines";
      status = "compliant";
    }

    const dataPoints = {
      recommendation,
      critical_issues: criticalIssues,
      warnings,
      notes,
    };

    return {
      checkId: `${this.checkIdPrefix}${generateId()}`,
      category: this.category,
      status,
      findings: notes,
      timestamp: new Date(),
      dataPoints,
    };
  }
}
