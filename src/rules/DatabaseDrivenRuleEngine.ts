// src/rules/DatabaseDrivenRuleEngine.ts
//
// Database-Driven Rule Engine - COMPLETE FIXED VERSION (TypeScript port)
// - Keeps Document Completeness rule evaluation fix
// - Adds concurrency protection to prevent duplicate evaluations
// - Avoids "truthiness" bugs by explicit null/undefined checks
//

import type { Db, Document } from "mongodb";
import crypto from "crypto";
import {
  ComplianceCheck,
} from "./models/ComplianceCheck"; // <--- adjust path to your TS models

// If you already have a shared generateId util, import that instead.
function generateId(): string {
  // matches Python's "random id" intent; swap with your own if needed
  return crypto.randomBytes(8).toString("hex");
}

type AnyDict = Record<string, any>;

export class DatabaseDrivenRuleEngine {
  // Per-instance DB handles (you pass them in; no global MongoClient here)
  private rulesDb: Db;
  private submissionsDb: Db;

  // Shared caches / locks
  private static rulesCache: Map<string, any> = new Map();
  private static cacheExpiry: Map<string, Date> = new Map();
  private static evaluationLocks: Map<string, Promise<ComplianceCheck[]>> =
    new Map();

  private cacheTtl: number; // seconds

  constructor(args: { rulesDb: Db; submissionsDb: Db; cacheTtlSeconds?: number }) {
    this.rulesDb = args.rulesDb;
    this.submissionsDb = args.submissionsDb;
    this.cacheTtl = args.cacheTtlSeconds ?? 300;

    this.ensureUniqueEvaluationIndex()
      .then(() =>
        console.log(
          `DatabaseDrivenRuleEngine initialized - rules DB=${this.rulesDb.databaseName}`
        )
      )
      .catch((err) =>
        console.warn("Failed to ensure unique evaluation index:", err)
      );
  }

  // ---------------------------------------------------------
  // DB index: prevent duplicate evaluations
  // ---------------------------------------------------------

  private async ensureUniqueEvaluationIndex(): Promise<void> {
    try {
      await this.rulesDb
        .collection("audit_evaluations")
        .createIndex(
          { submission_id: 1, program_id: 1 },
          {
            unique: true,
            name: "unique_submission_program_evaluation",
            background: true,
          }
        );
      console.log("Ensured unique evaluation index exists");
    } catch (e: any) {
      if (!String(e?.message || "").toLowerCase().includes("already exists")) {
        console.warn("Could not create unique evaluation index:", e);
      }
    }
  }

  // ---------------------------------------------------------
  // Public API
  // ---------------------------------------------------------

  async evaluateSubmission(
    submissionId: string,
    programId = "GENERAL_LIABILITY_2024"
  ): Promise<ComplianceCheck[]> {
    console.log(
      `=== Complete fixed evaluation for ${submissionId} with ${programId} ===`
    );

    const lockKey = `${submissionId}:${programId}`;

    // Concurrency protection: share a single in-flight Promise per key
    const existingPromise =
      DatabaseDrivenRuleEngine.evaluationLocks.get(lockKey);
    if (existingPromise) {
      console.log(`Found in-flight evaluation for ${submissionId}, awaiting it`);
      return existingPromise;
    }

    const evalPromise = (async () => {
      try {
        // 1) Check existing evaluation in DB
        const existing = await this.findExistingEvaluation(
          submissionId,
          programId
        );
        if (existing) {
          console.log(
            `Evaluation already exists for ${submissionId}, using cached result from DB`
          );
          return this.extractComplianceChecksFromEvaluation(existing);
        }

        // 2) Load submission
        const submission = await this.loadSubmissionCached(submissionId);
        if (!submission) {
          console.log(`No submission found for ${submissionId}`);
          return [];
        }

        // 3) Load program config
        const program = await this.loadProgramCached(programId);
        if (!program) {
          console.log(`No program found for ${programId}`);
          return [];
        }

        const ruleTemplates: string[] = Array.isArray(program.rule_templates)
          ? program.rule_templates
          : [];

        console.log(
          `Found program with ${ruleTemplates.length} rule templates (cached)`
        );

        // 4) Pre-load rule configs and templates
        const ruleConfigs = await this.loadAllRuleConfigs(programId);
        const ruleTemplatesDict = await this.loadAllRuleTemplates();

        // 5) Execute each rule
        const results: ComplianceCheck[] = [];
        for (const templateId of ruleTemplates) {
          if (!templateId) continue;

          const config = ruleConfigs[templateId];
          const template = ruleTemplatesDict[templateId];

          const ruleResult = await this.executeRuleFixed(
            templateId,
            programId,
            submission,
            config,
            template
          );
          if (ruleResult) results.push(ruleResult);
        }

        console.log(
          `Complete fixed evaluation complete: ${results.length} compliance checks`
        );

        // 6) Store evaluation with concurrency protection
        await this.storeEvaluationWithConcurrencyProtection(
          submissionId,
          programId,
          results
        );

        return results;
      } finally {
        DatabaseDrivenRuleEngine.evaluationLocks.delete(lockKey);
      }
    })();

    DatabaseDrivenRuleEngine.evaluationLocks.set(lockKey, evalPromise);
    return evalPromise;
  }

