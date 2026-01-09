// src/rules/evaluators/comprehensiveInsuranceEvaluator.ts

import { ComplianceCheck } from "../models/ComplianceCheck";
import { generateId } from "../../utils/id";

export interface EvaluatorConfig {
  restrictedNaicsCodes?: string[];
  financialThresholds?: {
    minAnnualRevenue: number;
    maxAnnualRevenue: number;
    minYearsInBusiness: number;
    maxYearsInBusiness: number;
  };
  requiredDocumentTypes?: Record<string, string[]>;
  preferredIndustries?: string[];
  highRiskStates?: string[];
  riskEngineeringTriggers?: {
    minRevenueThreshold: number;
    highRiskNaics: string[];
    propertyValueThreshold: number;
  };
}

interface CompanyData {
  name: string | null;
  naicsCode: string | null;
  naicsDescription: string | null;
  annualRevenue: number | null;
  yearsInBusiness: number | null;
  employeeCount: number | null;
  address: {
    address_1?: string;
    city?: string;
    state?: string;
    postal_code?: string;
  };
  dataQualityIssues: string[];
}

interface DocumentInfo {
  totalDocuments: number;
  totalPages: number;
  seedDocument: string;
  brokerDocuments: { name: string; id?: string; parent?: string }[];
  documentTypesFound: Set<string>;
  classifiedDocuments: { name: string; type: string; status: string }[];
  processingErrors: string[];
  documentStatuses: Record<string, string>;
  hasLossRuns: boolean;
  hasApplications: boolean;
  hasFinancials: boolean;
  hasScheduleItems: boolean;
  hasSov: boolean;
  failedDocuments: { name: string; type: string; errors: string[] }[];
  brokerDocumentCount: number;
}

export class ComprehensiveInsuranceEvaluator {
  private category = "Insurance Compliance";
  private checkIdPrefix = "INS-";

  private restrictedNaicsCodes: string[] = [];
  private financialThresholds: EvaluatorConfig["financialThresholds"] =
    undefined;
  private requiredDocumentTypes: EvaluatorConfig["requiredDocumentTypes"] =
    undefined;
  private preferredIndustries: string[] = [];
  private highRiskStates: string[] = [];
  private riskEngineeringTriggers: EvaluatorConfig["riskEngineeringTriggers"] =
    undefined;

  constructor(config: EvaluatorConfig = {}) {
    this.loadDefaultConfig(config);
  }

  private loadDefaultConfig(config: EvaluatorConfig) {
    this.restrictedNaicsCodes = config.restrictedNaicsCodes ?? [
      "6531",
      "7371",
      "3579",
      "2834",
      "3332",
      "531312",
      "3339",
    ];

    this.financialThresholds = config.financialThresholds ?? {
      minAnnualRevenue: 100_000,
      maxAnnualRevenue: 50_000_000,
      minYearsInBusiness: 2,
      maxYearsInBusiness: 100,
    };

    this.requiredDocumentTypes = config.requiredDocumentTypes ?? {
      application: ["application", "app", "form", "submission"],
      financial: ["financial", "statement", "balance", "income"],
      loss_history: ["loss_run", "loss", "claims", "history"],
      certificates: ["certificate", "policy", "coverage"],
      supplemental: ["supplemental", "additional", "questionnaire"],
    };

    this.preferredIndustries = config.preferredIndustries ?? [
      "manufacturing",
      "retail",
      "professional services",
      "healthcare",
      "technology",
      "construction",
    ];

    this.highRiskStates = config.highRiskStates ?? [
      "FL",
      "CA",
      "TX",
      "LA",
      "SC",
      "NC",
      "OK",
      "KS",
      "NE",
      "AL",
      "MS",
    ];

    this.riskEngineeringTriggers = config.riskEngineeringTriggers ?? {
      minRevenueThreshold: 1_000_000,
      highRiskNaics: ["3332", "2834"],
      propertyValueThreshold: 5_000_000,
    };
  }

  // -------------------- PUBLIC --------------------

