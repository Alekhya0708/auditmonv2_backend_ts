// src/services/agentEvaluationService.ts
import { Db, Collection, Document } from "mongodb";
import { storeAgentEvaluationWithMetadata } from "../utils/evaluationMetadata";

const DEFAULT_AGENT_TIMEOUT = 300;

export class AgentEvaluationError extends Error {
  context: Record<string, any>;

  constructor(message: string, context: Record<string, any> = {}) {
    super(message);
    this.name = "AgentEvaluationError";
    this.context = context;
  }
}

export interface GuidelineVersionDoc extends Document {
  version: string;
  is_active?: boolean;
  created_at?: Date;
  effective_date?: Date;
}

export interface RiskScore {
  category: string;
  score: number;
  status: string;
  details?: string;
}

export interface AgentParsedData {
  overall_status: string;
  confidence_level: number;
  manual_review_required: boolean;
  executive_summary: string;
  risk_scores: RiskScore[];
  risk_concerns: {
    critical: string[];
    high: string[];
    medium: string[];
  };
  recommended_actions: {
    immediate: any[];
    short_term: any[];
    ongoing: any[];
  };
  document_processing: {
    key_documents: any[];
  };
  audit_metadata: {
    case_id: string;
    hard_stop_triggered: boolean;
    guideline_section_triggered: string;
    documents_analyzed: string;
    data_extraction_confidence: string;
  };
  full_summary: string;
  narrative_result?: string;
}

export interface AgentSummaryResponse {
  parsed_data: AgentParsedData;
  full_summary: string;
  summary_format: string;
  summary_length_chars: number;
  summary_timestamp: string;
}

export interface AgentEvaluationDoc extends Document {
  _id?: string;
  evaluation_id?: string;
  submission_id: string;
  program_id: string;
  guideline_version: string;
  guideline_effective_date: Date;
  evaluation_date: Date;
  status: "evaluating" | "completed" | "failed" | string;
  in_progress: boolean;
  evaluation_type: "agent" | string;
  context: string;
  agent_reasoning?: any;
  updated_at: Date;
  created_at?: Date;
  failed_at?: Date;
  completed_at?: Date;
  checks_performed?: any[];

  // allow null so we can explicitly clear stale data during a rerun
  agent_auditsummary_response?: AgentSummaryResponse | null;

  // ✅ STORAGE PARITY (Python batch behavior): store these top-level too
  parsed_data?: AgentParsedData | null;
  full_summary?: string | null;
  summary_format?: string | null;
  summary_length_chars?: number | null;
  summary_timestamp?: string | null;

  error?: any;
  _format?: string;
}

export class AgentEvaluationService {
  private db: Db;
  private collection: Collection<AgentEvaluationDoc>;
  private agentTimeout: number;
  private agentEndpoint: string;
  private agentId: string;

  constructor(db: Db, agentTimeout: number = DEFAULT_AGENT_TIMEOUT) {
    this.db = db;
    this.collection = this.db.collection<AgentEvaluationDoc>("agent_evaluations");
    this.agentTimeout = agentTimeout;

    this.agentEndpoint = (process.env.AGENT_ENDPOINT || "").trim();
    if (!this.agentEndpoint) {
      throw new AgentEvaluationError("Missing AGENT_ENDPOINT in .env", { stage: "config" });
    }
    this.agentId = (process.env.AGENT_ID || "").trim();
    if (!this.agentId) {
      throw new AgentEvaluationError("Missing AGENT_ID in .env", { stage: "config" });
    }

    void this.ensureIndexes();

    console.info(
      `AgentEvaluationService initialized timeout=${this.agentTimeout}s endpoint=${this.agentEndpoint}`
    );
  }