  // ---------------------------------------------------------
  // Load / cache helpers
  // ---------------------------------------------------------

  private async findExistingEvaluation(
    submissionId: string,
    programId: string
  ): Promise<AnyDict | null> {
    try {
      const cursor = this.rulesDb
        .collection("audit_evaluations")
        .find(
          { submission_id: submissionId, program_id: programId },
          { projection: { _id: 0 } }
        )
        .sort({ evaluation_date: -1 })
        .limit(1);

      const doc = await cursor.next();
      return doc || null;
    } catch (e) {
      console.error("Error finding existing evaluation:", e);
      return null;
    }
  }

  private extractComplianceChecksFromEvaluation(
    evaluation: AnyDict
  ): ComplianceCheck[] {
    const checks: ComplianceCheck[] = [];
    const checksPerformed = evaluation?.checks_performed;

    if (Array.isArray(checksPerformed)) {
      for (const checkData of checksPerformed) {
        if (!checkData) continue;
        checks.push({
          checkId:
            checkData.check_id ||
            `cached-${generateId()}`, // fallback ID
          category: checkData.category || "Unknown",
          status: checkData.status || "unknown",
          findings: checkData.findings || "No findings available",
          timestamp: new Date(),
          dataPoints: checkData.data_points || {},
        });
      }
    }

    return checks;
  }

  private async loadSubmissionCached(
    submissionId: string
  ): Promise<AnyDict | null> {
    try {
      const pipeline = [
        {
          $match: {
            $or: [
              { case_id: submissionId },
              { tx_id: submissionId },
              { submissionId },
            ],
          },
        },
        { $limit: 1 },
      ];

      const results = await this.submissionsDb
        .collection("BP_DATA")
        .aggregate(pipeline)
        .toArray();

      if (Array.isArray(results) && results.length > 0) {
        console.log(`Found submission ${submissionId} (fast query)`);
        return results[0];
      }
      console.log(`Submission ${submissionId} not found`);
      return null;
    } catch (e) {
      console.error(`Error loading submission ${submissionId}:`, e);
      return null;
    }
  }

  private isCacheValid(key: string): boolean {
    if (!DatabaseDrivenRuleEngine.cacheExpiry.has(key)) return false;
    const expiresAt = DatabaseDrivenRuleEngine.cacheExpiry.get(key)!;
    return new Date() < expiresAt;
  }

  private setCache(key: string, value: any, ttlSeconds: number) {
    DatabaseDrivenRuleEngine.rulesCache.set(key, value);
    DatabaseDrivenRuleEngine.cacheExpiry.set(
      key,
      new Date(Date.now() + ttlSeconds * 1000)
    );
  }

  private getCache<T = any>(key: string): T | null {
    if (!this.isCacheValid(key)) return null;
    return DatabaseDrivenRuleEngine.rulesCache.get(key) ?? null;
  }

  private async loadProgramCached(programId: string): Promise<AnyDict | null> {
    const cacheKey = `program_${programId}`;
    const cached = this.getCache<AnyDict>(cacheKey);
    if (cached) {
      console.log(`Using cached program ${programId}`);
      return cached;
    }

    try {
      const program = await this.rulesDb
        .collection("programs")
        .findOne(
          { program_id: programId, active: true },
          { projection: { _id: 0 } }
        );

      if (program) {
        this.setCache(cacheKey, program, this.cacheTtl);
        console.log(`Loaded and cached program ${programId}`);
      } else {
        console.log(`Program ${programId} not found`);
      }

      return program as AnyDict | null;
    } catch (e) {
      console.error(`Error loading program ${programId}:`, e);
      return null;
    }
  }