  public evaluate(submission: Record<string, any>): ComplianceCheck[] {
    const checks: ComplianceCheck[] = [];

    const submissionId = this.getSubmissionId(submission);
    const companyData = this.extractCompanyData(submission);

    const docCheck = this.evaluateDocumentCompleteness(submissionId, submission);
    if (docCheck) checks.push(docCheck);

    const naicsCheck = this.evaluateIndustryClassification(
      submissionId,
      companyData
    );
    if (naicsCheck) checks.push(naicsCheck);

    const financialCheck = this.evaluateFinancialStrength(
      submissionId,
      companyData
    );
    if (financialCheck) checks.push(financialCheck);

    const riskSelectionCheck = this.evaluateRiskSelection(
      submissionId,
      companyData
    );
    if (riskSelectionCheck) checks.push(riskSelectionCheck);

    const lossCheck = this.evaluateLossHistory(submissionId, submission);
    if (lossCheck) checks.push(lossCheck);

    const engineeringCheck = this.evaluateRiskEngineeringNeeds(
      submissionId,
      companyData
    );
    if (engineeringCheck) checks.push(engineeringCheck);

    const catCheck = this.evaluateCatExposure(submissionId, companyData);
    if (catCheck) checks.push(catCheck);

    return checks;
  }

  // -------------------- ID + DATA EXTRACTION --------------------

  private getSubmissionId(submission: Record<string, any>): string {
    const submitDetails = submission.submit_status_details ?? {};
    if (submitDetails.tx_id) return submitDetails.tx_id;

    return (
      submission.tx_id ||
      submission.case_id ||
      submission.submissionId ||
      String(submission._id ?? "unknown")
    );
  }

  private extractCompanyData(submission: Record<string, any>): CompanyData {
    const companyData: CompanyData = {
      name: null,
      naicsCode: null,
      naicsDescription: null,
      annualRevenue: null,
      yearsInBusiness: null,
      employeeCount: null,
      address: {},
      dataQualityIssues: [],
    };

    const bpResponse = submission.bp_parsed_response ?? {};
    const submissionData = submission.submission_data ?? {};
    const common = (bpResponse.Common ?? submissionData.Common) ?? {};
    const firmographics = common.Firmographics ?? {};

    if (!firmographics || Object.keys(firmographics).length === 0) {
      companyData.dataQualityIssues.push("No firmographics data available");
      return companyData;
    }

    const companyNameData = firmographics.company_name;
    if (companyNameData && typeof companyNameData === "object" && "value" in companyNameData) {
      companyData.name = companyNameData.value;
    }

    const naicsList = firmographics.primary_naics_2017 ?? [];
    if (Array.isArray(naicsList) && naicsList.length > 0) {
      const entry = naicsList[0] ?? {};
      companyData.naicsCode = entry.naics_code ?? entry.code ?? null;
      companyData.naicsDescription = entry.naics_desc ?? entry.desc ?? null;
    }

    const revenueData = firmographics.annual_revenue;
    if (revenueData && typeof revenueData === "object" && "value" in revenueData) {
      try {
        const cleaned = String(revenueData.value).replace(/[$,]/g, "");
        companyData.annualRevenue = Number(cleaned);
      } catch {
        companyData.dataQualityIssues.push(
          `Invalid revenue format: ${String(revenueData.value)}`
        );
      }
    }

    const yearsData = firmographics.years_in_business;
    if (yearsData && typeof yearsData === "object" && "value" in yearsData) {
      try {
        companyData.yearsInBusiness = Number(yearsData.value);
      } catch {
        companyData.dataQualityIssues.push(
          `Invalid years in business: ${String(yearsData.value)}`
        );
      }
    }

    const employeeData = firmographics.total_full_time_employees;
    if (employeeData && typeof employeeData === "object" && "value" in employeeData) {
      try {
        companyData.employeeCount = Number(employeeData.value);
      } catch {
        companyData.dataQualityIssues.push(
          `Invalid employee count: ${String(employeeData.value)}`
        );
      }
    }

    const addressFields = ["address_1", "city", "state", "postal_code"] as const;
    for (const field of addressFields) {
      const fieldData = (firmographics as any)[field];
      if (fieldData && typeof fieldData === "object" && "value" in fieldData) {
        companyData.address[field] = fieldData.value;
      }
    }

    return companyData;
  }

