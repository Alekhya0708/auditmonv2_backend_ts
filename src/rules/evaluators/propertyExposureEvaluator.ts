// src/rules/evaluators/propertyExposureEvaluator.ts
/**
 * Property exposure evaluator for the rule engine (TypeScript port)
 */

import { BaseEvaluator } from "./baseEvaluator";
import { ComplianceCheck } from "../models/ComplianceCheck";
import { generateId } from "../../utils/id";

export interface PrimaryLocation {
  protection_class?: number | string;
  building_age?: number;
  tiv?: number;
  distance_to_coast?: number;
  construction_type?: string;
  special_hazards?: string[];
  [key: string]: unknown;
}

export interface Locations {
  primary_location?: PrimaryLocation;
  [key: string]: unknown;
}

export interface PropertyExposureSubmission {
  locations?: Locations;
  [key: string]: unknown;
}

interface PropertyExposureConfig {
  min_protection_class?: number;
  max_protection_class?: number;
  max_building_age?: number;
  max_tiv?: number;
  min_coastal_distance?: number;
  preferred_construction?: string[];
  high_risk_hazards?: string[];
  [key: string]: unknown;
}

export class PropertyExposureEvaluator extends BaseEvaluator {
  private readonly categoryName = "Property Exposure";
  private readonly checkIdPrefix = "PROP-";

  private readonly minProtectionClass: number;
  private readonly maxProtectionClass: number;
  private readonly maxBuildingAge: number;
  private readonly maxTiv: number;
  private readonly minCoastalDistance: number;
  private readonly preferredConstruction: string[];
  private readonly highRiskHazards: string[];

  constructor(config?: PropertyExposureConfig | null) {
    super(config ?? {});
    const cfg = this.config as PropertyExposureConfig;

    this.category = this.categoryName;
    this.check_id_prefix = this.checkIdPrefix;

    this.minProtectionClass = cfg.min_protection_class ?? 1;
    this.maxProtectionClass = cfg.max_protection_class ?? 7;
    this.maxBuildingAge = cfg.max_building_age ?? 50;
    this.maxTiv = cfg.max_tiv ?? 25_000_000;
    this.minCoastalDistance = cfg.min_coastal_distance ?? 5;
    this.preferredConstruction =
      cfg.preferred_construction ?? [
        "Non-Combustible",
        "Masonry Non-Combustible",
        "Modified Fire Resistive",
        "Fire Resistive",
      ];
    this.highRiskHazards =
      cfg.high_risk_hazards ?? [
        "Flammable Materials",
        "Chemical Storage",
        "No Sprinkler System",
        "Aging Electrical Systems",
        "Extended Response Time",
      ];
  }

  public is_applicable(submission: PropertyExposureSubmission): boolean {
    return Boolean(submission.locations?.primary_location);
  }

  public evaluate(
    submission: PropertyExposureSubmission
  ): ComplianceCheck | null {
    if (!this.is_applicable(submission)) {
      return null;
    }

    const location = submission.locations!.primary_location!;
    const factorsEvaluated: string[] = [];
    const failedFactors: string[] = [];
    const details: Record<string, unknown> = {};

    // Protection class
    if (location.protection_class !== undefined) {
      const protectionClass = Number(location.protection_class);
      factorsEvaluated.push("protection_class");
      details.protection_class = protectionClass;

      if (
        Number.isFinite(protectionClass) &&
        (protectionClass < this.minProtectionClass ||
          protectionClass > this.maxProtectionClass)
      ) {
        failedFactors.push("protection_class_outside_range");
        details.min_protection_class = this.minProtectionClass;
        details.max_protection_class = this.maxProtectionClass;
      }
    }

    // Building age
    if (location.building_age !== undefined) {
      const buildingAge = location.building_age;
      factorsEvaluated.push("building_age");
      details.building_age = buildingAge;

      if (typeof buildingAge === "number" && buildingAge > this.maxBuildingAge) {
        failedFactors.push("building_age_above_maximum");
        details.max_building_age = this.maxBuildingAge;
      }
    }

    // TIV
    if (location.tiv !== undefined) {
      const tiv = location.tiv;
      factorsEvaluated.push("tiv");
      details.tiv = tiv;

      if (typeof tiv === "number" && tiv > this.maxTiv) {
        failedFactors.push("tiv_above_maximum");
        details.max_tiv = this.maxTiv;
      }
    }

    // Coastal distance
    if (location.distance_to_coast !== undefined) {
      const coastalDistance = location.distance_to_coast;
      factorsEvaluated.push("coastal_distance");
      details.coastal_distance = coastalDistance;

      if (
        typeof coastalDistance === "number" &&
        coastalDistance < this.minCoastalDistance
      ) {
        failedFactors.push("too_close_to_coast");
        details.min_coastal_distance = this.minCoastalDistance;
      }
    }

    // Construction type
    if (location.construction_type) {
      const construction = location.construction_type;
      factorsEvaluated.push("construction_type");
      details.construction_type = construction;

      if (!this.preferredConstruction.includes(construction)) {
        failedFactors.push("construction_not_preferred");
        details.preferred_construction = this.preferredConstruction;
      }
    }

    // Special hazards
    if (Array.isArray(location.special_hazards) && location.special_hazards.length) {
      const specialHazards = location.special_hazards;
      factorsEvaluated.push("special_hazards");
      details.special_hazards = specialHazards;

      const detectedHighRisks = specialHazards.filter((h) =>
        this.highRiskHazards.includes(h)
      );

      if (detectedHighRisks.length > 0) {
        failedFactors.push("high_risk_hazards_present");
        details.high_risk_hazards_detected = detectedHighRisks;
        details.high_risk_hazards_list = this.highRiskHazards;
      }
    }

    let status: ComplianceCheck["status"];
    let findings: string;

    if (failedFactors.length > 1) {
      status = "non-compliant";
      findings = `Property exposures outside guidelines: ${failedFactors.join(
        ", "
      )}`;
    } else if (failedFactors.length === 1) {
      status = "at-risk";
      findings = `Property exposures outside guidelines: ${failedFactors[0]}`;
    } else {
      status = "compliant";
      findings = "Property exposures within acceptable parameters";
    }

    details.factors_evaluated = factorsEvaluated;
    details.failed_factors = failedFactors;

    return this.createCheck({
      check_id_suffix: generateId(),
      status,
      findings,
      data_points: details,
    });
  }
}