  private async ensureIndexes(): Promise<void> {
    try {
      await this.collection.createIndex(
        {
          submission_id: 1,
          guideline_effective_date: -1,
          evaluation_date: -1,
        },
        { name: "submission_guideline_eval_idx" }
      );

      await this.collection.createIndex(
        {
          submission_id: 1,
          guideline_version: 1,
          evaluation_date: -1,
        },
        { name: "submission_version_idx" }
      );

      await this.collection.createIndex(
        {
          submission_id: 1,
          program_id: 1,
          guideline_effective_date: -1,
        },
        { name: "submission_program_idx" }
      );

      console.info("AgentEvaluationService indexes ensured");
    } catch (e) {
      console.warn("Failed to create indexes (may already exist):", e);
    }
  }

  // ---------- Guideline helpers ----------

  async getCurrentGuidelineVersion(): Promise<string> {
    try {
      const guidelines =
        this.db.collection<GuidelineVersionDoc>("guideline_versions");

      const current = await guidelines.findOne(
        { is_active: true },
        { sort: { created_at: -1 } }
      );

      if (current?.version) {
        console.info("Active guideline version:", current.version);
        return current.version;
      }

      console.warn("No active guideline version found, using fallback 1.0.1");
      return "1.0.1";
    } catch (e) {
      console.warn(
        "Error getting current guideline version, using fallback 1.0.1:",
        e
      );
      return "1.0.1";
    }
  }

  async getGuidelineEffectiveDate(guidelineVersion: string): Promise<Date> {
    try {
      const guidelines =
        this.db.collection<GuidelineVersionDoc>("guideline_versions");
      const record = await guidelines.findOne({ version: guidelineVersion });

      if (record?.effective_date instanceof Date) {
        return record.effective_date;
      }

      console.warn(
        `No valid effective_date for guideline version ${guidelineVersion}, using now()`
      );
      return new Date();
    } catch (e) {
      console.warn(
        `Error getting effective_date for guideline version ${guidelineVersion}, using now():`,
        e
      );
      return new Date();
    }
  }

  // ---------- Agent call + parsing ----------

  async callStructuredVersionAgent(
    submissionId: string,
    guidelineVersion: string
  ): Promise<AgentSummaryResponse> {
    let rawResponse: string | undefined;
    let responseStatus: number | undefined;

    const threadId = this.randomInt(1000, 999_999);

    const requestPayload = {
      agent_id: this.agentId,
      message: `analyze ${submissionId}`,
      thread_id: threadId,
    };

    try {
      console.info(
        `AGENT_CALL_START [${submissionId}] guideline=${guidelineVersion}`
      );
      console.info(
        `AGENT_CALL_PAYLOAD [${submissionId}]:`,
        JSON.stringify(requestPayload)
      );

      const start = Date.now();
      const res = await fetch(this.agentEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "NodeAgent/1.0",
        },
        body: JSON.stringify(requestPayload),
        signal: AbortSignal.timeout(this.agentTimeout * 1000),
      });

      responseStatus = res.status;
      rawResponse = await res.text();

      console.info(
        `AGENT_CALL_RESPONSE [${submissionId}]: status=${responseStatus} in ${
          (Date.now() - start) / 1000
        }s`
      );
      console.info(
        `AGENT_RESPONSE_RAW_PREVIEW [${submissionId}]:`,
        rawResponse.slice(0, 500)
      );

      if (responseStatus !== 200) {
        throw new AgentEvaluationError("Non-200 response from agent", {
          responseStatus,
          raw_response: rawResponse.slice(0, 1000),
          stage: "http_error",
        });
      }

      let responseData: any;
      try {
        responseData = JSON.parse(rawResponse);
      } catch (e: any) {
        throw new AgentEvaluationError(
          `Failed to parse agent response as JSON: ${e.message}`,
          {
            raw_response: rawResponse.slice(0, 1000),
            response_status: responseStatus,
            stage: "json_parsing",
          }
        );
      }

      if (!responseData || typeof responseData !== "object") {
        throw new AgentEvaluationError("Agent response is not an object", {
          raw_response: rawResponse.slice(0, 1000),
          response_status: responseStatus,
          stage: "structure_validation",
        });
      }