  private extractDocumentInfo(submission: Record<string, any>): DocumentInfo {
    const submitDetails = submission.submit_status_details ?? {};
    const documents: any[] = submitDetails.documents ?? [];
    const seedDocument: string = submitDetails.seed_document ?? "";

    const info: DocumentInfo = {
      totalDocuments: submitDetails.total_number_of_documents ?? 0,
      totalPages: submitDetails.total_number_of_pages ?? 0,
      seedDocument,
      brokerDocuments: [],
      documentTypesFound: new Set<string>(),
      classifiedDocuments: [],
      processingErrors: [],
      documentStatuses: {},
      hasLossRuns: false,
      hasApplications: false,
      hasFinancials: false,
      hasScheduleItems: false,
      hasSov: false,
      failedDocuments: [],
      brokerDocumentCount: 0,
    };

    for (const doc of documents) {
      const docName = doc.document_name ?? "";
      const parentDoc = doc.parent_document_name ?? "";

      if (docName === seedDocument) continue;
      if (parentDoc !== seedDocument) continue;

      info.brokerDocuments.push({
        name: docName,
        id: doc.document_id,
        parent: parentDoc,
      });

      if (Array.isArray(doc.errors)) {
        info.processingErrors.push(...doc.errors);
      }

      const classifiedDocs: any[] = doc.classified_documents ?? [];
      for (const classified of classifiedDocs) {
        const classifiedName = String(classified.document_name ?? "").toLowerCase();
        const docType = String(classified.document_type ?? "").toUpperCase();
        const status = classified.status ?? "unknown";

        info.documentStatuses[classifiedName] = status;
        info.classifiedDocuments.push({ name: classifiedName, type: docType, status });

        const classifiedErrors: string[] = classified.errors ?? [];
        if (classifiedErrors.length) {
          info.processingErrors.push(...classifiedErrors);
        }

        if (status.toLowerCase() === "failed") {
          info.failedDocuments.push({
            name: classifiedName,
            type: docType,
            errors: classifiedErrors,
          });
        }

        // Loss runs
        if (
          docType === "LOSS_RUN" ||
          ["loss_run", "loss", "claims"].some((k) => classifiedName.includes(k))
        ) {
          info.hasLossRuns = true;
          info.documentTypesFound.add("loss_history");
        }

        // Applications
        if (
          ["APPLICATION", "APP_FORM"].includes(docType) ||
          ["application", "app", "form"].some((k) => classifiedName.includes(k))
        ) {
          info.hasApplications = true;
          info.documentTypesFound.add("application");
        }

        // Financials
        if (
          docType === "FINANCIAL_STATEMENT" ||
          ["financial", "statement", "balance", "income"].some((k) =>
            classifiedName.includes(k)
          )
        ) {
          info.hasFinancials = true;
          info.documentTypesFound.add("financial");
        }

        // Schedule items
        if (docType === "SCHEDULE_ITEMS" || classifiedName.includes("schedule")) {
          info.hasScheduleItems = true;
          info.documentTypesFound.add("schedule_items");
        }

        // SOV
        if (
          docType === "SOV" ||
          classifiedName.includes("sov") ||
          classifiedName.includes("statement of values")
        ) {
          info.hasSov = true;
          info.documentTypesFound.add("sov");
        }

        // Certificates
        if (
          ["POLICY_FORMS", "CERTIFICATE"].includes(docType) ||
          ["certificate", "policy", "coverage"].some((k) =>
            classifiedName.includes(k)
          )
        ) {
          info.documentTypesFound.add("certificates");
        }

        // Supplemental
        if (
          ["supplemental", "additional", "questionnaire"].some((k) =>
            classifiedName.includes(k)
          )
        ) {
          info.documentTypesFound.add("supplemental");
        }
      }
    }

    info.brokerDocumentCount = info.brokerDocuments.length;
    return info;
  }

  // -------------------- CHECK BUILDERS --------------------

