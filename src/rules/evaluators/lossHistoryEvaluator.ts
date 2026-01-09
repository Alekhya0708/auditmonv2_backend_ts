// src/rules/evaluators/lossHistoryEvaluator.ts
import { ComplianceCheck } from "../models/ComplianceCheck";
import { generateId } from "../../utils/id";

export interface LossHistoryConfig {
  maxLossRatio?: number;
  maxLargeLosses?: number;
  maxOpenClaims?: number;
}

interface LossSummary {
  loss_ratio?: number;
  large_losses?: number;
  open_claims?: number;
  total_claims?: number;
  [key: string]: unknown;
}

interface LossHistory {
  summary?: LossSummary;
  [key: string]: unknown;
}

interface Submission {
  loss_history?: LossHistory;
  [key: string]: unknown;
}

export class LossHistoryEvaluator {
  private readonly category = "Claims History";
  private readonly checkIdPrefix = "LOSS-";

  private readonly maxLossRatio: number;
  private readonly maxLargeLosses: number;
  private readonly maxOpenClaims: number;

  constructor(config: LossHistoryConfig = {}) {
    this.maxLossRatio = config.maxLossRatio ?? 0.5;
    this.maxLargeLosses = config.maxLargeLosses ?? 2;
    this.maxOpenClaims = config.maxOpenClaims ?? 3;
  }

  public isApplicable(submission: Submission): boolean {
    // Only apply if submission has loss history data
    return (
      !!submission.loss_history &&
      !!submission.loss_history.summary
    );
  }

  public evaluate(submission: Submission): ComplianceCheck | null {
    if (!this.isApplicable(submission)) {
      return null;
    }

    const lossSummary = submission.loss_history!.summary as LossSummary;

    const factorsEvaluated: string[] = [];
    const failedFactors: string[] = [];
    const details: Record<string, unknown> = {};

    // --- Loss ratio check ---
    if (typeof lossSummary.loss_ratio === "number") {
      const lossRatio = lossSummary.loss_ratio;
      factorsEvaluated.push("loss_ratio");
      details.loss_ratio = lossRatio;

      if (lossRatio > this.maxLossRatio) {
        failedFactors.push("loss_ratio_above_maximum");
        details.max_loss_ratio = this.maxLossRatio;
      }
    }

    // --- Large losses check ---
    if (typeof lossSummary.large_losses === "number") {
      const largeLosses = lossSummary.large_losses;
      factorsEvaluated.push("large_losses");
      details.large_losses = largeLosses;

      if (largeLosses > this.maxLargeLosses) {
        failedFactors.push("too_many_large_losses");
        details.max_large_losses = this.maxLargeLosses;
      }
    }

    // --- Open claims check ---
    if (typeof lossSummary.open_claims === "number") {
      const openClaims = lossSummary.open_claims;
      factorsEvaluated.push("open_claims");
      details.open_claims = openClaims;

      if (openClaims > this.maxOpenClaims) {
        failedFactors.push("too_many_open_claims");
        details.max_open_claims = this.maxOpenClaims;
      }
    }

    // --- Total claims + percent open ---
    if (typeof lossSummary.total_claims === "number") {
      const totalClaims = lossSummary.total_claims;
      factorsEvaluated.push("total_claims");
      details.total_claims = totalClaims;

      if (
        typeof lossSummary.open_claims === "number" &&
        totalClaims > 0
      ) {
        const percentOpen = lossSummary.open_claims / totalClaims;
        details.percent_open = percentOpen;

        if (percentOpen > 0.5) {
          failedFactors.push("high_percentage_open_claims");
        }
      }
    }

    // Determine status + findings
    let status: ComplianceCheck["status"];
    let findings: string;

    if (failedFactors.length > 0) {
      status = failedFactors.length > 1 ? "non-compliant" : "at-risk";
      findings = `Loss history exceeds guidelines: ${failedFactors.join(
        ", "
      )}`;
    } else {
      status = "compliant";
      findings = "Loss history within acceptable parameters";
    }

    details.factors_evaluated = factorsEvaluated;
    details.failed_factors = failedFactors;

    return {
      checkId: `${this.checkIdPrefix}${generateId()}`,
      category: this.category,
      status,
      findings,
      timestamp: new Date(),
      dataPoints: details,
    };
  }
}
