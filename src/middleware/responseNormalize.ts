// backend-ts/src/middleware/responseNormalize.ts
// Middleware to strip {value, score} objects anywhere in the JSON response
// AND normalize Date/timestamp strings to Flask-like "naive" ISO (no Z / no offset).

function toPythonNaiveIsoFromDateUTC(d: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const yyyy = d.getUTCFullYear();
  const mm = pad(d.getUTCMonth() + 1);
  const dd = pad(d.getUTCDate());
  const hh = pad(d.getUTCHours());
  const mi = pad(d.getUTCMinutes());
  const ss = pad(d.getUTCSeconds());
  const micros = String(d.getUTCMilliseconds() * 1000).padStart(6, "0");
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}.${micros}`;
}

function normalizeTimestampForFlaskParity(ts: any): any {
  if (ts === null || ts === undefined) return ts;

  // Mongo driver Dates
  if (ts instanceof Date) return toPythonNaiveIsoFromDateUTC(ts);

  if (typeof ts !== "string") return ts;

  const s = ts.trim();
  if (!s) return s;

  // Date-only -> pin midnight, Flask style
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T00:00:00.000000`;

  // If no timezone info, keep it (already "naive")
  const hasTZ = /Z$|[+-]\d{2}:\d{2}$/.test(s);
  if (!hasTZ) return s;

  // Has timezone -> convert to UTC instant then output naive (no Z)
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  return toPythonNaiveIsoFromDateUTC(d);
}

function normalizeAny(x: any): any {
  if (x === null || x === undefined) return x;

  // Normalize Date objects everywhere
  if (x instanceof Date) return normalizeTimestampForFlaskParity(x);

  if (Array.isArray(x)) return x.map(normalizeAny);

  if (typeof x === "string") return normalizeTimestampForFlaskParity(x);

  if (typeof x === "object") {
    // Unwrap scored extractor objects
    if ("value" in x && Object.keys(x).length <= 3) {
      return normalizeAny((x as any).value);
    }

    const out: any = {};
    for (const [k, v] of Object.entries(x)) out[k] = normalizeAny(v);
    return out;
  }

  return x;
}

export function normalizeResponseMiddleware(c: any, next: any) {
  const originalJson = c.json.bind(c);

  c.json = (data: any, status?: number) => {
    const normalized = normalizeAny(data);
    return originalJson(normalized, status as any);
  };

  return next();
}