  private evaluateDocumentCompleteness(
    submissionId: string,
    submission: Record<string, any>
  ): ComplianceCheck | null {
    const docInfo = this.extractDocumentInfo(submission);

    const brokerDocCount = docInfo.brokerDocumentCount;
    const totalPages = docInfo.totalPages;
    const typesFound = docInfo.documentTypesFound;
    const processingErrors = docInfo.processingErrors;
    const failedDocs = docInfo.failedDocuments;

    if (brokerDocCount === 0) {
      return {
        checkId: `${this.checkIdPrefix}DOC-${generateId()}`,
        category: "Document Completeness",
        status: "non-compliant",
        findings: "No broker documents provided with submission",
        timestamp: new Date(),
        dataPoints: {
          submission_id: submissionId,
          broker_document_count: 0,
          total_pages: totalPages,
          evaluation_stage: "Stage 1 - Submission Assessment",
        },
      };
    }

    const issues: string[] = [];
    const warnings: string[] = [];

    if (processingErrors.length) {
      warnings.push(`${processingErrors.length} document processing errors`);
    }

    if (failedDocs.length) {
      warnings.push(`${failedDocs.length} documents failed classification`);
    }

    const requiredTypes = ["application", "loss_history"];
    const missingTypes = requiredTypes.filter((t) => !typesFound.has(t));
    if (missingTypes.length) {
      issues.push(`Missing required document types: ${missingTypes.join(", ")}`);
    }

    let status: string;
    let findings: string;

    if (issues.length) {
      status = "at-risk";
      findings = `Broker documents provided (${brokerDocCount} files, ${totalPages} pages) but ${issues.join(
        "; "
      )}`;
    } else if (warnings.length) {
      status = "at-risk";
      findings = `Broker documents provided (${brokerDocCount} files, ${totalPages} pages) with warnings: ${warnings.join(
        "; "
      )}`;
    } else {
      status = "compliant";
      findings = `Complete broker documentation provided (${brokerDocCount} files, ${totalPages} pages)`;
    }

    return {
      checkId: `${this.checkIdPrefix}DOC-${generateId()}`,
      category: "Document Completeness",
      status,
      findings,
      timestamp: new Date(),
      dataPoints: {
        submission_id: submissionId,
        broker_document_count: brokerDocCount,
        total_pages: totalPages,
        types_found: Array.from(typesFound),
        processing_errors: processingErrors.length,
        failed_documents: failedDocs.length,
        broker_documents: docInfo.brokerDocuments.map((d) => d.name),
        evaluation_stage: "Stage 1 - Submission Assessment",
      },
    };
  }

  private evaluateIndustryClassification(
    submissionId: string,
    company: CompanyData
  ): ComplianceCheck | null {
    const category = "Industry Classification";

    if (!company.naicsCode) {
      return {
        checkId: `${this.checkIdPrefix}IND-${generateId()}`,
        category,
        status: "attention",
        findings: "NAICS code is missing or could not be determined.",
        timestamp: new Date(),
        dataPoints: {
          submission_id: submissionId,
          naics_code: null,
          naics_description: company.naicsDescription,
        },
      };
    }

    const code = company.naicsCode;
    let status: ComplianceCheck["status"] = "compliant";
    let findings = `NAICS ${code} (${company.naicsDescription ?? "No description"}) appears acceptable.`;

    if (this.restrictedNaicsCodes.includes(code)) {
      status = "non-compliant";
      findings = `NAICS ${code} is listed as restricted based on current appetite.`;
    } else if (
      this.preferredIndustries.length &&
      !this.preferredIndustries.includes(code)
    ) {
      status = "attention";
      findings = `NAICS ${code} is not in the preferred industry list; underwriting review recommended.`;
    }

    return {
      checkId: `${this.checkIdPrefix}IND-${generateId()}`,
      category,
      status,
      findings,
      timestamp: new Date(),
      dataPoints: {
        submission_id: submissionId,
        naics_code: code,
        naics_description: company.naicsDescription,
        restricted_naics_codes: this.restrictedNaicsCodes,
        preferred_industries: this.preferredIndustries,
      },
    };
  }

