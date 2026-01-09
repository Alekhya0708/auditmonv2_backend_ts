export type AppEnvironment = "local" | "remote";

export interface RuleEngineConfig {
  NAICS_RULE_ENABLED: boolean;
  RESTRICTED_NAICS_CODES: string[];
}

export interface MongoConfig {
  uri: string;
  db: string;
  collection: string;
  insuranceDb: string;
}

export interface AgentConfig {
  endpoint: string;
  agentId: string;
  timeoutSeconds: number;
}

export interface AppConfig {
  env: AppEnvironment;
  debug: boolean;
  testing: boolean;
  secretKey: string;

  /** Fallback program_id when programs.active=true is not found */
  defaultProgramId: string;

  ruleEngine: RuleEngineConfig;
  mongo: MongoConfig;
  agent: AgentConfig;
}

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

function envBool(name: string, fallback: boolean): boolean {
  const v = envStr(name);
  if (!v) return fallback;
  return ["1", "true", "yes", "y", "on"].includes(v.toLowerCase());
}

function envInt(name: string, fallback: number): number {
  const v = envStr(name);
  if (!v) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function envJsonStringArray(name: string, fallback: string[] = []): string[] {
  const v = envStr(name);
  if (!v) return fallback;
  try {
    const parsed = JSON.parse(v);
    if (Array.isArray(parsed)) return parsed.map((x) => String(x));
    return fallback;
  } catch {
    // allow comma-separated as a convenience
    return v.split(",").map((x) => x.trim()).filter(Boolean);
  }
}

export function getConfig(): AppConfig {
  // Only APP_ENV controls local vs remote behavior
  const env = (envStr("APP_ENV") as AppEnvironment) || "local";

  // ✅ Everything below is read at runtime (after dotenv.config()).
  // No env reads at module-import time.
  const mongo: MongoConfig = {
    uri: requireEnv("MONGODB_URI"),
    db: requireEnv("MONGODB_DB"),
    collection: requireEnv("MONGODB_COLLECTION"),
    insuranceDb: requireEnv("MONGODB_INSURANCE_DB"),
  };

  const agent: AgentConfig = {
    endpoint: requireEnv("AGENT_ENDPOINT"),
    agentId: requireEnv("AGENT_ID"),
    timeoutSeconds: envInt("AGENT_TIMEOUT_SECONDS", 300),
  };

  return {
    env,
    debug: envBool("DEBUG", env === "local"),
    testing: envBool("TESTING", false),
    secretKey: envStr("SECRET_KEY") || "dev-key-change-in-production",
    defaultProgramId: envStr("DEFAULT_PROGRAM_ID") || "GENERAL_LIABILITY_2024",

    ruleEngine: {
      NAICS_RULE_ENABLED: envBool("NAICS_RULE_ENABLED", true),
      RESTRICTED_NAICS_CODES: envJsonStringArray("RESTRICTED_NAICS_CODES", []),
    },

    mongo,
    agent,
  };
}
