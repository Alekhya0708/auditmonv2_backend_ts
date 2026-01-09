// src/db/schemaUpdates.ts
// TS equivalent of app/db/schema_updates.py for Phase 2 collections + indexes

import type { Db } from "mongodb";

export async function createPhase2Collections(db: Db): Promise<void> {
  const collections = await db.listCollections({}, { nameOnly: true }).toArray();
  const existingNames = new Set(collections.map((c) => c.name));

  // ---- rule_versions ----
  if (!existingNames.has("rule_versions")) {
    await db.createCollection("rule_versions");
    const ruleVersions = db.collection("rule_versions");

    await ruleVersions.createIndex({ version_id: 1 }, { unique: true });
    await ruleVersions.createIndex({ active_from: 1, active_to: 1 });
    await ruleVersions.createIndex({ created_at: -1 });

    console.log("Created rule_versions collection with indexes");
  }

  // ---- audit_evaluations ----
  if (!existingNames.has("audit_evaluations")) {
    await db.createCollection("audit_evaluations");
    const audits = db.collection("audit_evaluations");

    await audits.createIndex({ evaluation_id: 1 }, { unique: true });
    await audits.createIndex({ submission_id: 1, evaluated_at: 1 });
    await audits.createIndex({ rule_version: 1 }); // keep name same as Python schema

    console.log("Created audit_evaluations collection with indexes");
  }
}