  private evaluateFinancialStrength(
    submissionId: string,
    company: CompanyData
  ): ComplianceCheck | null {
    const category = "Financial Strength";

    if (!this.financialThresholds) return null;

    const { minAnnualRevenue, maxAnnualRevenue, minYearsInBusiness, maxYearsInBusiness } =
      this.financialThresholds;

    const rev = company.annualRevenue;
    const years = company.yearsInBusiness;

    if (rev == null && years == null) {
      return {
        checkId: `${this.checkIdPrefix}FIN-${generateId()}`,
        category,
        status: "attention",
        findings: "Financial data is missing (revenue and years in business).",
        timestamp: new Date(),
        dataPoints: {
          submission_id: submissionId,
          annual_revenue: rev,
          years_in_business: years,
        },
      };
    }

    const issues: string[] = [];
    let status: ComplianceCheck["status"] = "compliant";

    if (rev != null) {
      if (rev < minAnnualRevenue) {
        status = "at-risk";
        issues.push(
          `Annual revenue ${rev} is below minimum appetite threshold ${minAnnualRevenue}.`
        );
      } else if (rev > maxAnnualRevenue) {
        status = "at-risk";
        issues.push(
          `Annual revenue ${rev} exceeds target segment maximum ${maxAnnualRevenue}.`
        );
      }
    }

    if (years != null) {
      if (years < minYearsInBusiness) {
        status = "at-risk";
        issues.push(
          `Years in business ${years} is below preferred minimum ${minYearsInBusiness}.`
        );
      } else if (years > maxYearsInBusiness) {
        // Not really a risk, ignore or just note.
      }
    }

    const findings =
      issues.length > 0
        ? issues.join(" ")
        : "Financial profile appears within preferred appetite thresholds.";

    return {
      checkId: `${this.checkIdPrefix}FIN-${generateId()}`,
      category,
      status,
      findings,
      timestamp: new Date(),
      dataPoints: {
        submission_id: submissionId,
        annual_revenue: rev,
        years_in_business: years,
        thresholds: this.financialThresholds,
      },
    };
  }

  private evaluateRiskSelection(
    submissionId: string,
    company: CompanyData
  ): ComplianceCheck | null {
    const category = "Risk Selection";

    const rev = company.annualRevenue;
    const employees = company.employeeCount;
    const naics = company.naicsCode;

    const points: string[] = [];

    if (rev != null && rev > 20_000_000) {
      points.push(
        `High revenue account (${rev}) – ensure capacity and aggregation are within portfolio limits.`
      );
    }

    if (employees != null && employees > 500) {
      points.push(
        `Large employee count (${employees}) – check workers compensation and liability exposures.`
      );
    }

    if (naics && this.restrictedNaicsCodes.includes(naics)) {
      points.push(`Restricted NAICS ${naics} – may be outside risk appetite.`);
    }

    let status: ComplianceCheck["status"] = "compliant";
    if (points.length > 0) {
      status = "at-risk";
    }

    const findings =
      points.length > 0
        ? points.join(" ")
        : "Risk selection appears within expected appetite parameters.";

    return {
      checkId: `${this.checkIdPrefix}RISK-${generateId()}`,
      category,
      status,
      findings,
      timestamp: new Date(),
      dataPoints: {
        submission_id: submissionId,
        annual_revenue: rev,
        employee_count: employees,
        naics_code: naics,
      },
    };
  }

