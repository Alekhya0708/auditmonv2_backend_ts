import { cors } from "hono/cors";

/**
 * Browser calls from the frontend WILL fail if we don't explicitly allow the
 * custom headers the UI sends (ex: `X-Evaluation-Engine`).
 *
 * This is why `curl http://localhost:5001/api/submissions` works but the UI
 * still shows "API server unavailable".
 */
export const corsMiddleware = cors({
  // reflect the request origin (works for localhost:3000/5173, 127.0.0.1, etc.)
  origin: (origin) => origin || "*",
  allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowHeaders: [
    "Content-Type",
    "Authorization",
    "Accept",
    "Origin",
    "X-Requested-With",
    // frontend-specific header:
    "X-Evaluation-Engine",
  ],
  exposeHeaders: ["Content-Length", "Content-Type"],
  maxAge: 86400,
});
