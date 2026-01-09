// backend-ts/src/rules/engine.ts
//
// Main rule engine that coordinates all evaluators (TS port of app/rules/engine.py)

import type { ComplianceCheck, EvaluationResult } from "./models/rule";
import { NaicsEvaluator } from "./evaluators/naicsEvaluator";
import { DocumentEvaluator } from "./evaluators/documentEvaluator";

type AnyDict = Record<string, any>;

export interface RuleEvaluator {
  // Each evaluator must expose an evaluate method (sync; engine wraps in async if needed)
  evaluate(submission: AnyDict): ComplianceCheck | null;
}

export class RuleEngine {
  private readonly evaluators: RuleEvaluator[];

  constructor(evaluators?: RuleEvaluator[]) {
    // Default evaluators mirror the Python version
    this.evaluators =
      evaluators ??
      [
        new NaicsEvaluator() as unknown as RuleEvaluator,
        new DocumentEvaluator() as unknown as RuleEvaluator,
      ];
  }

  /**
   * Evaluate a submission against all configured rules.
   * Mirrors Python's evaluate_submission but async and TS-typed.
   *
   * The second argument is kept for compatibility with RuleEngineService
   * (which passes { enhancedMode }), but is currently ignored.
   */
  async evaluateSubmission(
    submission: AnyDict,
    _options?: { enhancedMode?: boolean }
  ): Promise<EvaluationResult> {
    const checks: ComplianceCheck[] = [];

    for (const evaluator of this.evaluators) {
      try {
        const check = evaluator.evaluate(submission);
        if (check) {
          checks.push(check);
        }
      } catch (err: any) {
        console.error(
          `Error in evaluator ${evaluator.constructor.name}:`,
          err?.message ?? err
        );
      }
    }

    // Overall status logic
    let overallStatus: EvaluationResult["overallStatus"] = "compliant";

    for (const check of checks) {
      const status = String(check.status).toLowerCase();

      if (status === "non-compliant") {
        overallStatus = "non-compliant";
        break; // non-compliant takes precedence
      } else if (status === "at-risk" && overallStatus === "compliant") {
        overallStatus = "at-risk";
      }
    }

    const submissionId: string =
      (submission as any).submissionId ??
      (submission as any).tx_id ??
      (submission as any).case_id ??
      "unknown";

    return {
      submissionId,
      checks,
      overallStatus,
      timestamp: new Date(),
    };
  }
}

export const ruleEngine = new RuleEngine();