      const top = responseData.response;
      if (!top || typeof top !== "object") {
        throw new AgentEvaluationError("Missing 'response' key in agent data", {
          raw_response: rawResponse.slice(0, 1000),
          response_status: responseStatus,
          stage: "response_validation",
        });
      }

      const hasStructuredOutput =
        Object.prototype.hasOwnProperty.call(top, "structured_output");
      const hasMetadata = Object.prototype.hasOwnProperty.call(top, "metadata");
      const hasResult = Object.prototype.hasOwnProperty.call(top, "result");

      console.info(
        `AGENT_RESPONSE_FORMAT_DETECTION [${submissionId}]: structured_output=${hasStructuredOutput}, metadata=${hasMetadata}, result=${hasResult}`
      );

      let metadataDict: any | undefined;
      let narrativeResult: string | undefined;

      if (hasMetadata) {
        metadataDict = top.metadata;
        narrativeResult =
          typeof top.result === "string" ? top.result : undefined;

        if (!metadataDict || typeof metadataDict !== "object") {
          throw new AgentEvaluationError(
            `Metadata must be object, got ${typeof metadataDict}`,
            {
              raw_response: rawResponse.slice(0, 1000),
              response_status: responseStatus,
              stage: "metadata_type_validation",
            }
          );
        }
      } else if (hasStructuredOutput) {
        const structured = top.structured_output;
        if (!structured || typeof structured !== "object") {
          throw new AgentEvaluationError(
            `structured_output must be object, got ${typeof structured}`,
            {
              raw_response: rawResponse.slice(0, 1000),
              response_status: responseStatus,
              stage: "structured_output_type_validation",
            }
          );
        }

        if (!("result" in structured)) {
          throw new AgentEvaluationError("structured_output missing 'result'", {
            raw_response: rawResponse.slice(0, 1000),
            response_status: responseStatus,
            stage: "structured_output_result_validation",
          });
        }

        const resultData = structured.result;
        if (typeof resultData === "object" && resultData !== null) {
          metadataDict = resultData;
        } else if (typeof resultData === "string") {
          try {
            metadataDict = JSON.parse(resultData);
          } catch (e: any) {
            throw new AgentEvaluationError(
              `Failed to parse structured_output.result: ${e.message}`,
              {
                raw_response: rawResponse.slice(0, 1000),
                response_status: responseStatus,
                stage: "structured_output_json_parsing",
              }
            );
          }
        } else {
          throw new AgentEvaluationError(
            `structured_output.result unexpected type: ${typeof resultData}`,
            {
              raw_response: rawResponse.slice(0, 1000),
              response_status: responseStatus,
              stage: "structured_output_result_type",
            }
          );
        }
      } else if (hasResult) {
        const resultData = top.result;
        if (typeof resultData === "object" && resultData !== null) {
          metadataDict = resultData;
        } else if (typeof resultData === "string") {
          try {
            metadataDict = JSON.parse(resultData);
          } catch {
            throw new AgentEvaluationError(
              "Result is narrative text but no metadata field found",
              {
                raw_response: rawResponse.slice(0, 1000),
                response_status: responseStatus,
                stage: "narrative_without_metadata",
              }
            );
          }
        } else {
          throw new AgentEvaluationError(
            `result has unexpected type: ${typeof resultData}`,
            {
              raw_response: rawResponse.slice(0, 1000),
              response_status: responseStatus,
              stage: "result_type_validation",
            }
          );
        }
      } else {
        throw new AgentEvaluationError(
          "Response missing structured_output/metadata/result",
          {
            raw_response: rawResponse.slice(0, 1000),
            response_status: responseStatus,
            stage: "format_detection_failed",
          }
        );
      }

      if (!metadataDict || typeof metadataDict !== "object") {
        throw new AgentEvaluationError(
          `Extracted metadata is not object, got ${typeof metadataDict}`,
          {
            raw_response: rawResponse.slice(0, 1000),
            response_status: responseStatus,
            stage: "metadata_dict_validation",
          }
        );
      }

