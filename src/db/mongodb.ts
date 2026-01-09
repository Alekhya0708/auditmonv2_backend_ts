// backend-ts/src/db/mongodb.ts
//
// TS equivalent of Flask app/db/mongodb.py for Hono backend.
// Single MongoClient connection, but two DB handles:
// - Source DB: submissions (read-only)
// - Insurance DB: rules & evaluations (read/write)
//
// ✅ IMPORTANT: this file does NOT read process.env at module-import time.
// All env vars are read inside initDb() so .env is the single source of truth.
//

import { MongoClient, Db, Collection } from "mongodb";
import { createPhase2Collections } from "./schemaUpdates";

export type InitDbOptions = {
  mongoUri?: string;
  sourceDb?: string;
  sourceCollection?: string;
  insuranceDb?: string;
  agentEvaluationsCollection?: string;
  auditEvaluationsCollection?: string;
};

let client: MongoClient | null = null;

let sourceDb: Db | null = null;
let insuranceDb: Db | null = null;

let initStarted = false;

// Names resolved at initDb() time
let SOURCE_DB_NAME = "";
let SOURCE_COLLECTION_NAME = "";
let INSURANCE_DB_NAME = "";

let AGENT_EVAL_COLLECTION = "agent_evaluations";
let AUDIT_EVAL_COLLECTION = "audit_evaluations";

function envStr(name: string): string | undefined {
  const v = process.env[name];
  const s = v == null ? "" : String(v).trim();
  return s ? s : undefined;
}

function requireEnv(name: string): string {
  const v = envStr(name);
  if (!v) throw new Error(`Missing required env var: ${name}. Add it to your .env file.`);
  return v;
}

/**
 * Initialize MongoDB connection and DB handles.
 * Call this ONCE at server startup before requests hit the API.
 */
export async function initDb(opts: InitDbOptions = {}): Promise<void> {
  if (initStarted && sourceDb && insuranceDb) return;
  initStarted = true;

  const mongoUri =
    opts.mongoUri ||
    envStr("MONGODB_URI") ||
    envStr("MONGODB_CONNECTION_STRING") ||
    "";

  if (!mongoUri) {
    initStarted = false;
    throw new Error(
      "MongoDB URI missing. Set MONGODB_URI (recommended) or MONGODB_CONNECTION_STRING in your .env."
    );
  }

  // ✅ Resolve all names ONLY here (so dotenv values are guaranteed loaded)
  SOURCE_DB_NAME = opts.sourceDb || requireEnv("MONGODB_DB");
  SOURCE_COLLECTION_NAME = opts.sourceCollection || requireEnv("MONGODB_COLLECTION");
  INSURANCE_DB_NAME = opts.insuranceDb || requireEnv("MONGODB_INSURANCE_DB");

  // Optional overrides for collection names in insurance db
  AGENT_EVAL_COLLECTION = opts.agentEvaluationsCollection || envStr("AGENT_EVAL_COLLECTION") || "agent_evaluations";
  AUDIT_EVAL_COLLECTION = opts.auditEvaluationsCollection || envStr("AUDIT_EVAL_COLLECTION") || "audit_evaluations";

  client = new MongoClient(mongoUri, { maxPoolSize: 10 });
  await client.connect();

  sourceDb = client.db(SOURCE_DB_NAME);
  insuranceDb = client.db(INSURANCE_DB_NAME);

  // quick sanity pings
  await sourceDb.command({ ping: 1 });
  await insuranceDb.command({ ping: 1 });

  // Ensure required collections exist in insurance monitoring db
  await createPhase2Collections(insuranceDb);

  console.log(
    `[Mongo] Connected. Source=${SOURCE_DB_NAME}.${SOURCE_COLLECTION_NAME}, Insurance=${INSURANCE_DB_NAME}, AgentEval=${AGENT_EVAL_COLLECTION}, AuditEval=${AUDIT_EVAL_COLLECTION}`
  );
}

/** Source DB = where submissions live (read-only). */
export function getSourceDb(): Db {
  if (!sourceDb) throw new Error("Mongo not initialized. Call initDb() before handling requests.");
  return sourceDb;
}

/** Insurance DB = where rules & evaluations live (read/write). */
export function getInsuranceMonitoringDb(): Db {
  if (!insuranceDb) throw new Error("Mongo not initialized. Call initDb() before handling requests.");
  return insuranceDb;
}

/** Submissions collection in source DB (READ ONLY). */
export function getSubmissionsCollection(): Collection {
  return getSourceDb().collection(SOURCE_COLLECTION_NAME);
}

/** agent_evaluations (configurable) collection in insurance DB. */
export function getAgentEvaluationsCollection(): Collection {
  return getInsuranceMonitoringDb().collection(AGENT_EVAL_COLLECTION);
}

/** audit_evaluations (configurable) collection in insurance DB. */
export function getAuditEvaluationsCollection(): Collection {
  return getInsuranceMonitoringDb().collection(AUDIT_EVAL_COLLECTION);
}

/** rule_versions collection in insurance DB. */
export function getRuleVersionsCollection(): Collection {
  return getInsuranceMonitoringDb().collection("rule_versions");
}

export function getProgramsCollection(): Collection {
  return getInsuranceMonitoringDb().collection("programs");
}

export function getRuleConfigsCollection(): Collection {
  return getInsuranceMonitoringDb().collection("rule_configs");
}

export function getRuleTemplatesCollection(): Collection {
  return getInsuranceMonitoringDb().collection("rule_templates");
}

export function getRulesCollection(): Collection {
  return getInsuranceMonitoringDb().collection("rules");
}

/** Close connection – call on shutdown if you need graceful cleanup. */
export async function closeDb(): Promise<void> {
  try {
    if (client) await client.close();
  } finally {
    client = null;
    sourceDb = null;
    insuranceDb = null;
    initStarted = false;
    SOURCE_DB_NAME = "";
    SOURCE_COLLECTION_NAME = "";
    INSURANCE_DB_NAME = "";
  }
}

/** Optional: quick status helper if you want parity with Flask test_connection(). */
export async function testConnection() {
  const db = getSourceDb();
  const insurance = getInsuranceMonitoringDb();

  const submissions = db.collection(SOURCE_COLLECTION_NAME);
  const [totalDocs, parsedDocs] = await Promise.all([
    submissions.estimatedDocumentCount(),
    submissions.countDocuments({
      $or: [
        { bp_parsed_response: { $exists: true } },
        { submission_data: { $exists: true } },
      ],
    }),
  ]);

  const auditCount = await insurance.collection(AUDIT_EVAL_COLLECTION).estimatedDocumentCount();
  const agentCount = await insurance.collection(AGENT_EVAL_COLLECTION).estimatedDocumentCount().catch(() => 0);

  const programsCount = await insurance.collection("programs").estimatedDocumentCount();
  const configsCount = await insurance.collection("rule_configs").estimatedDocumentCount();

  return {
    status: "success",
    source_database: {
      name: db.databaseName,
      collection: SOURCE_COLLECTION_NAME,
      total_documents: totalDocs,
      parsed_documents: parsedDocs,
    },
    insurance_monitoring_database: {
      name: insurance.databaseName,
      agent_evaluations: agentCount,
      audit_evaluations: auditCount,
      programs: programsCount,
      rule_configs: configsCount,
    },
    architecture: "cross_database_read_write_separation",
  };
}
