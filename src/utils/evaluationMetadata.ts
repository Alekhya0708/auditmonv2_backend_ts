// backend-ts/src/utils/evaluationMetadata.ts
//
// Enhanced Evaluation Storage with Guideline Metadata
// Mirrors Python behavior from app/utils/evaluation_metadata.py
// Responsible for:
//  - Tracking current guideline version
//  - Attaching guideline metadata to agent + audit evaluations
//  - Version comparison utilities
//  - Usage statistics
//

import { Db } from "mongodb";
import { getInsuranceMonitoringDb as getDb } from "../db/mongodb";


export interface GuidelineVersion {
  version: string;
  effective_date: Date;
  description: string;
  change_type: string;
  is_active?: boolean;
  created_at?: Date;
}

export interface GuidelineMetadata {
  version: string;
  effective_date: Date;
  version_description: string;
  change_type: string;
  previous_version: string | null;
  supersedes_evaluation_id?: string | null;
  metadata_created_at: Date;
  guideline_context: {
    evaluation_engine: string;
    supports_comparison: boolean;
    version_tracking_enabled: boolean;
  };
}

// ---------------------------------------------
// Load Current Guideline Version
// ---------------------------------------------
export async function getCurrentGuidelineVersion(
  db?: Db
): Promise<GuidelineVersion> {
  const database = db ?? (await getDb());
  const collection = database.collection("guideline_versions");

  try {
    const current = await collection.findOne<GuidelineVersion>(
      { is_active: true },
      { sort: { created_at: -1 } }
    );

    if (current) {
      return current;
    }

    // Fallback default
    return {
      version: "1.0.0",
      effective_date: new Date("2024-01-01"),
      description: "Initial baseline guidelines",
      change_type: "initial",
    };
  } catch (err) {
    return {
      version: "1.0.0",
      effective_date: new Date("2024-01-01"),
      description: "Initial baseline guidelines (fallback on error)",
      change_type: "initial",
    };
  }
}

// ---------------------------------------------
// Create Metadata Object
// ---------------------------------------------
export async function createGuidelineMetadata(
  previousEvaluationId?: string | null,
  db?: Db
): Promise<GuidelineMetadata> {
  const current = await getCurrentGuidelineVersion(db);

  return {
    version: current.version,
    effective_date: current.effective_date,
    version_description: current.description,
    change_type: current.change_type,
    previous_version: null,
    supersedes_evaluation_id: previousEvaluationId ?? null,
    metadata_created_at: new Date(),
    guideline_context: {
      evaluation_engine: "configurable",
      supports_comparison: true,
      version_tracking_enabled: true,
    },
  };
}

// ---------------------------------------------
// Store Agent Evaluation
// ---------------------------------------------
export async function storeAgentEvaluationWithMetadata(
  evaluationData: Record<string, any>,
  submissionId: string,
  previousEvaluationId?: string | null,
  db?: Db
) {
  const database = db ?? (await getDb());
  const collection = database.collection("agent_evaluations");

  evaluationData.guideline_metadata = await createGuidelineMetadata(
    previousEvaluationId,
    database
  );

  evaluationData.submission_id = submissionId;
  evaluationData.stored_at = new Date();

  const result = await collection.insertOne(evaluationData);
  evaluationData._id = result.insertedId;

  return evaluationData;
}

// ---------------------------------------------
// Store Audit Evaluation
// ---------------------------------------------
export async function storeAuditEvaluationWithMetadata(
  evaluationData: Record<string, any>,
  submissionId: string,
  previousEvaluationId?: string | null,
  db?: Db
) {
  const database = db ?? (await getDb());
  const collection = database.collection("audit_evaluations");

  evaluationData.guideline_metadata = await createGuidelineMetadata(
    previousEvaluationId,
    database
  );

  evaluationData.submission_id = submissionId;
  evaluationData.stored_at = new Date();

  const result = await collection.insertOne(evaluationData);
  evaluationData._id = result.insertedId;

  return evaluationData;
}

// ---------------------------------------------
// Load Evaluation + Version Context
// ---------------------------------------------
export async function getEvaluationWithVersionContext(
  evaluationId: any,
  type: "agent" | "audit" = "agent",
  db?: Db
) {
  const database = db ?? (await getDb());
  const collection =
    type === "agent"
      ? database.collection("agent_evaluations")
      : database.collection("audit_evaluations");

  const evaluation = await collection.findOne({ _id: evaluationId });
  if (!evaluation) return null;

  if (!evaluation.guideline_metadata?.version) return evaluation;

  const versionCollection = database.collection("guideline_versions");
  const versionInfo = await versionCollection.findOne({
    version: evaluation.guideline_metadata.version,
  });

  if (versionInfo) {
    evaluation.version_context = {
      version_info: versionInfo,
      is_current: !!versionInfo.is_active,
      version_age_days: versionInfo.created_at
        ? Math.floor(
            (Date.now() - versionInfo.created_at.getTime()) / 86400000
          )
        : null,
    };
  }

  return evaluation;
}

// ---------------------------------------------
// Compare Evaluations Across Versions
// ---------------------------------------------
export async function compareEvaluationsByVersion(
  submissionId: string,
  version1?: string,
  version2?: string,
  db?: Db
) {
  const database = db ?? (await getDb());
  const collection = database.collection("agent_evaluations");

  const query: any = { submission_id: submissionId };

  if (version1 && version2) {
    query["guideline_metadata.version"] = { $in: [version1, version2] };
  }

  const evaluations = await collection
    .find(query)
    .sort({ evaluation_date: -1 })
    .toArray();

  if (evaluations.length < 2) {
    return {
      success: false,
      message: "Need at least 2 evaluations with different versions",
    };
  }

  const grouped: Record<string, any[]> = {};
  for (const e of evaluations) {
    const version = e.guideline_metadata?.version ?? "unknown";
    if (!grouped[version]) grouped[version] = [];
    grouped[version].push(e);
  }

  if (Object.keys(grouped).length < 2) {
    return {
      success: false,
      message: "All evaluations use the same guideline version",
    };
  }

  const latest: Record<string, any> = {};
  for (const [v, arr] of Object.entries(grouped)) {
    latest[v] = arr.sort(
      (a, b) =>
        (b.evaluation_date?.getTime() ?? 0) -
        (a.evaluation_date?.getTime() ?? 0)
    )[0];
  }

  return {
    success: true,
    submission_id: submissionId,
    versions_compared: Object.keys(latest),
    evaluations: latest,
    total_versions_found: Object.keys(grouped).length,
    comparison_timestamp: new Date().toISOString(),
  };
}

// ---------------------------------------------
// Version Usage Statistics
// ---------------------------------------------
export async function getVersionStatistics(db?: Db) {
  const database = db ?? (await getDb());
  const collection = database.collection("agent_evaluations");

  const pipeline = [
    {
      $group: {
        _id: "$guideline_metadata.version",
        count: { $sum: 1 },
        latest_evaluation: { $max: "$evaluation_date" },
      },
    },
    { $sort: { _id: 1 } },
  ];

  const stats = await collection.aggregate(pipeline).toArray();
  const total = await collection.countDocuments({});
  const withMetadata = await collection.countDocuments({
    guideline_metadata: { $exists: true },
  });

  return {
    total_evaluations: total,
    evaluations_with_metadata: withMetadata,
    metadata_coverage: total > 0 ? (withMetadata / total) * 100 : 0,
    version_breakdown: stats,
    unique_versions: stats.length,
  };
}