  private async loadAllRuleConfigs(
    programId: string
  ): Promise<Record<string, AnyDict>> {
    const cacheKey = `configs_${programId}`;
    const cached = this.getCache<Record<string, AnyDict>>(cacheKey);
    if (cached) return cached;

    try {
      const configs = await this.rulesDb
        .collection("rule_configs")
        .find({ program_id: programId, enabled: true }, { projection: { _id: 0 } })
        .toArray();

      const map: Record<string, AnyDict> = {};
      for (const cfg of configs ?? []) {
        if (cfg && cfg.template_id) {
          map[cfg.template_id] = cfg;
        }
      }

      this.setCache(cacheKey, map, this.cacheTtl);
      console.log(`Loaded ${Object.keys(map).length} rule configs for ${programId}`);
      return map;
    } catch (e) {
      console.error("Error loading rule configs:", e);
      return {};
    }
  }

  private async loadAllRuleTemplates(): Promise<Record<string, AnyDict>> {
    const cacheKey = "all_templates";
    const cached = this.getCache<Record<string, AnyDict>>(cacheKey);
    if (cached) return cached;

    try {
      const templates = await this.rulesDb
        .collection("rule_templates")
        .find({ active: true }, { projection: { _id: 0 } })
        .toArray();

      const map: Record<string, AnyDict> = {};
      for (const tmpl of templates ?? []) {
        if (tmpl && tmpl.template_id) {
          map[tmpl.template_id] = tmpl;
        }
      }

      this.setCache(cacheKey, map, this.cacheTtl);
      console.log(`Loaded ${Object.keys(map).length} rule templates`);
      return map;
    } catch (e) {
      console.error("Error loading rule templates:", e);
      return {};
    }
  }

  // ---------------------------------------------------------
  // Rule execution
  // ---------------------------------------------------------

  private async executeRuleFixed(
    templateId: string,
    programId: string,
    submission: AnyDict,
    config?: AnyDict,
    template?: AnyDict
  ): Promise<ComplianceCheck | null> {
    if (!template) {
      console.log(`Template ${templateId} not found`);
      return null;
    }
    if (!config) {
      console.log(`Config for ${templateId}, ${programId} not found`);
      return null;
    }

    // Determine what data we need to extract
    let evaluationType: string = template.evaluation_type || "naics_validation";

    let extractedData = await this.extractSubmissionDataCached(
      submission,
      evaluationType
    );
    if (!extractedData) extractedData = {};

    // FIX: document completeness missing_required_types
    if (templateId === "DOCUMENT_COMPLETENESS") {
      const parameters = config.parameters || {};
      const requiredTypes: string[] =
        parameters.required_document_types || [];
      const foundTypes: string[] =
        extractedData.document_types_found || [];

      const missingTypes = requiredTypes.filter(
        (t) => !foundTypes.includes(t)
      );

      extractedData.missing_required_types = missingTypes;
      extractedData.missing_types =
        missingTypes.length > 0 ? missingTypes.join(", ") : "None";
      extractedData.error_count =
        extractedData.processing_errors ?? 0;

      console.log(
        `DOCUMENT_COMPLETENESS FIXED: required=${JSON.stringify(
          requiredTypes
        )}, found=${JSON.stringify(foundTypes)}, missing=${JSON.stringify(
          missingTypes
        )}`
      );
    }

    const evaluationLogic = config.evaluation_logic || {};
    let conditions: AnyDict[] = evaluationLogic.conditions || [];
    let parameters: AnyDict = config.parameters || {};

    if (!Array.isArray(conditions)) conditions = [];
    if (!parameters) parameters = {};

    const [status, findings] = this.evaluateConditions(
      conditions,
      extractedData,
      parameters
    );

    console.log(`Rule ${templateId} FIXED evaluation: status=${status}`);

    const submissionId = this.getSubmissionId(submission);

    const check: ComplianceCheck = {
      checkId: `INS-${templateId}-${generateId()}`,
      category: template.category || "Unknown",
      status,
      findings,
      timestamp: new Date(),
      dataPoints: {
        submission_id: submissionId,
        template_id: templateId,
        evaluation_stage: template.stage || "Unknown",
        ...extractedData,
      },
    };

    return check;
  }

