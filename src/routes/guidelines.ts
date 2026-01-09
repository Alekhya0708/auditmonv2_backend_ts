// src/routes/guidelines.ts

import { Hono } from "hono";
import { getInsuranceMonitoringDb } from "../db/mongodb";

// TS equivalent of app/api/guideline_routes.py

const guidelineRoutes = new Hono();

/**
 * Get impact description for change type
 * (same as get_change_impact in Python)
 */
function getChangeImpact(changeType: string): string {
  const impactMap: Record<string, string> = {
    major: "Breaking changes - affects core evaluation logic",
    minor: "Significant updates - backward compatible",
    patch: "Minor refinements - no evaluation impact",
  };

  return impactMap[changeType] ?? "Unknown impact";
}

/**
 * Increment version number based on semantic versioning rules
 * (same as increment_version in Python)
 */
function incrementVersion(currentVersion: string, changeType: string): string {
  try {
    const [majorStr, minorStr, patchStr] = currentVersion.split(".");
    let major = parseInt(majorStr, 10);
    let minor = parseInt(minorStr, 10);
    let patch = parseInt(patchStr, 10);

    if (Number.isNaN(major) || Number.isNaN(minor) || Number.isNaN(patch)) {
      throw new Error(`Invalid semantic version: ${currentVersion}`);
    }

    if (changeType === "major") {
      major += 1;
      minor = 0;
      patch = 0;
    } else if (changeType === "minor") {
      minor += 1;
      patch = 0;
    } else if (changeType === "patch") {
      patch += 1;
    } else {
      throw new Error(`Invalid change type: ${changeType}`);
    }

    return `${major}.${minor}.${patch}`;
  } catch (err) {
    console.error(
      `Error incrementing version ${currentVersion} with type ${changeType}:`,
      err
    );
    throw err;
  }
}

/**
 * Get current active guideline version from DB
 * (same as get_current_version in Python)
 */
async function getCurrentVersion() {
  try {
    const db = getInsuranceMonitoringDb();
    const versionsCollection = db.collection("guideline_versions");

    const currentVersion = await versionsCollection.findOne(
      { is_active: true },
      { sort: { created_at: -1 } }
    );

    return currentVersion;
  } catch (err) {
    console.error("Error getting current guideline version:", err);
    return null;
  }
}

/**
 * Create a new version record in the database
 * (same as create_version_record in Python)
 */
