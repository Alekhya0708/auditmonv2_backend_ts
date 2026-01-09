import { randomUUID } from "crypto";

/**
 * Generate a unique 8-char hex ID
 * Equivalent to Python: uuid.uuid4().hex[:8]
 */
export function generateId(): string {
  try {
    return randomUUID().replace(/-/g, "").slice(0, 8);
  } catch {
    // Fallback if crypto.randomUUID is unavailable
    return Math.random().toString(16).slice(2, 10).padEnd(8, "0");
  }
}