  private async extractSubmissionDataCached(
    submission: AnyDict,
    evaluationType: string
  ): Promise<AnyDict> {
    if (!submission) return {};

    const submissionId = this.getSubmissionId(submission);
    const cacheKey = `data_${submissionId}_${evaluationType}`;
    const cached = this.getCache<AnyDict>(cacheKey);
    if (cached) return cached;

    const extractors: Record<string, (sub: AnyDict) => AnyDict> = {
      document_analysis: (sub) => this.extractDocumentData(sub),
      naics_validation: (sub) => this.extractCompanyData(sub),
      financial_analysis: (sub) => this.extractCompanyData(sub),
      portfolio_alignment: (sub) => this.extractCompanyData(sub),
      loss_analysis: (sub) => this.extractDocumentData(sub),
      engineering_assessment: (sub) => this.extractCompanyData(sub),
      geographic_risk: (sub) => this.extractCompanyData(sub),
    };

    const extractor =
      extractors[evaluationType] || ((sub: AnyDict) => this.extractCompanyData(sub));
    const data = extractor(submission);

    this.setCache(cacheKey, data, 60);
    return data;
  }

  // ---------------------------------------------------------
  // Data extraction helpers
  // ---------------------------------------------------------

  private extractDocumentData(submission: AnyDict): AnyDict {
    if (!submission) {
      return {
        broker_document_count: 0,
        total_pages: 0,
        document_types_found: [],
        has_loss_runs: false,
        processing_errors: 0,
        failed_documents: 0,
      };
    }

    const submitDetails: AnyDict = submission.submit_status_details || {};
    const documents: AnyDict[] = submitDetails.documents || [];
    const seedDocument: string = submitDetails.seed_document || "";

    const brokerDocs: string[] = [];
    const documentTypes = new Set<string>();
    let hasLossRuns = false;

    for (const doc of documents || []) {
      if (!doc) continue;

      const docName: string = doc.document_name || "";
      const parentName: string = doc.parent_document_name || "";

      if (!docName || docName === seedDocument || parentName !== seedDocument) {
        continue;
      }

      brokerDocs.push(docName);

      const classifiedDocs: AnyDict[] = doc.classified_documents || [];
      for (const classified of classifiedDocs || []) {
        if (!classified) continue;

        const docType = (classified.document_type || "").toUpperCase();
        const docNameLower = (classified.document_name || "").toLowerCase();

        if (docType === "LOSS_RUN" || docNameLower.includes("loss")) {
          hasLossRuns = true;
          documentTypes.add("loss_history");
        }
        if (
          docType === "APPLICATION" ||
          docType === "APP_FORM" ||
          docNameLower.includes("application")
        ) {
          documentTypes.add("application");
        }
      }
    }

    return {
      broker_document_count: brokerDocs.length,
      total_pages: submitDetails.total_number_of_pages || 0,
      document_types_found: Array.from(documentTypes),
      has_loss_runs: hasLossRuns,
      processing_errors: 0, // can extend if you wire actual errors in
      failed_documents: 0,
    };
  }

  private extractCompanyData(submission: AnyDict): AnyDict {
    if (!submission) {
      return {
        naics_code: null,
        industry_description: null,
        annual_revenue: null,
        years_in_business: null,
        state: null,
      };
    }

    const bpResponse: AnyDict = submission.bp_parsed_response
  || submission.submission_data
  || {};


    const common: AnyDict = bpResponse.Common || {};
    const firmographics: AnyDict = common.Firmographics || {};

    const result: AnyDict = {
      naics_code: null,
      industry_description: null,
      annual_revenue: null,
      years_in_business: null,
      state: null,
    };

    // NAICS
    const naicsList: AnyDict[] = firmographics.primary_naics_2017 || [];
    if (Array.isArray(naicsList) && naicsList.length > 0) {
      const entry = naicsList[0];
      if (entry && typeof entry === "object") {
        result.naics_code = entry.naics_code || entry.code || null;
        result.industry_description =
          entry.naics_desc || entry.desc || null;
      }
    }

    if (!result.naics_code && firmographics.naics_code) {
      const naicsDirect = firmographics.naics_code;
      if (naicsDirect && typeof naicsDirect === "object" && "value" in naicsDirect) {
        result.naics_code = naicsDirect.value;
      }
    }

    // Revenue
    const revenueData = firmographics.annual_revenue;
    if (revenueData && typeof revenueData === "object" && "value" in revenueData) {
      try {
        const str = String(revenueData.value).replace(/[, $]/g, "");
        result.annual_revenue = Number(str);
      } catch {
        // swallow
      }
    }

    // Years in business
    const yearsData = firmographics.years_in_business;
    if (yearsData && typeof yearsData === "object" && "value" in yearsData) {
      const n = Number(yearsData.value);
      if (!Number.isNaN(n)) result.years_in_business = n;
    }

    // State
    const stateData = firmographics.state;
    if (stateData && typeof stateData === "object" && "value" in stateData) {
      result.state = stateData.value;
    }

    return result;
  }

