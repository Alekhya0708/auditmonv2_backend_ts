// src/rules/evaluators/financialMetricsEvaluator.ts
import { ComplianceCheck } from "../models/ComplianceCheck";
import { generateId } from "../../utils/id";

export interface FinancialConfig {
  minRevenue?: number;
  maxRevenue?: number;
  minDebtToEquity?: number;
  maxDebtToEquity?: number;
  minCurrentRatio?: number;
}

interface RevenueInfo {
  current_year?: number;
  [key: string]: unknown;
}

interface FinancialBlock {
  revenue?: RevenueInfo;
  debt_to_equity?: number;
  current_ratio?: number;
  [key: string]: unknown;
}

interface Submission {
  financial?: FinancialBlock;
  [key: string]: unknown;
}

export class FinancialMetricsEvaluator {
  private readonly category = "Financial Assessment";
  private readonly checkIdPrefix = "FIN-";

  private readonly minRevenue: number;
  private readonly maxRevenue: number;
  private readonly minDebtToEquity: number;
  private readonly maxDebtToEquity: number;
  private readonly minCurrentRatio: number;

  constructor(config: FinancialConfig = {}) {
    // Defaults aligned with Python version
    this.minRevenue = config.minRevenue ?? 250_000;
    this.maxRevenue = config.maxRevenue ?? 50_000_000;
    this.minDebtToEquity = config.minDebtToEquity ?? 0;
    this.maxDebtToEquity = config.maxDebtToEquity ?? 2.0;
    this.minCurrentRatio = config.minCurrentRatio ?? 1.2;
  }

  public isApplicable(submission: Submission): boolean {
    // Only apply if submission has financial data
    return !!submission.financial;
  }

  public evaluate(submission: Submission): ComplianceCheck | null {
    if (!this.isApplicable(submission)) {
      return null;
    }

    const financial = submission.financial as FinancialBlock;
    const metricsEvaluated: string[] = [];
    const failedMetrics: string[] = [];
    const details: Record<string, unknown> = {};

    // --- Revenue check ---
    const revenueBlock = financial.revenue;
    if (revenueBlock && typeof revenueBlock.current_year === "number") {
      const revenue = revenueBlock.current_year;
      metricsEvaluated.push("revenue");
      details.revenue = revenue;

      if (revenue < this.minRevenue) {
        failedMetrics.push("revenue_below_minimum");
        details.min_revenue = this.minRevenue;
      }

      if (revenue > this.maxRevenue) {
        failedMetrics.push("revenue_above_maximum");
        details.max_revenue = this.maxRevenue;
      }
    }

    // --- Debt-to-equity check ---
    if (typeof financial.debt_to_equity === "number") {
      const debtToEquity = financial.debt_to_equity;
      metricsEvaluated.push("debt_to_equity");
      details.debt_to_equity = debtToEquity;

      if (debtToEquity < this.minDebtToEquity) {
        failedMetrics.push("debt_to_equity_below_minimum");
        details.min_debt_to_equity = this.minDebtToEquity;
      }

      if (debtToEquity > this.maxDebtToEquity) {
        failedMetrics.push("debt_to_equity_above_maximum");
        details.max_debt_to_equity = this.maxDebtToEquity;
      }
    }

    // --- Current ratio check ---
    if (typeof financial.current_ratio === "number") {
      const currentRatio = financial.current_ratio;
      metricsEvaluated.push("current_ratio");
      details.current_ratio = currentRatio;

      if (currentRatio < this.minCurrentRatio) {
        failedMetrics.push("current_ratio_below_minimum");
        details.min_current_ratio = this.minCurrentRatio;
      }
    }

    // Summary
    details.metrics_evaluated = metricsEvaluated;
    details.failed_metrics = failedMetrics;

    let status: ComplianceCheck["status"];
    let findings: string;

    if (failedMetrics.length > 0) {
      status = failedMetrics.length > 1 ? "non-compliant" : "at-risk";
      findings = `Financial metrics outside guidelines: ${failedMetrics.join(
        ", "
      )}`;
    } else {
      status = "compliant";
      findings = "Financial metrics within acceptable guidelines";
    }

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