async function createVersionRecord(params: {
  version: string;
  changeType: "major" | "minor" | "patch";
  description: string;
  previousVersion: string | null;
  createdBy: string;
}) {
  const { version, changeType, description, previousVersion, createdBy } =
    params;

  try {
    const db = getInsuranceMonitoringDb();
    const versionsCollection = db.collection("guideline_versions");

    // Deactivate previous version(s)
    if (previousVersion) {
      await versionsCollection.updateMany(
        { is_active: true },
        {
          $set: {
            is_active: false,
            deactivated_at: new Date(),
          },
        }
      );
    }

    const now = new Date();

    const record = {
      version,
      change_type: changeType,
      description,
      previous_version: previousVersion,
      created_by: createdBy,
      created_at: now,
      effective_date: now,
      is_active: true,
      deactivated_at: null,
      metadata: {
        change_impact: getChangeImpact(changeType),
        requires_re_evaluation: changeType === "major" || changeType === "minor",
        backward_compatible: changeType === "patch",
      },
    };

    const result = await versionsCollection.insertOne(record);
    return {
      ...record,
      _id: result.insertedId,
    };
  } catch (err) {
    console.error("Error creating guideline version record:", err);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

// GET /api/admin/guidelines/current-version
guidelineRoutes.get("/api/admin/guidelines/current-version", async (c) => {
  try {
    const currentVersion = await getCurrentVersion();

    if (currentVersion) {
      const id = currentVersion._id?.toString?.() ?? undefined;

      return c.json({
        success: true,
        current_version: {
          ...currentVersion,
          _id: id,
        },
        version: currentVersion.version,
        effective_date: currentVersion.effective_date.toISOString(),
        description: currentVersion.description,
        change_type: currentVersion.change_type,
      });
    }

    // Default if no versions exist (same behavior as Python)
    const nowIso = new Date().toISOString();

    return c.json({
      success: true,
      current_version: null,
      version: "1.0.0",
      effective_date: nowIso,
      description: "Initial baseline version",
      change_type: "initial",
    });
  } catch (err: any) {
    console.error("Error in GET /api/admin/guidelines/current-version:", err);
    return c.json(
      {
        success: false,
        error: "Failed to get current guideline version",
        details: err.message || String(err),
      },
      500
    );
  }
});

// POST /api/admin/guidelines/new-version
guidelineRoutes.post("/api/admin/guidelines/new-version", async (c) => {
  try {
    const data = await c.req.json<{
      changeType?: "major" | "minor" | "patch";
      description?: string;
      previousVersion?: string;
      createdBy?: string;
    }>();

    if (!data) {
      return c.json(
        {
          success: false,
          error: "No data provided",
        },
        400
      );
    }

    const changeType = data.changeType;
    const description = data.description?.trim();
    let previousVersion: string | undefined = data.previousVersion || undefined;
    const createdBy = data.createdBy || "admin";

    if (!changeType || !["major", "minor", "patch"].includes(changeType)) {
      return c.json(
        {
          success: false,
          error: "Invalid change type. Must be major, minor, or patch.",
        },
        400
      );
    }

    if (!description) {
      return c.json(
        {
          success: false,
          error: "Description is required",
        },
        400
      );
    }

    // If previousVersion not provided, get it from current version
    if (!previousVersion) {
      const currentVersion = await getCurrentVersion();
      if (currentVersion && typeof currentVersion.version === "string") {
        previousVersion = currentVersion.version;
      } else {
        // Start from 0.9.0 so that first increment gives 1.0.0
        previousVersion = "0.9.0";
      }
    }

    // At this point previousVersion is guaranteed to be a string
    const baseVersion = previousVersion as string;
    const newVersion = incrementVersion(baseVersion, changeType);

    const versionRecord = await createVersionRecord({
      version: newVersion,
      changeType,
      description,
      previousVersion: baseVersion,
      createdBy,
    });

    const id = versionRecord._id?.toString?.();

    return c.json({
      success: true,
      version: newVersion,
      version_record: {
        ...versionRecord,
        _id: id,
      },
      message: `Guideline version ${newVersion} created successfully`,
      metadata: {
        change_impact: versionRecord.metadata.change_impact,
        requires_re_evaluation: versionRecord.metadata.requires_re_evaluation,
        backward_compatible: versionRecord.metadata.backward_compatible,
      },
    });
  } catch (err: any) {
    console.error("Error in POST /api/admin/guidelines/new-version:", err);

    const isValidationError =
      err instanceof Error &&
      /Invalid semantic version|Invalid change type/i.test(err.message);

    return c.json(
      {
        success: false,
        error: isValidationError
          ? "Invalid input data"
          : "Failed to create new guideline version",
        details: err.message || String(err),
      },
      isValidationError ? 400 : 500
    );
  }
});

// GET /api/admin/guidelines/version-history
guidelineRoutes.get("/api/admin/guidelines/version-history", async (c) => {
  try {
    const db = getInsuranceMonitoringDb();
    const versionsCollection = db.collection("guideline_versions");

    const versionsRaw = await versionsCollection
      .find({}, { projection: { _id: 0 } })
      .sort({ created_at: -1 })
      .limit(50)
      .toArray();

    const versions = versionsRaw.map((v: any) => {
      const clone: any = { ...v };
      if (clone.created_at instanceof Date) {
        clone.created_at = clone.created_at.toISOString();
      }
      if (clone.effective_date instanceof Date) {
        clone.effective_date = clone.effective_date.toISOString();
      }
      if (clone.deactivated_at instanceof Date) {
        clone.deactivated_at = clone.deactivated_at.toISOString();
      }
      return clone;
    });

    return c.json({
      success: true,
      versions,
      total_versions: versions.length,
    });
  } catch (err: any) {
    console.error("Error in GET /api/admin/guidelines/version-history:", err);
    return c.json(
      {
        success: false,
        error: "Failed to get version history",
        details: err.message || String(err),
      },
      500
    );
  }
});

// GET /api/admin/guidelines/health
guidelineRoutes.get("/api/admin/guidelines/health", async (c) => {
  try {
    const db = getInsuranceMonitoringDb();
    const versionsCollection = db.collection("guideline_versions");

    const totalVersions = await versionsCollection.countDocuments({});
    const activeVersions = await versionsCollection.countDocuments({
      is_active: true,
    });

    const currentVersion = await getCurrentVersion();

    return c.json({
      status: "ok",
      service: "Guideline Version Management API",
      timestamp: new Date().toISOString(),
      statistics: {
        total_versions: totalVersions,
        active_versions: activeVersions,
        current_version: currentVersion?.version ?? "1.0.0",
      },
      endpoints: [
        "/api/admin/guidelines/current-version",
        "/api/admin/guidelines/new-version",
        "/api/admin/guidelines/version-history",
        "/api/admin/guidelines/health",
      ],
      features: [
        "semantic_versioning",
        "version_history_tracking",
        "change_impact_assessment",
        "automatic_version_increment",
        "cors_enabled",
      ],
    });
  } catch (err: any) {
    console.error("Error in GET /api/admin/guidelines/health:", err);
    return c.json(
      {
        status: "error",
        service: "Guideline Version Management API",
        error: err.message || String(err),
        timestamp: new Date().toISOString(),
      },
      500
    );
  }
});

export default guidelineRoutes;