  private evaluateLossHistory(
    submissionId: string,
    submission: Record<string, any>
  ): ComplianceCheck | null {
    const category = "Loss History";

    const lossHistory = submission.loss_history ?? submission.lossHistory;
    if (!lossHistory) {
      return {
        checkId: `${this.checkIdPrefix}LOSS-${generateId()}`,
        category,
        status: "attention",
        findings: "Loss history information is not available in submission data.",
        timestamp: new Date(),
        dataPoints: {
          submission_id: submissionId,
        },
      };
    }

    const totalIncurred = lossHistory.total_incurred ?? lossHistory.totalIncurred;
    const totalPremium = lossHistory.total_premium ?? lossHistory.totalPremium;
    const largeLosses = lossHistory.large_losses ?? lossHistory.largeLosses ?? 0;
    const openClaims = lossHistory.open_claims ?? lossHistory.openClaims ?? 0;

    let lossRatio: number | null = null;
    if (typeof totalIncurred === "number" && typeof totalPremium === "number" && totalPremium > 0) {
      lossRatio = totalIncurred / totalPremium;
    }

    const issues: string[] = [];
    let status: ComplianceCheck["status"] = "compliant";

    const maxLossRatio =
      (submission.lossHistoryConfig?.max_loss_ratio as number) ?? 0.6;

    if (lossRatio != null && lossRatio > maxLossRatio) {
      status = "at-risk";
      issues.push(
        `Loss ratio ${lossRatio.toFixed(
          2
        )} exceeds preferred threshold ${maxLossRatio}.`
      );
    }

    if (largeLosses > 2) {
      status = "at-risk";
      issues.push(`Multiple large losses reported (${largeLosses}).`);
    }

    if (openClaims > 3) {
      status = "at-risk";
      issues.push(`High number of open claims (${openClaims}).`);
    }

    const findings =
      issues.length > 0
        ? issues.join(" ")
        : "Loss history is within acceptable parameters.";

    return {
      checkId: `${this.checkIdPrefix}LOSS-${generateId()}`,
      category,
      status,
      findings,
      timestamp: new Date(),
      dataPoints: {
        submission_id: submissionId,
        total_incurred: totalIncurred,
        total_premium: totalPremium,
        loss_ratio: lossRatio,
        large_losses: largeLosses,
        open_claims: openClaims,
        max_loss_ratio: maxLossRatio,
      },
    };
  }

  private evaluateRiskEngineeringNeeds(
    submissionId: string,
    company: CompanyData
  ): ComplianceCheck | null {
    const category = "Risk Engineering";

    if (!this.riskEngineeringTriggers) return null;

    const rev = company.annualRevenue ?? 0;
    const naics = company.naicsCode;
    const state = company.address.state;
    const triggers = this.riskEngineeringTriggers;

    const flags: string[] = [];

    if (rev >= triggers.minRevenueThreshold) {
      flags.push(
        `Revenue ${rev} exceeds engineering review threshold ${triggers.minRevenueThreshold}.`
      );
    }

    if (naics && triggers.highRiskNaics.includes(naics)) {
      flags.push(`NAICS ${naics} triggers additional engineering review.`);
    }

    if (state && this.highRiskStates.includes(state)) {
      flags.push(`Location state ${state} is high-risk for nat-cat; engineering survey recommended.`);
    }

    if (flags.length === 0) {
      return {
        checkId: `${this.checkIdPrefix}ENG-${generateId()}`,
        category,
        status: "compliant",
        findings: "No immediate risk engineering referral triggers identified.",
        timestamp: new Date(),
        dataPoints: {
          submission_id: submissionId,
          annual_revenue: rev,
          naics_code: naics,
          state,
        },
      };
    }

    return {
      checkId: `${this.checkIdPrefix}ENG-${generateId()}`,
      category,
      status: "at-risk",
      findings: flags.join(" "),
      timestamp: new Date(),
      dataPoints: {
        submission_id: submissionId,
        annual_revenue: rev,
        naics_code: naics,
        state,
        triggers,
      },
    };
  }

  private evaluateCatExposure(
    submissionId: string,
    company: CompanyData
  ): ComplianceCheck | null {
    const category = "Catastrophe Exposure";

    const state = company.address.state;
    if (!state) {
      return {
        checkId: `${this.checkIdPrefix}CAT-${generateId()}`,
        category,
        status: "attention",
        findings: "Primary location state is not available; cannot assess CAT exposure.",
        timestamp: new Date(),
        dataPoints: {
          submission_id: submissionId,
        },
      };
    }

    const upper = state.toUpperCase();
    const isHighCat =
      this.highRiskStates.map((s) => s.toUpperCase()).includes(upper);

    let status: ComplianceCheck["status"] = "compliant";
    let findings = `Primary location state ${upper} is not flagged as high CAT risk in config.`;

    if (isHighCat) {
      status = "at-risk";
      findings = `Primary location state ${upper} is in high CAT exposure list; aggregate and mitigation should be reviewed.`;
    }

    return {
      checkId: `${this.checkIdPrefix}CAT-${generateId()}`,
      category,
      status,
      findings,
      timestamp: new Date(),
      dataPoints: {
        submission_id: submissionId,
        state: upper,
        high_risk_states: this.highRiskStates,
      },
    };
  }
}
