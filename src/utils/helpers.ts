import { randomUUID } from "crypto";

/**
 * Generate a random date string within the past N days (default 365),
 * formatted as YYYY-MM-DD.
 */
export function randomDate(daysBack = 365): string {
  const today = new Date();
  const randomDays = Math.floor(Math.random() * daysBack) + 1; // [1, daysBack]
  const target = new Date(today);
  target.setDate(today.getDate() - randomDays);

  // Format as YYYY-MM-DD (equivalent to Python strftime('%Y-%m-%d'))
  return target.toISOString().slice(0, 10);
}

/**
 * Get a nested value from an object using a dot-separated path.
 * Supports array notation like "array[0].property".
 *
 * Example:
 *   getNestedValue(obj, "a.b[0].c", "default")
 */
export function getNestedValue<T = unknown>(
  obj: any,
  path: string | undefined | null,
  defaultValue: T | null = null
): T | null {
  if (!obj || !path) return defaultValue;

  // Handle array notation like "array[0].property"
  const parts = path.replace(/\[/g, ".").replace(/\]/g, "").split(".");
  let current: any = obj;

  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) continue;

    if (Array.isArray(current) && /^\d+$/.test(part)) {
      const idx = Number(part);
      if (idx < current.length) {
        current = current[idx];
      } else {
        return defaultValue;
      }
    } else if (current && typeof current === "object" && part in current) {
      current = current[part];
    } else {
      return defaultValue;
    }
  }

  return current ?? defaultValue;
}

/**
 * Generate a unique ID with an optional prefix.
 * Mirrors Python's uuid.uuid4().hex[:8] behavior.
 */
export function generateId(prefix = ""): string {
  // randomUUID is available in modern Node; fallback to Math.random if not.
  let core: string;
  try {
    core = randomUUID().replace(/-/g, "").slice(0, 8);
  } catch {
    core = Math.random().toString(16).slice(2, 10).padEnd(8, "0");
  }
  return `${prefix}${core}`;
}

/**
 * Custom JSON stringify that handles Date objects like Python's CustomJSONEncoder:
 * converts Date instances to ISO strings.
 */
export function customJsonStringify(value: any, space?: number): string {
  const replacer = (_key: string, val: any) => {
    if (val instanceof Date) {
      return val.toISOString();
    }
    return val;
  };

  return JSON.stringify(value, replacer, space);
}