  // ---------------------------------------------------------
  // Condition engine
  // ---------------------------------------------------------

  private evaluateConditions(
    conditions: AnyDict[],
    data: AnyDict,
    parameters: AnyDict
  ): [string, string] {
    conditions = Array.isArray(conditions) ? conditions : [];
    data = data || {};
    parameters = parameters || {};

    console.log(
      `EVAL_CONDITIONS: Evaluating ${conditions.length} conditions with data keys:`,
      Object.keys(data)
    );

    // Non-default conditions first
    for (const condition of conditions) {
      if (!condition || condition.default) continue;

      const conditionId = condition.condition_id || "unknown";
      const fieldPath: string | undefined = condition.field_path;
      const fieldValue =
        fieldPath && fieldPath in data ? data[fieldPath] : undefined;

      console.log(
        `EVAL_CONDITIONS: Testing ${conditionId}, field=${fieldPath}, value=${fieldValue}`
      );

      let comparisonValue: any;
      if (condition.value_source) {
        comparisonValue = this.resolveValueSource(condition.value_source, parameters);
      } else {
        comparisonValue = condition.value;
      }

      const operator: string | undefined = condition.operator;
      if (!operator) continue;

      const conditionMet = this.evaluateOperator(
        fieldValue,
        operator,
        comparisonValue
      );

      console.log(
        `EVAL_CONDITIONS: ${conditionId} result=${conditionMet} (operator=${operator}, compare=${JSON.stringify(
          comparisonValue
        )})`
      );

      if (conditionMet) {
        let findings: string =
          condition.finding_template || condition.findings || "Condition met";

        for (const [k, v] of Object.entries(data)) {
          if (v !== undefined && v !== null)
            findings = findings.replace(`{${k}}`, String(v));
        }

        const status: string = condition.result_status || "compliant";
        console.log(`EVAL_CONDITIONS: TRIGGERED ${conditionId} -> ${status}`);
        return [status, findings];
      }
    }

    // Default condition
    for (const condition of conditions) {
      if (!condition || !condition.default) continue;
      let findings: string =
        condition.finding_template || condition.findings || "Default condition";

      for (const [k, v] of Object.entries(data)) {
        if (v !== undefined && v !== null)
          findings = findings.replace(`{${k}}`, String(v));
      }

      const status: string = condition.result_status || "compliant";
      console.log(`EVAL_CONDITIONS: Using DEFAULT condition -> ${status}`);
      return [status, findings];
    }

    console.log("EVAL_CONDITIONS: No conditions matched, returning at-risk");
    return ["at-risk", "Unable to evaluate - no matching conditions"];
  }

