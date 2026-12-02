// Product / analytics event log. Properties are restricted to an allow-list of
// keys whose values are ids, counts, enums or numbers, never free text,
// resume content, job ads or email addresses (privacy, plan §5).

export const ALLOWED_PROPS = new Set([
  // AI usage
  "endpoint", "model", "provider", "input_tokens", "output_tokens", "tokens_estimated",
  "neurons", "est_cost_sgd", "billed_cost_sgd", "cost_usd", "attempt", "outcome", "reason",
  // limits and guards
  "scope", "limit", "kind", "pct",
  // admin
  "key", "old", "new",
  // product
  "type", "count", "facts", "roles", "skills", "requirements", "fit_score", "verified", "reverted", "dropped",
  "duration_ms", "method", "status", "source", "skipped",
  // tailoring (Phase 2): counts and enums only, never line text or flag details
  "lines", "valid", "flagged", "stale", "overrides", "score", "sourced_pct", "template", "format", "site",
  "no_source", "mixed_context", "number", "date", "term", "unexpected",
  // tracker (Phase 3)
  "days_since_applied", "sent", "due",
  // cover letters (Phase 4)
  "tone", "length",
]);

/** Keep only allow-listed keys with simple values (string ≤ 120 chars, number, boolean). */
export function cleanProps(props = {}) {
  const out = {};
  for (const [k, v] of Object.entries(props || {})) {
    if (!ALLOWED_PROPS.has(k)) continue;
    if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") out[k] = v.slice(0, 120);
    else if (v && typeof v === "object" && (k === "old" || k === "new")) out[k] = JSON.stringify(v).slice(0, 500);
  }
  return out;
}

/**
 * Record an event. Never throws. If `ctx.waitUntil` is available, the write
 * happens after the response is sent.
 */
export function logEvent(env, ctx, userId, name, props = {}) {
  const write = env.DB.prepare("INSERT INTO events (user_id, name, properties, created_at) VALUES (?, ?, ?, ?)")
    .bind(userId || null, name, JSON.stringify(cleanProps(props)), new Date().toISOString())
    .run()
    .catch((err) => console.log("[events] write failed", err && err.message));
  if (ctx && typeof ctx.waitUntil === "function") { ctx.waitUntil(write); return Promise.resolve(); }
  return write;
}

export const utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
export const utcDayStart = (t = Date.now()) => `${utcDay(t)}T00:00:00.000Z`;

/** Today's (UTC) AI usage totals from llm_call events. */
export async function aiUsageToday(env, now = Date.now()) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS calls,
            COALESCE(SUM(json_extract(properties, '$.input_tokens')), 0) AS input_tokens,
            COALESCE(SUM(json_extract(properties, '$.output_tokens')), 0) AS output_tokens,
            COALESCE(SUM(json_extract(properties, '$.neurons')), 0) AS neurons,
            COALESCE(SUM(json_extract(properties, '$.est_cost_sgd')), 0) AS est_cost_sgd,
            COALESCE(SUM(json_extract(properties, '$.billed_cost_sgd')), 0) AS billed_cost_sgd
     FROM events WHERE name = 'llm_call' AND created_at >= ?`,
  ).bind(utcDayStart(now)).first();
  return row;
}

export const utcMonth = (t = Date.now()) => new Date(t).toISOString().slice(0, 7);
export const utcMonthStart = (t = Date.now()) => `${utcMonth(t)}-01T00:00:00.000Z`;

/** This UTC month's Claude (Anthropic) spend in USD, from llm_call events. */
export async function anthropicSpendThisMonth(env, now = Date.now()) {
  const row = await env.DB.prepare(
    `SELECT COALESCE(SUM(json_extract(properties, '$.cost_usd')), 0) AS usd, COUNT(*) AS calls
     FROM events WHERE name = 'llm_call' AND json_extract(properties, '$.provider') = 'anthropic' AND created_at >= ?`,
  ).bind(utcMonthStart(now)).first();
  return { usd: Number(row.usd) || 0, calls: row.calls };
}
