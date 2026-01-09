// src/rules/enhancedRuleEngine.ts
//
// Enhanced rule engine that integrates multiple evaluators (TS port of app/rules/enhanced_rule_engine.py)

import fs from "fs";
import path from "path";

import type { ComplianceCheck, EvaluationResult } from "./models/rule";
import { ComprehensiveInsuranceEvaluator } from "./evaluators/comprehensiveInsuranceEvaluator";
import { OverallRecommendationEvaluator } from "./evaluators/overallRecommendationEvaluator";

type AnyDict = Record<string, any>;

interface EnhancedRuleConfig {
  financial_metrics?: {
    min_revenue?: number;
    max_revenue?: number;
    max_debt_to_equity?: number;
    min_current_ratio?: number;
  };
  ratings?: {
    min_am_best?: string;
    min_composite_score?: number;
  };
  loss_history?: {
    max_loss_ratio?: number;
    max_large_losses?: number;
    max_open_claims?: number;
  };
  property?: {
    min_protection_class?: number;
    max_protection_class?: number;
    max_building_age?: number;
    max_tiv?: number;
    min_coastal_distance?: number;
    preferred_construction?: string[];
    high_risk_hazards?: string[];
  };
}

export class EnhancedRuleEngine {
  private static _instance: EnhancedRuleEngine | null = null;

  private enhancedEvaluators: Array<
    ComprehensiveInsuranceEvaluator | OverallRecommendationEvaluator
  > = [];

  private config: EnhancedRuleConfig;

  private initialized = false;

  private constructor() {
    this.config = this.loadConfig();
    this.initializeEvaluators();
    this.initialized = true;
  }

  /**
   * Singleton accessor – mirrors Python _instance pattern.
   */
  static getInstance(): EnhancedRuleEngine {
    if (!this._instance) {
      this._instance = new EnhancedRuleEngine();
    }
    return this._instance;
  }

  /**
   * Load the rule engine configuration from JSON or fallback defaults.
   */
  private loadConfig(): EnhancedRuleConfig {
    const envPath = process.env.ENHANCED_RULE_CONFIG_PATH;
    const defaultPath = path.join(
      __dirname,
      "..",
      "..",
      "config",
      "enhanced_rule_config.json"
    );

    const configPath = envPath || defaultPath;

    try {
      const raw = fs.readFileSync(configPath, "utf-8");
      return JSON.parse(raw);
    } catch (err: any) {
      console.warn(
        `Warning: Could not load enhanced config from ${configPath}, using defaults. Error: ${
          err?.message ?? String(err)
        }`
      );

      // Default config – mirrors Python fallback
      const fallback: EnhancedRuleConfig = {
        financial_metrics: {
          min_revenue: 250_000,
          max_revenue: 50_000_000,
          max_debt_to_equity: 2.0,
          min_current_ratio: 1.2,
        },
        ratings: {
          min_am_best: "B+",
          min_composite_score: 5,
        },
        loss_history: {
          max_loss_ratio: 0.5,
          max_large_losses: 2,
          max_open_claims: 3,
        },
        property: {
          min_protection_class: 1,
          max_protection_class: 7,
          max_building_age: 50,
          max_tiv: 25_000_000,
          min_coastal_distance: 5,
          preferred_construction: [
            "Non-Combustible",
            "Masonry Non-Combustible",
            "Modified Fire Resistive",
            "Fire Resistive",
          ],
          high_risk_hazards: [
            "Flammable Materials",
            "Chemical Storage",
            "No Sprinkler System",
            "Aging Electrical Systems",
            "Extended Response Time",
          ],
        },
      };

      return fallback;
    }
  }

