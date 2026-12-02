// Admin-editable settings (AppConfig), stored in D1's app_config table so they
// change without a deploy. Values are JSON. Missing or invalid values fall
// back to DEFAULTS. Cached per isolate for CACHE_MS, so a change (e.g. the
// kill switch) takes effect everywhere within a minute.

import { bad } from "./http.js";

export const CACHE_MS = 30_000;

export const DEFAULTS = {
  generation_enabled: true,
  // Which AI answers first. "anthropic" = Claude (paid, capped by
  // monthly_budget_usd); "workers-ai" = free Cloudflare Llama. Claude falls
  // back to Workers AI when the budget is used up or Claude is down.
  ai_provider: "workers-ai",
  anthropic_model: "claude-haiku-5-5",
  monthly_budget_usd: 5,                 // Claude spend per UTC month; then free AI
  provider_plan: "free",                 // "free" → billed cost is 0
  ai_daily_quota_neurons: 10000,         // Workers AI free allocation; resets 00:00 UTC
  quota_alert_pct: 80,
  daily_cost_alert_sgd: 5,               // only used when provider_plan = "paid"
  usd_to_sgd: 1.35,
  usd_per_1000_neurons: 0.011,
  // Neurons per million tokens (Workers AI pricing page, checked 2026-11-28).
  model_rates: {
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast": { neurons_in: 26668, neurons_out: 204805 },
    // USD per million tokens (Anthropic pricing, checked 2026-11-28).
    "claude-haiku-5-5": { usd_in: 0.10, usd_out: 0.50 },
  },
  rate_limit_user_per_min: 10,
  rate_limit_ip_per_min: 20,
  plan_limits: { free: { tailor_per_day: 5, ai_per_day: 20, cover_letter_per_day: 5 } },
};

// Light validation so a typo in /admin can't break the site.
const VALIDATORS = {
  generation_enabled: (v) => typeof v === "boolean",
  ai_provider: (v) => v === "anthropic" || v === "workers-ai",
  anthropic_model: (v) => typeof v === "string" && /^claude-[a-z0-9-]{1,60}$/.test(v),
  monthly_budget_usd: (v) => Number.isFinite(v) && v >= 0,
  provider_plan: (v) => v === "free" || v === "paid",
  ai_daily_quota_neurons: (v) => Number.isInteger(v) && v >= 0,
  quota_alert_pct: (v) => Number.isFinite(v) && v > 0 && v <= 100,
  daily_cost_alert_sgd: (v) => Number.isFinite(v) && v >= 0,
  usd_to_sgd: (v) => Number.isFinite(v) && v > 0,
  usd_per_1000_neurons: (v) => Number.isFinite(v) && v >= 0,
  model_rates: (v) => v && typeof v === "object" && !Array.isArray(v),
  rate_limit_user_per_min: (v) => Number.isInteger(v) && v > 0,
  rate_limit_ip_per_min: (v) => Number.isInteger(v) && v > 0,
  plan_limits: (v) => v && typeof v === "object" && v.free && Number.isInteger(v.free.tailor_per_day) && Number.isInteger(v.free.ai_per_day)
    && (v.free.cover_letter_per_day === undefined || Number.isInteger(v.free.cover_letter_per_day)),
};

let cache = null; // { at, values, invalid }

export function clearConfigCache() { cache = null; }

/** Merged config: stored values over env fallbacks over DEFAULTS. */
export async function getConfig(env, now = Date.now()) {
  if (cache && now - cache.at < CACHE_MS && cache.db === env.DB) return cache.values;
  const values = structuredClone(DEFAULTS);
  // Legacy wrangler.toml vars still work as fallbacks for the daily caps.
  const envInt = (k) => { const n = parseInt(env[k], 10); return Number.isFinite(n) && n > 0 ? n : null; };
  if (envInt("TAILOR_DAILY_LIMIT")) values.plan_limits.free.tailor_per_day = envInt("TAILOR_DAILY_LIMIT");
  if (envInt("AI_DAILY_LIMIT")) values.plan_limits.free.ai_per_day = envInt("AI_DAILY_LIMIT");
  if (VALIDATORS.ai_provider(env.AI_PROVIDER)) values.ai_provider = env.AI_PROVIDER;

  const invalid = [];
  const { results } = await env.DB.prepare("SELECT key, value FROM app_config").all();
  for (const row of results) {
    if (!(row.key in VALIDATORS)) continue;
    let v;
    try { v = JSON.parse(row.value); } catch { invalid.push(row.key); continue; }
    if (!VALIDATORS[row.key](v)) { invalid.push(row.key); continue; }
    // A saved model_rates keeps the built-in rates for models it doesn't list.
    values[row.key] = row.key === "model_rates" ? { ...DEFAULTS.model_rates, ...v } : v;
  }
  values._invalid = invalid;
  cache = { at: now, values, db: env.DB };
  return values;
}

/** Validate and store one setting. Returns { old, new }. */
export async function setConfig(env, key, value, updatedBy) {
  if (!(key in VALIDATORS)) throw bad(`Unknown setting: ${key}`, "key");
  if (!VALIDATORS[key](value)) throw bad(`Invalid value for ${key}`, "value");
  const current = await getConfig(env);
  await env.DB.prepare(
    "INSERT INTO app_config (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
  ).bind(key, JSON.stringify(value), new Date().toISOString(), updatedBy || null).run();
  clearConfigCache();
  return { old: current[key], new: value };
}

export const editableKeys = () => Object.keys(VALIDATORS);
