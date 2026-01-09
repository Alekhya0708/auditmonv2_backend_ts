// src/rules/evaluators/baseEvaluator.ts
/**
 * Shared base evaluator for rule engine evaluators.
 * Provides config storage and a helper to build ComplianceCheck objects.
 */

import { ComplianceCheck } from "../models/ComplianceCheck";

export type EvaluatorConfig = Record<string, unknown>;

interface CreateCheckOptions {
  check_id_suffix: string;
  status: ComplianceCheck["status"];
  findings: string;
  data_points?: Record<string, unknown>;
}

export abstract class BaseEvaluator {
  protected readonly config: EvaluatorConfig;
  protected category = "General";
  protected check_id_prefix = "";

  constructor(config: EvaluatorConfig = {}) {
    this.config = config;
  }

  protected createCheck({
    check_id_suffix,
    status,
    findings,
    data_points,
  }: CreateCheckOptions): ComplianceCheck {
    return {
      checkId: `${this.check_id_prefix}${check_id_suffix}`,
      category: this.category,
      status,
      findings,
      timestamp: new Date(),
      dataPoints: data_points ?? {},
    };
  }
}
