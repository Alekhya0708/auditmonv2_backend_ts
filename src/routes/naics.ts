import { Hono } from "hono";
import fs from "fs";
import path from "path";

type RuleConfig = {
  RESTRICTED_NAICS_CODES: string[];
  NAICS_RULE_ENABLED: boolean;
};

const DEFAULTS: RuleConfig = {
  RESTRICTED_NAICS_CODES: [],
  NAICS_RULE_ENABLED: true,
};

// Try to match the Flask behavior: config/rule_config.json at repo root.
// When running from backend-ts, repo root config is typically ../config.
function resolveRuleConfigPath(): string {
  const envPath = process.env.RULE_CONFIG_PATH?.trim();
  if (envPath) return envPath;

  const candidate1 = path.resolve(process.cwd(), "..", "config", "rule_config.json");
  const candidate2 = path.resolve(process.cwd(), "config", "rule_config.json");

  return fs.existsSync(candidate1) ? candidate1 : candidate2;
}

const CONFIG_FILE = resolveRuleConfigPath();

function loadConfig(): RuleConfig {
  try {
    if (!fs.existsSync(CONFIG_FILE)) return { ...DEFAULTS };

    const raw = fs.readFileSync(CONFIG_FILE, "utf-8");
    const parsed = JSON.parse(raw);

    return {
      RESTRICTED_NAICS_CODES: Array.isArray(parsed.RESTRICTED_NAICS_CODES)
        ? parsed.RESTRICTED_NAICS_CODES
        : DEFAULTS.RESTRICTED_NAICS_CODES,
      NAICS_RULE_ENABLED:
        typeof parsed.NAICS_RULE_ENABLED === "boolean"
          ? parsed.NAICS_RULE_ENABLED
          : DEFAULTS.NAICS_RULE_ENABLED,
    };
  } catch (e) {
    console.error("[NAICS] Failed to load rule_config.json:", e);
    return { ...DEFAULTS };
  }
}

function saveConfig(cfg: RuleConfig) {
  const dir = path.dirname(CONFIG_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), "utf-8");
}

let ruleConfig: RuleConfig = loadConfig();

const app = new Hono();

// GET /api/restricted-naics  (matches Flask response shape)
app.get("/api/restricted-naics", (c) => {
  return c.json({
    restrictedCodes: ruleConfig.RESTRICTED_NAICS_CODES,
    ruleEnabled: ruleConfig.NAICS_RULE_ENABLED,
  });
});

// POST /api/restricted-naics  (matches Flask request/response shape)
app.post("/api/restricted-naics", async (c) => {
  const data = await c.req.json<any>().catch(() => null);
  if (!data) return c.json({ error: "Invalid request data" }, 400);

  if (Array.isArray(data.restrictedCodes)) {
    ruleConfig.RESTRICTED_NAICS_CODES = data.restrictedCodes;
  }

  if (typeof data.ruleEnabled === "boolean") {
    ruleConfig.NAICS_RULE_ENABLED = data.ruleEnabled;
  }

  saveConfig(ruleConfig);

  return c.json({
    restrictedCodes: ruleConfig.RESTRICTED_NAICS_CODES,
    ruleEnabled: ruleConfig.NAICS_RULE_ENABLED,
  });
});

export default app;
  