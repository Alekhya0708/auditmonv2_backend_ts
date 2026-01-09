// src/rules/evaluators/ratingEvaluator.ts
/**
 * Rating agency evaluator for the rule engine (TypeScript port)
 */

import { BaseEvaluator } from "./baseEvaluator";
import { ComplianceCheck } from "../models/ComplianceCheck";
import { generateId } from "../../utils/id";

export interface RatingsData {
  am_best?: string;
  composite_rating_score?: number;
  [key: string]: unknown;
}

export interface RatingSubmission {
  ratings?: RatingsData;
  [key: string]: unknown;
}

interface RatingConfig {
  min_am_best?: string;
  min_composite_score?: number;
  [key: string]: unknown;
}

export class RatingEvaluator extends BaseEvaluator {
  private readonly categoryName = "Financial Rating";
  private readonly checkIdPrefix = "RATE-";

  private readonly ratingScale: Record<string, number>;

  private readonly minAmBest: string;
  private readonly minAmBestScore: number;
  private readonly minCompositeScore: number;

  constructor(config?: RatingConfig | null) {
    super(config ?? {});
    const cfg = this.config as RatingConfig;

    this.category = this.categoryName;
    this.check_id_prefix = this.checkIdPrefix;

    // Rating scale from worst to best
    this.ratingScale = {
      F: 0,
      E: 1,
      D: 2,
      "C-": 3,
      C: 4,
      "C+": 5,
      "C++": 6,
      "B-": 7,
      B: 8,
      "B+": 9,
      "B++": 10,
      "A-": 11,
      A: 12,
      "A+": 13,
      "A++": 14,
    };

    this.minAmBest = cfg.min_am_best ?? "B+";
    this.minAmBestScore = this.ratingScale[this.minAmBest] ?? 0;
    this.minCompositeScore = cfg.min_composite_score ?? 5;
  }

  public is_applicable(submission: RatingSubmission): boolean {
    // Only apply if submission has ratings data
    return Boolean(submission.ratings);
  }

  public evaluate(submission: RatingSubmission): ComplianceCheck | null {
    if (!this.is_applicable(submission)) {
      return null;
    }

    const ratings = submission.ratings as RatingsData;
    const ratingsEvaluated: string[] = [];
    const failedRatings: string[] = [];
    const details: Record<string, unknown> = {};

    // AM Best rating
    if (ratings.am_best) {
      const amBest = ratings.am_best;
      const amBestScore = this.ratingScale[amBest] ?? 0;

      ratingsEvaluated.push("am_best");
      details.am_best = amBest;
      details.am_best_score = amBestScore;

      if (amBestScore < this.minAmBestScore) {
        failedRatings.push("am_best_below_minimum");
        details.min_am_best = this.minAmBest;
        details.min_am_best_score = this.minAmBestScore;
      }
    }

    // Composite rating score
    if (typeof ratings.composite_rating_score === "number") {
      const compositeScore = ratings.composite_rating_score;
      ratingsEvaluated.push("composite_score");
      details.composite_score = compositeScore;

      if (compositeScore < this.minCompositeScore) {
        failedRatings.push("composite_score_below_minimum");
        details.min_composite_score = this.minCompositeScore;
      }
    }

    let status: ComplianceCheck["status"];
    let findings: string;

    if (failedRatings.length > 1) {
      status = "non-compliant";
      findings = `Financial ratings below requirements: ${failedRatings.join(
        ", "
      )}`;
    } else if (failedRatings.length === 1) {
      status = "at-risk";
      findings = `Financial ratings below requirements: ${failedRatings[0]}`;
    } else {
      status = "compliant";
      findings = "Financial ratings meet or exceed requirements";
    }

    details.ratings_evaluated = ratingsEvaluated;
    details.failed_ratings = failedRatings;

    return this.createCheck({
      check_id_suffix: generateId(),
      status,
      findings,
      data_points: details,
    });
  }
}