  /**
   * Initialize evaluators – simplified: use comprehensive evaluator only + recommendation.
   */
  private initializeEvaluators(): void {
    console.log(
      "Initializing Enhanced Rule Engine with comprehensive evaluator..."
    );

    this.enhancedEvaluators = [
      // Main comprehensive evaluator (Stage 1 & 2 checks)
      new ComprehensiveInsuranceEvaluator(this.config as AnyDict),

      // Overall recommendation based on all checks
      new OverallRecommendationEvaluator(),
    ];

    console.log(
      `Enhanced Rule Engine initialized with ${this.enhancedEvaluators.length} evaluators`
    );
  }

  /**
   * Run all enhanced evaluators and return the raw list of ComplianceChecks.
   * Mirrors evaluate_enhanced in Python.
   */
  async evaluateEnhanced(submission: AnyDict): Promise<ComplianceCheck[]> {
    const checks: ComplianceCheck[] = [];

    for (const evaluator of this.enhancedEvaluators) {
      try {
        console.log(`Running evaluator: ${evaluator.constructor.name}`);

        if (evaluator instanceof ComprehensiveInsuranceEvaluator) {
          // Comprehensive evaluator returns a list of checks
          const result = await evaluator.evaluate(submission);
          if (Array.isArray(result) && result.length > 0) {
            checks.push(...result);
            console.log(
              `Comprehensive evaluator generated ${result.length} checks`
            );
          }
        } else if (evaluator instanceof OverallRecommendationEvaluator) {
          // Prefer evaluateWithChecks if available
          let recCheck: ComplianceCheck | null = null;

          if (typeof (evaluator as any).evaluateWithChecks === "function") {
            recCheck = await (evaluator as any).evaluateWithChecks(
              submission,
              checks
            );
          } else if (typeof evaluator.evaluate === "function") {
            recCheck = await evaluator.evaluate(submission);
          }

          if (recCheck) {
            checks.push(recCheck);
            console.log("Recommendation evaluator generated 1 check");
          }
        } else {
          // Fallback: any other evaluator type (defensive, in case we ever add more)
          const anyEvaluator = evaluator as any;
          const maybePromise = anyEvaluator.evaluate(submission);
          const result =
            maybePromise instanceof Promise ? await maybePromise : maybePromise;

          if (result) {
            checks.push(result);
            const ctorName =
              anyEvaluator?.constructor?.name ?? "UnknownEvaluator";
            console.log(`${ctorName} generated 1 check (generic)`);
          }
        }
      } catch (err: any) {
        console.error(
          `Error in enhanced evaluator ${(evaluator as any)?.constructor?.name ?? "UnknownEvaluator"}:`,
          err?.message ?? err
        );
        // swallow and continue, like Python
      }
    }

    console.log(`Total checks generated: ${checks.length}`);
    return checks;
  }

  /**
   * Public entrypoint: evaluate a submission and return EvaluationResult.
   * Mirrors evaluate_submission in Python (enhanced_mode=True).
   */
  async evaluateSubmission(
    submission: AnyDict,
    enhancedMode = true
  ): Promise<EvaluationResult> {
    const submissionId: string =
      submission.tx_id ?? submission.submissionId ?? "unknown";

    console.log(`Evaluating submission: ${submissionId}`);

    // We always use enhanced mode now
    const checks = enhancedMode
      ? await this.evaluateEnhanced(submission)
      : await this.evaluateEnhanced(submission); // same, flag kept for compatibility

    // Compute overall status
    let overallStatus: "compliant" | "at-risk" | "non-compliant" = "compliant";
    let nonCompliantCount = 0;
    let atRiskCount = 0;

    for (const check of checks) {
      if (check.status === "non-compliant") {
        nonCompliantCount += 1;
        overallStatus = "non-compliant";
      } else if (check.status === "at-risk" && overallStatus !== "non-compliant") {
        atRiskCount += 1;
        overallStatus = "at-risk";
      }
    }

    // Normalize casing for API compatibility
    let overallStatusTitle: EvaluationResult["overallStatus"];
    if (overallStatus === "non-compliant") {
      overallStatusTitle = "Non-Compliant";
    } else if (overallStatus === "at-risk") {
      overallStatusTitle = "At Risk";
    } else {
      overallStatusTitle = "Compliant";
    }

    console.log(
      `Overall status determined: ${overallStatusTitle} (Non-compliant: ${nonCompliantCount}, At-risk: ${atRiskCount})`
    );

    return {
      submissionId,
      checks,
      overallStatus: overallStatusTitle,
      timestamp: new Date(),
    };
  }