      const requiredFields = [
        "overall_status",
        "confidence_level",
        "risk_scores_json",
        "executive_summary",
      ];
      const missing = requiredFields.filter((f) => !(f in metadataDict));
      if (missing.length) {
        throw new AgentEvaluationError(
          `Metadata missing required fields: ${missing.join(", ")}`,
          {
            metadata_keys: Object.keys(metadataDict),
            missing_fields: missing,
            raw_response: rawResponse.slice(0, 1000),
            response_status: responseStatus,
            stage: "required_fields_validation",
          }
        );
      }

      const nested = this.convertFlatMetadataToNested(
        metadataDict,
        submissionId,
        narrativeResult
      );

      const fullSummary = JSON.stringify(nested, null, 2);
      return {
        parsed_data: nested,
        full_summary: fullSummary,
        summary_format: "structured_json",
        summary_length_chars: fullSummary.length,
        summary_timestamp: new Date().toISOString(),
      };
    } catch (err: any) {
      if (err instanceof AgentEvaluationError) {
        throw err;
      }

      throw new AgentEvaluationError(err.message ?? "Unknown agent error", {
        raw_response: rawResponse?.slice(0, 1000),
        response_status: responseStatus,
        stage: "unknown",
      });
    }
  }

  private convertFlatMetadataToNested(
    metadata: Record<string, any>,
    submissionId: string,
    narrativeResult?: string
  ): AgentParsedData {
    const parseJsonField = <T>(fieldName: string, defaultValue: T): T => {
      const value = metadata[fieldName];
      try {
        if (typeof value === "string" && value.trim()) {
          return JSON.parse(value) as T;
        }
        if (typeof value === "object" && value !== null) {
          return value as T;
        }
        return defaultValue;
      } catch {
        return defaultValue;
      }
    };

    const parseBoolField = (fieldName: string, defaultValue = false) => {
      const value = metadata[fieldName];
      if (typeof value === "boolean") return value;
      if (typeof value === "string") return value.toLowerCase() === "true";
      return defaultValue;
    };

    let confidence = 0.85;
    const rawConf = metadata["confidence_level"];
    if (typeof rawConf === "number") {
      confidence = rawConf;
    } else if (typeof rawConf === "string") {
      const num = Number(rawConf);
      if (!Number.isNaN(num)) confidence = num;
    }

    const riskScores = parseJsonField<RiskScore[]>("risk_scores_json", []);

    const riskConcerns = {
      critical: this.splitCsv(metadata["risk_concerns_critical"]),
      high: this.splitCsv(metadata["risk_concerns_high"]),
      medium: this.splitCsv(metadata["risk_concerns_medium"]),
    };

    const recommendedActions = {
      immediate: parseJsonField<any[]>("recommended_actions_immediate_json", []),
      short_term: parseJsonField<any[]>("recommended_actions_short_term_json", []),
      ongoing: parseJsonField<any[]>("recommended_actions_ongoing_json", []),
    };

    const keyDocuments = parseJsonField<any[]>(
      "document_processing_key_documents_json",
      []
    );

    const result: AgentParsedData = {
      overall_status: metadata["overall_status"] ?? "unknown",
      confidence_level: confidence,
      manual_review_required: parseBoolField("manual_review_required", false),
      executive_summary: metadata["executive_summary"] ?? "",
      risk_scores: riskScores,
      risk_concerns: riskConcerns,
      recommended_actions: recommendedActions,
      document_processing: {
        key_documents: keyDocuments,
      },
      audit_metadata: {
        case_id: metadata["audit_metadata_case_id"] ?? "",
        hard_stop_triggered: parseBoolField(
          "audit_metadata_hard_stop_triggered",
          false
        ),
        guideline_section_triggered:
          metadata["audit_metadata_guideline_section_triggered"] ?? "null",
        documents_analyzed: metadata["audit_metadata_documents_analyzed"] ?? "0",
        data_extraction_confidence:
          metadata["audit_metadata_data_extraction_confidence"] ?? "N/A",
      },
      full_summary: metadata["full_summary"] ?? "",
    };

    if (narrativeResult) {
      result.narrative_result = narrativeResult;
    }

    return result;
  }

  private splitCsv(input: any): string[] {
    if (typeof input !== "string") return [];
    return input
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  // ---------- Public API: get status ----------

  async getEvaluationStatus(
    submissionId: string,
    programId?: string
  ): Promise<
    | {
        status: string;
        guideline_version?: string;
        in_progress?: boolean;
        evaluation_date?: Date;
        full_evaluation?: AgentEvaluationDoc;
      }
    | null
  > {
    try {
      const query: Record<string, any> = { submission_id: submissionId };
      if (programId) query.program_id = programId;

      const evaluation = await this.collection.findOne(query, {
        sort: {
          guideline_effective_date: -1,
          evaluation_date: -1,
        },
      });

      if (!evaluation) {
        return { status: "not_started" };
      }

      return {
        status: evaluation.in_progress ? "evaluating" : evaluation.status ?? "unknown",
        guideline_version: evaluation.guideline_version,
        in_progress: evaluation.in_progress,
        evaluation_date: evaluation.evaluation_date,
        full_evaluation: evaluation,
      };
    } catch (e) {
      console.error(`Error getting evaluation status for ${submissionId}:`, e);
      return null;
    }
  }

  async getEvaluationForGuidelineVersion(
    submissionId: string,
    guidelineVersion: string
  ): Promise<AgentEvaluationDoc | null> {
    try {
      const evaluation = await this.collection.findOne(
        {
          submission_id: submissionId,
          guideline_version: guidelineVersion,
        },
        { sort: { evaluation_date: -1 } }
      );
      return evaluation ?? null;
    } catch (e) {
      console.error(
        `Error getting evaluation for ${submissionId} @ ${guidelineVersion}:`,
        e
      );
      return null;
    }
  }

  async getAllGuidelineVersionsForSubmission(
    submissionId: string,
    programId?: string
  ): Promise<AgentEvaluationDoc[]> {
    try {
      const query: Record<string, any> = { submission_id: submissionId };
      if (programId) query.program_id = programId;

      const cursor = this.collection.find(query, {
        sort: {
          guideline_effective_date: -1,
          evaluation_date: -1,
        },
      });

      const docs = await cursor.toArray();
      return docs;
    } catch (e) {
      console.error(`Error getting all guideline versions for ${submissionId}:`, e);
      return [];
    }
  }

  // ---------- Main evaluation trigger (shell + background) ----------

  async evaluateSubmissionWithAgent(
    submissionId: string,
    programId: string,
    context: "api_trigger" | "user_triggered" = "api_trigger"
  ): Promise<AgentEvaluationDoc | null> {
    try {
      const guidelineVersion = await this.getCurrentGuidelineVersion();
      const effectiveDate = await this.getGuidelineEffectiveDate(guidelineVersion);

      console.info(
        `EVAL_TRIGGER_START [${submissionId}]: program=${programId}, version=${guidelineVersion}, context=${context}`
      );

      let existing: AgentEvaluationDoc | null = null;

      if (context === "user_triggered") {
        existing = await this.collection.findOne({
          submission_id: submissionId,
          program_id: programId,
          guideline_version: guidelineVersion,
        });

        if (existing) {
          if (existing.in_progress) return existing;
          // else fall through and reset
        }
      } else {
        existing = await this.getEvaluationForGuidelineVersion(
          submissionId,
          guidelineVersion
        );
        if (existing) {
          if (existing.in_progress) return existing;
          return existing;
        }
      }

      const evaluationId = `eval-${crypto.randomUUID()}`;

      const shell: AgentEvaluationDoc = {
        _id: evaluationId,
        evaluation_id: evaluationId,
        submission_id: submissionId,
        program_id: programId || "GENERAL_LIABILITY_2024",
        guideline_version: guidelineVersion,
        guideline_effective_date: effectiveDate,
        evaluation_date: new Date(),
        status: "evaluating",
        in_progress: true,
        evaluation_type: "agent",
        context,
        agent_reasoning: {
          in_progress: true,
          started_at: new Date(),
        },
        updated_at: new Date(),
        created_at: new Date(),
        _format: "shell_pattern_evaluation_system_with_versioning",

        // ✅ clear stale summary fields on rerun
        agent_auditsummary_response: null,
        checks_performed: [],
        parsed_data: null,
        full_summary: null,
        summary_format: null,
        summary_length_chars: null,
        summary_timestamp: null,
      };

      const upsertResult = await this.collection.updateOne(
        {
          submission_id: submissionId,
          program_id: programId,
          guideline_version: guidelineVersion,
        },
        {
          $set: shell,
          $setOnInsert: {
            created_at: new Date(),
          },
        },
        { upsert: true }
      );

      if (!upsertResult.upsertedId && upsertResult.matchedCount === 0) {
        console.error(
          `EVAL_TRIGGER_FAILED [${submissionId}]: upsert matched 0 and created 0`
        );
        return null;
      }

      // Fire-and-forget background evaluation
      void this.backgroundEvaluation(submissionId, programId, guidelineVersion);

      return shell;
    } catch (e: any) {
      console.error(`EVAL_TRIGGER_ERROR [${submissionId}]:`, e?.message ?? e);
      throw e;
    }
  }

  private async backgroundEvaluation(
    submissionId: string,
    programId: string,
    guidelineVersion: string
  ): Promise<void> {
    const start = Date.now();
    try {
      const agentSummary = await this.callStructuredVersionAgent(
        submissionId,
        guidelineVersion
      );

      const parsed = agentSummary.parsed_data;
      const overallStatusRaw = parsed.overall_status ?? "unknown";
      const normalizedStatus = overallStatusRaw.toLowerCase().replace(/[-\s]/g, "_");

      const confidenceScore =
        typeof parsed.confidence_level === "number"
          ? parsed.confidence_level
          : Number(parsed.confidence_level) || 0;

      const duration = (Date.now() - start) / 1000;
      console.info(
        `BACKGROUND_AGENT_SUCCESS [${submissionId}]: status=${normalizedStatus} confidence=${confidenceScore} duration=${duration}s`
      );

      const checks = this.generateComplianceChecks(
        agentSummary,
        guidelineVersion,
        confidenceScore
      );

      const completion: Partial<AgentEvaluationDoc> = {
        status: "completed",
        in_progress: false,
        completed_at: new Date(),
        updated_at: new Date(),
        agent_reasoning: {
          in_progress: false,
          overall_status: normalizedStatus,
          confidence_score: confidenceScore,
          completed_at: new Date(),
          evaluation_duration_seconds: duration,
        },
        checks_performed: checks,
        agent_auditsummary_response: agentSummary,

        // ✅ STORAGE PARITY: write these at top-level too (Flask batch does this)
        parsed_data: agentSummary?.parsed_data ?? null,
        full_summary: agentSummary?.full_summary ?? null,
        summary_format: agentSummary?.summary_format ?? null,
        summary_length_chars: agentSummary?.summary_length_chars ?? null,
        summary_timestamp: agentSummary?.summary_timestamp ?? null,
      };

      const res = await this.collection.updateOne(
        {
          submission_id: submissionId,
          program_id: programId,
          guideline_version: guidelineVersion,
        },
        { $set: completion }
      );

      if (!res.modifiedCount) {
        console.error(
          `BACKGROUND_UPDATE_FAILED [${submissionId}]: modifiedCount=0`
        );
      }
    } catch (err: any) {
      const isAgentError = err instanceof AgentEvaluationError;
      const errorType = isAgentError
        ? "AgentEvaluationError"
        : err?.name ?? "Error";
      const errorMessage = err?.message ?? String(err);

      console.error(
        `BACKGROUND_AGENT_FAILED [${submissionId}]: ${errorType}: ${errorMessage}`
      );

      const failureData: Partial<AgentEvaluationDoc> = {
        status: "failed",
        in_progress: false,
        failed_at: new Date(),
        updated_at: new Date(),

        // ✅ clear parity fields on failure too (prevents stale UI data)
        agent_auditsummary_response: null,
        parsed_data: null,
        full_summary: null,
        summary_format: null,
        summary_length_chars: null,
        summary_timestamp: null,

        error: {
          type: errorType,
          message: errorMessage,
          timestamp: new Date(),
          guideline_version: guidelineVersion,
          agent_endpoint: this.agentEndpoint,
          agent_timeout: this.agentTimeout,
          ...(isAgentError ? (err as AgentEvaluationError).context : {}),
        },
        agent_reasoning: {
          in_progress: false,
          failed: true,
          error_type: errorType,
          error_message: errorMessage,
          guideline_version: guidelineVersion,
          error_stage:
            isAgentError && (err as AgentEvaluationError).context?.stage
              ? (err as AgentEvaluationError).context.stage
              : "unknown",
        },
      };

      await this.collection.updateOne(
        {
          submission_id: submissionId,
          program_id: programId,
          guideline_version: guidelineVersion,
        },
        { $set: failureData }
      );
    }
  }

  private generateComplianceChecks(
    agentSummary: AgentSummaryResponse,
    guidelineVersion: string,
    confidenceScore: number
  ): any[] {
    const checks: any[] = [];
    const parsed = agentSummary.parsed_data;

    if (parsed?.risk_scores?.length) {
      for (const risk of parsed.risk_scores) {
        const idSuffix = crypto.randomUUID().slice(0, 8);
        checks.push({
          check_id: `AGT-${risk.category
            .toUpperCase()
            .replace(/\s+/g, "_")}-${idSuffix}`,
          category: risk.category,
          status: risk.status.toLowerCase().replace(/-/g, "_"),
          findings:
            risk.details ??
            `${risk.category} assessment completed under guideline ${guidelineVersion}`,
          timestamp: new Date().toISOString(),
          data_points: {
            evaluation_method: "agentic_intelligence_v4.0",
            guideline_version: guidelineVersion,
            agent_confidence: confidenceScore,
            risk_score: risk.score,
          },
        });
      }
    } else {
      const categories = [
        "Document Completeness",
        "Industry Classification",
        "Financial Strength",
        "Risk Selection",
        "Loss History",
        "Risk Engineering",
      ];

      for (const category of categories) {
        const idSuffix = crypto.randomUUID().slice(0, 8);
        checks.push({
          check_id: `AGT-${category
            .toUpperCase()
            .replace(/\s+/g, "_")}-${idSuffix}`,
          category,
          status: "unknown",
          findings: `${category} assessment pending - agent response incomplete`,
          timestamp: new Date().toISOString(),
          data_points: {
            evaluation_method: "agentic_intelligence_v4.0",
            guideline_version: guidelineVersion,
            agent_confidence: confidenceScore,
          },
        });
      }
    }

    return checks;
  }

  private randomInt(min: number, max: number): number {
    const minCeil = Math.ceil(min);
    const maxFloor = Math.floor(max);
    return Math.floor(Math.random() * (maxFloor - minCeil + 1)) + minCeil;
  }
}

// ---- Convenience functions (Python-style wrappers) ----

export async function getEvaluationStatusWrapper(
  db: Db,
  submissionId: string,
  programId?: string
) {
  const service = new AgentEvaluationService(db);
  return service.getEvaluationStatus(submissionId, programId);
}

export async function createEvaluationShellWrapper(
  db: Db,
  submissionId: string,
  programId?: string
) {
  const service = new AgentEvaluationService(db);
  return service.evaluateSubmissionWithAgent(
    submissionId,
    programId ?? "GENERAL_LIABILITY_2024",
    "api_trigger"
  );
}
