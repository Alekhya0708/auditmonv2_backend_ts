// backend-ts/src/utils/nested.ts
// Backend-only fix: unwrap extractor objects like { value, score } into plain values.

function unwrap(val: any) {
  if (val === null || val === undefined) return val;

  if (typeof val === "object") {
    if ("value" in val) return (val as any).value;
    if ("Value" in val) return (val as any).Value;
  }

  return val;
}

export function getNestedValue(obj: any, path: string, defaultValue: any = null) {
  if (!obj || !path) return defaultValue;

  const normalized = path.replace(/\[(\d+)\]/g, ".$1");
  const parts = normalized.split(".");

  let cur: any = obj;

  for (const part of parts) {
    if (!part) continue;

    cur = unwrap(cur);
    if (cur === null || cur === undefined) return defaultValue;

    if (Array.isArray(cur) && /^\d+$/.test(part)) {
      cur = cur[Number(part)];
      continue;
    }

    if (typeof cur === "object" && part in cur) {
      cur = (cur as any)[part];
    } else {
      return defaultValue;
    }
  }

  cur = unwrap(cur);
  return cur === undefined || cur === null ? defaultValue : cur;
}
