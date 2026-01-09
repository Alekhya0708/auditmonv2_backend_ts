// src/rules/evaluators/requiredExclusionsEvaluator.ts
/**
 * Required exclusions evaluator for the rule engine (TypeScript port)
 */

import { BaseEvaluator } from "./baseEvaluator";
import { ComplianceCheck } from "../models/ComplianceCheck";
import { generateId } from "../../utils/id";

interface RiskAppetite {
  required_exclusions?: string[];
  [key: string]: unknown;
}

interface Underwriting {
  risk_appetite?: RiskAppetite;
  [key: string]: unknown;
}

interface SubmissionDocument {
  document_name?: string;
  [key: string]: unknown;
}

export interface RequiredExclusionsSubmission {
  underwriting?: Underwriting;
  documents?: SubmissionDocument[];
  [key: string]: unknown;
}

export class RequiredExclusionsEvaluator extends BaseEvaluator {
  constructor(config?: Record<string, unknown> | null) {
    super(config ?? {});
    this.category = "Required Exclusions";
    this.check_id_prefix = "EXCL-";
  }

  public is_applicable(submission: RequiredExclusionsSubmission): boolean {
    const required =
      submission.underwriting?.risk_appetite?.required_exclusions;
    return Array.isArray(required) && required.length > 0;
  }

  public evaluate(
    submission: RequiredExclusionsSubmission
  ): ComplianceCheck | null {
    if (!this.is_applicable(submission)) {
      return null;
    }

    const requiredExclusions =
      submission.underwriting!.risk_appetite!.required_exclusions ?? [];

    const details: Record<string, unknown> = {
      required_exclusions: requiredExclusions,
      missing_exclusions: [] as string[],
    };

    // If there are no documents at all → same as Python: hard non-compliant
    if (!submission.documents || submission.documents.length === 0) {
      details.missing_exclusions = requiredExclusions;

      return this.createCheck({
        check_id_suffix: generateId(),
        status: "non-compliant",
        findings: `Missing ${requiredExclusions.length} required exclusion forms`,
        data_points: details,
      });
    }

    const documents = submission.documents;
    const missingExclusions: string[] = [];

    for (const exclusion of requiredExclusions) {
      let exclusionFormFound = false;
      const exclusionLower = exclusion.toLowerCase();

      for (const doc of documents) {
        const docNameLower = (doc.document_name ?? "").toLowerCase();

        if (
          docNameLower.includes(exclusionLower) &&
          (docNameLower.includes("exclusion") ||
            docNameLower.includes("endorsement"))
        ) {
          exclusionFormFound = true;
          break;
        }
      }

      if (!exclusionFormFound) {
        missingExclusions.push(exclusion);
      }
    }

    details.missing_exclusions = missingExclusions;

    let status: ComplianceCheck["status"];
    let findings: string;

    if (missingExclusions.length > 0) {
      status =
        missingExclusions.length > 1 ? "non-compliant" : "at-risk";
      findings = `Missing required exclusion forms: ${missingExclusions.join(
        ", "
      )}`;
    } else {
      status = "compliant";
      findings = "All required exclusion forms are present";
    }

    return this.createCheck({
      check_id_suffix: generateId(),
      status,
      findings,
      data_points: details,
    });
  }
}
