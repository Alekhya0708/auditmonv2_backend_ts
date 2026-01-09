// backend-ts/src/services/ruleEngine.ts
//
// Thin service wrapper around the core rules/engine.
// Goal: one place for the rest of the app to call the rule engine,
// without re-importing ../rules/engine everywhere.
//

import { ruleEngine } from "../rules/engine";

export interface RuleEngineOptions {
  /**
   * Whether to run the enhanced rule engine path.
   * This mirrors the Python `enhanced_mode=True` flag.
   */
  enhancedMode?: boolean;
}

/**
 * Minimal shape of what the rule engine returns.
 * The concrete engine may add more fields; we keep this open.
 */
export interface RuleEngineEvaluation {
  overallStatus?: string; // e.g. "Compliant", "Non-Compliant", "At Risk"
  overall_status?: string; // for snake_case compatibility if needed
  checks?: any[]; // list of check objects (engine defines full shape)
  [key: string]: any;
}

export class RuleEngineService {
  // You can swap this for enhancedRuleEngine later if needed.
  // The type is intentionally loose to avoid coupling to engine internals.
  private readonly engine: any;

  constructor(engineInstance: any = ruleEngine) {
    this.engine = engineInstance;
  }

  /**
   * Evaluate a submission with the rule engine.
   *
   * @param submissionData - Already-normalized submission payload
   *                         (e.g. from extractSubmissionData()).
   * @param options - Controls enhanced vs basic mode.
   */
  async evaluateSubmission(
    submissionData: unknown,
    options: RuleEngineOptions = {}
  ): Promise<RuleEngineEvaluation> {
    const enhancedMode = options.enhancedMode ?? true;

    // We deliberately pass an options object as the second arg.
    // If the underlying engine ignores it, fine. If it supports it,
    // we get enhanced behavior without changing call sites again.
    const result = await this.engine.evaluateSubmission(submissionData, {
      enhancedMode,
    });

    return result as RuleEngineEvaluation;
  }

  /**
   * Convenience alias when you explicitly want enhanced behavior.
   */
  async evaluateEnhanced(
    submissionData: unknown
  ): Promise<RuleEngineEvaluation> {
    return this.evaluateSubmission(submissionData, { enhancedMode: true });
  }

  /**
   * Convenience alias when you explicitly want the basic path.
   * (If your engine doesn't differentiate, this just passes through.)
   */
  async evaluateBasic(
    submissionData: unknown
  ): Promise<RuleEngineEvaluation> {
    return this.evaluateSubmission(submissionData, { enhancedMode: false });
  }
}

// Singleton instance used by most of the app.
export const ruleEngineService = new RuleEngineService();
