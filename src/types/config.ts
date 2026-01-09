// src/types/config.ts
export interface Env {
  MONGODB_URI: string;
  MONGODB_DB: string;
  MONGODB_COLLECTION: string;
  AGENT_ENDPOINT: string;
  AGENT_ID: string;
  AGENT_TIMEOUT_SECONDS: string;
}