  /**
   * Helper: detect “enhanced” format (kept for parity – optional).
   * You can use this if you ever need to branch logic.
   */
  hasEnhancedFormat(submission: AnyDict): boolean {
    if (!submission || typeof submission !== "object") return false;

    return (
      "financial" in submission ||
      "locations" in submission ||
      "ratings" in submission ||
      "loss_history" in submission ||
      "documents" in submission ||
      ("bp_parsed_response" in submission &&
        submission.bp_parsed_response &&
        submission.bp_parsed_response.Common) ||
      (submission.tx_id &&
        typeof submission.tx_id === "string" &&
        submission.tx_id.startsWith("ENH-"))
    );
  }

  /**
   * Convert enhanced format → original format (kept for compatibility).
   */
  toOriginalFormat(submission: AnyDict): AnyDict {
    const original: AnyDict = {};

    if (submission.tx_id) {
      original.submissionId = submission.tx_id;
    } else if (submission.submissionId) {
      original.submissionId = submission.submissionId;
    }

    if (submission.created_on) {
      original.created_at = submission.created_on;
    }

    if (submission.status) {
      original.status = submission.status;
    }

    if (submission.documents) {
      original.documents = submission.documents;
    }

    if (submission.bp_parsed_response?.Common?.Firmographics) {
      const firm = submission.bp_parsed_response.Common.Firmographics;
      original.insured = {} as AnyDict;

      if (firm.company_name?.value) {
        original.insured.name = firm.company_name.value;
      }

      const naicsData = firm.primary_naics_2017;
      if (Array.isArray(naicsData) && naicsData.length > 0) {
        const entry = naicsData[0];
        if (entry && typeof entry === "object") {
          original.insured.industry = {
            code: entry.code,
            description: entry.desc,
          };
        }
      }
    }

    return original;
  }

  /**
   * Convert original format → enhanced format (kept for compatibility).
   */
  toEnhancedFormat(submission: AnyDict): AnyDict {
    const enhanced: AnyDict = {};

    if (submission.submissionId) {
      enhanced.tx_id = submission.submissionId;
    } else if (submission.tx_id) {
      enhanced.tx_id = submission.tx_id;
    }

    if (submission.created_at) {
      enhanced.created_on = submission.created_at;
    } else if (submission.created_on) {
      enhanced.created_on = submission.created_on;
    }

    if (submission.status) {
      enhanced.status = submission.status;
    }

    if (submission.documents) {
      enhanced.documents = submission.documents;
    }

    enhanced.bp_parsed_response = {
      Common: {
        "Broker Details": {},
        Firmographics: {},
        "Product Details": {},
        "Limits and Coverages": {},
      },
    };

    if (submission.insured) {
      const insured = submission.insured;
      const firm =
        enhanced.bp_parsed_response.Common.Firmographics as AnyDict;

      if (insured.name) {
        firm.company_name = { value: insured.name };
      }

      if (insured.industry) {
        const industry = insured.industry;
        const naicsEntry: AnyDict = {};
        if (industry.code) naicsEntry.code = industry.code;
        if (industry.description) naicsEntry.desc = industry.description;

        firm.primary_naics_2017 = [naicsEntry];
      }
    }

    return enhanced;
  }
}

// Singleton export (similar to Python `enhanced_rule_engine = EnhancedRuleEngine()`)
export const enhancedRuleEngine = EnhancedRuleEngine.getInstance();