  private evaluateOperator(
    fieldValue: any,
    operator: string,
    comparisonValue: any
  ): boolean {
    try {
      switch (operator) {
        case "equals":
          return fieldValue === comparisonValue;
        case "not_equals":
          return fieldValue !== comparisonValue;
        case "greater_than":
          return fieldValue != null &&
            comparisonValue != null &&
            fieldValue > comparisonValue;
        case "less_than":
          return fieldValue != null &&
            comparisonValue != null &&
            fieldValue < comparisonValue;
        case "greater_than_or_equal":
          return fieldValue != null &&
            comparisonValue != null &&
            fieldValue >= comparisonValue;
        case "less_than_or_equal":
          return fieldValue != null &&
            comparisonValue != null &&
            fieldValue <= comparisonValue;
        case "is_null":
          return fieldValue == null;
        case "is_not_null":
          return fieldValue != null;
        case "in_list":
          return (
            fieldValue != null &&
            Array.isArray(comparisonValue) &&
            comparisonValue.includes(fieldValue)
          );
        case "not_in_list":
          return (
            !Array.isArray(comparisonValue) ||
            !comparisonValue.includes(fieldValue)
          );
        case "contains":
          return (
            typeof fieldValue === "string" &&
            typeof comparisonValue === "string" &&
            fieldValue.includes(comparisonValue)
          );
        case "not_empty":
          return fieldValue != null && Boolean(fieldValue);
        case "not_contains_any":
          if (fieldValue == null || comparisonValue == null) return true;
          if (typeof fieldValue !== "string" || !Array.isArray(comparisonValue))
            return true;
          return !comparisonValue.some((item) =>
            fieldValue.toLowerCase().includes(String(item).toLowerCase())
          );
        case "in_nested_list":
          if (fieldValue == null || typeof comparisonValue !== "object")
            return false;
          for (const v of Object.values(comparisonValue)) {
            if (Array.isArray(v) && v.includes(fieldValue)) return true;
          }
          return false;
        default:
          return false;
      }
    } catch {
      return false;
    }
  }

  private resolveValueSource(source: string, parameters: AnyDict): any {
    if (!source || !parameters) return null;

    let value: any = parameters;
    const cleaned = source.replace(/^parameters\./, "");
    const parts = cleaned.split(".");

    try {
      for (let part of parts) {
        if (value == null) return null;

        if (part.includes("[*]")) {
          part = part.replace("[*]", "");
          const arr = value[part];
          if (!Array.isArray(arr)) return null;
          // Return list of codes for each item
          return arr
            .filter((item) => item && typeof item === "object" && "code" in item)
            .map((item) => item.code);
        }

        if (!(part in value)) return null;
        value = value[part];
      }
      return value;
    } catch {
      return null;
    }
  }

  private getSubmissionId(submission: AnyDict): string {
    if (!submission) return "unknown";
    return (
      submission.case_id ||
      submission.tx_id ||
      submission.submissionId ||
      String(submission._id ?? "unknown")
    );
  }

  // ---------------------------------------------------------
  // Store evaluation (with duplicate protection)
  // ---------------------------------------------------------

  private async storeEvaluationWithConcurrencyProtection(
    submissionId: string,
    programId: string,
    results: ComplianceCheck[]
  ): Promise<void> {
    try {
      const evaluationDoc: AnyDict = {
        submission_id: submissionId,
        program_id: programId,
        evaluation_date: new Date(),
        rule_versions_used: {},
        checks_performed: [],
        engine_type:
          "database_driven_rule_engine_complete_fixed_with_concurrency_protection",
        stored_in: "insurance_monitoring",
      };

      for (const check of results || []) {
        if (!check) continue;
        evaluationDoc.checks_performed.push({
          check_id: check.checkId,
          template_id: check.dataPoints?.template_id,
          category: check.category,
          status: check.status,
          findings: check.findings,
          data_points: check.dataPoints,
        });
      }

      const coll = this.rulesDb.collection("audit_evaluations");

      try {
        const res = await coll.updateOne(
          { submission_id: submissionId, program_id: programId },
          { $set: evaluationDoc },
          { upsert: true }
        );

        if (res.upsertedId) {
          console.log(
            `Created new evaluation for ${submissionId} (concurrency-protected)`
          );
        } else {
          console.log(
            `Updated existing evaluation for ${submissionId} (concurrency-protected)`
          );
        }
      } catch (e: any) {
        // In case unique index still races
        if (
          typeof e?.message === "string" &&
          e.message.toLowerCase().includes("duplicate key")
        ) {
          console.log(
            `Evaluation already exists for ${submissionId} (created by concurrent request)`
          );
        } else {
          throw e;
        }
      }
    } catch (e) {
      console.error(
        "Error storing evaluation with concurrency protection (non-fatal):",
        e
      );
    }
  }

  // ---------------------------------------------------------
  // Cleanup (if you ever want to clear in-memory caches)
  // ---------------------------------------------------------

  static cleanup(): void {
    DatabaseDrivenRuleEngine.rulesCache.clear();
    DatabaseDrivenRuleEngine.cacheExpiry.clear();
    DatabaseDrivenRuleEngine.evaluationLocks.clear();
    console.log("DatabaseDrivenRuleEngine caches cleared");
  }
}
