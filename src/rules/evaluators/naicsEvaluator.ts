// src/rules/evaluators/naicsEvaluator.ts
import { ComplianceCheck } from "../models/ComplianceCheck";
import { generateId } from "../../utils/id";

export interface NaicsEvaluatorConfig {
  naicsRuleEnabled?: boolean;
  restrictedNaicsCodes?: string[];
}

interface FirmographicsNaicsEntry {
  code?: string;
  desc?: string;
  [key: string]: unknown;
}

interface Firmographics {
  primary_naics_2017?: Array<FirmographicsNaicsEntry | string>;
  [key: string]: unknown;
}

interface BpParsedResponseCommon {
  Firmographics?: Firmographics;
  [key: string]: unknown;
}

interface BpParsedResponse {
  Common?: BpParsedResponseCommon;
  [key: string]: unknown;
}

interface InsuredIndustry {
  code?: string;
  description?: string;
  [key: string]: unknown;
}

interface Insured {
  industry?: InsuredIndustry;
  [key: string]: unknown;
}

interface RiskAppetite {
  is_restricted_naics?: boolean;
  [key: string]: unknown;
}

interface Underwriting {
  risk_appetite?: RiskAppetite;
  [key: string]: unknown;
}

export interface NaicsSubmission {
  bp_parsed_response?: BpParsedResponse;
  insured?: Insured;
  underwriting?: Underwriting;
  submissionId?: string;
  tx_id?: string;
  [key: string]: unknown;
}

export class NaicsEvaluator {
  private readonly category = "Risk Appetite";
  private readonly checkIdPrefix = "NAICS-";

  private readonly naicsRuleEnabled: boolean;
  private readonly restrictedNaicsCodes: string[];

  constructor(config: NaicsEvaluatorConfig = {}) {
    this.naicsRuleEnabled = config.naicsRuleEnabled ?? true;
    // No defaults – mirrors Python behavior
    this.restrictedNaicsCodes = config.restrictedNaicsCodes ?? [];
  }

  public isEnabled(): boolean {
    return this.naicsRuleEnabled;
  }

  private extractNaicsFromBp(submission: NaicsSubmission): string | null {
    const firm = submission.bp_parsed_response?.Common?.Firmographics;
    const naicsData = firm?.primary_naics_2017;

    if (!naicsData || naicsData.length === 0) return null;

    const first = naicsData[0];

    if (typeof first === "string") {
      return first;
    }

    if (first && typeof first === "object") {
      const code = (first as FirmographicsNaicsEntry).code;
      if (code && typeof code === "string") {
        return code;
      }
    }

    return null;
  }

  private extractNaicsFromOriginal(submission: NaicsSubmission): string | null {
    const code = submission.insured?.industry?.code;
    return code && typeof code === "string" ? code : null;
  }

  private extractNaicsFromTestId(submissionId?: string): string | null {
    if (!submissionId || !submissionId.startsWith("TEST-NAICS-")) {
      return null;
    }

    const parts = submissionId.split("-");
    const tail = parts[parts.length - 1];

    if (tail.length === 4 && /^\d+$/.test(tail)) {
      return tail;
    }

    return null;
  }

  private extractNaicsCode(submission: NaicsSubmission): string | null {
    let naicsCode: string | null = null;

    const riskAppetite = submission.underwriting?.risk_appetite;

    // If explicitly marked restricted, prioritize finding a code, else use placeholder
    if (riskAppetite?.is_restricted_naics) {
      naicsCode =
        this.extractNaicsFromBp(submission) ??
        this.extractNaicsFromOriginal(submission) ??
        "RESTRICTED";
      return naicsCode;
    }

    // Normal path: enhanced → original → test id
    naicsCode =
      this.extractNaicsFromBp(submission) ??
      this.extractNaicsFromOriginal(submission) ??
      this.extractNaicsFromTestId(submission.submissionId);

    return naicsCode ?? null;
  }

  private extractIndustryDescription(submission: NaicsSubmission): string {
    const firm = submission.bp_parsed_response?.Common?.Firmographics;
    const naicsData = firm?.primary_naics_2017;

    if (naicsData && naicsData.length > 0) {
      const first = naicsData[0];
      if (first && typeof first === "object") {
        const desc = (first as FirmographicsNaicsEntry).desc;
        if (typeof desc === "string" && desc.trim()) {
          return desc;
        }
      }
    }

    const originalDesc = submission.insured?.industry?.description;
    if (typeof originalDesc === "string" && originalDesc.trim()) {
      return originalDesc;
    }

    return "Unknown";
  }

  public evaluate(submission: NaicsSubmission): ComplianceCheck | null {
    if (!this.isEnabled()) {
      return null;
    }

    const restrictedCodes = this.restrictedNaicsCodes;
    const industryCode = this.extractNaicsCode(submission);

    // Debug equivalent of Python print
    console.log(
      "NAICS Evaluator - Checking industry code:",
      industryCode,
      "against restricted codes:",
      restrictedCodes
    );

    const submissionId =
      submission.tx_id ?? submission.submissionId ?? "unknown";

    if (!industryCode) {
      return {
        checkId: `${this.checkIdPrefix}${generateId()}`,
        category: this.category,
        status: "at-risk",
        findings: "Missing industry code in submission",
        timestamp: new Date(),
        dataPoints: {
          missingField: "industry code",
          submissionId,
        },
      };
    }

    const isRestricted = restrictedCodes.includes(industryCode);
    const industryDescription = this.extractIndustryDescription(submission);

    if (isRestricted) {
      return {
        checkId: `${this.checkIdPrefix}${generateId()}`,
        category: this.category,
        status: "non-compliant",
        findings: `Industry code ${industryCode} is in the restricted list`,
        timestamp: new Date(),
        dataPoints: {
          industryCode,
          industryDescription,
          restrictedCodes: restrictedCodes.join(", "),
          submissionId,
        },
      };
    }

    return {
      checkId: `${this.checkIdPrefix}${generateId()}`,
      category: this.category,
      status: "compliant",
      findings: "Industry classification within acceptable parameters",
      timestamp: new Date(),
      dataPoints: {
        industryCode,
        industryDescription,
        submissionId,
      },
    };
  }
}
