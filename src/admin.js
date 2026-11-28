// Admin API. Every handler checks is_admin and returns 403 otherwise (plan
// AT-0.7). Signed-out requests never reach here (401 from the session check).

import { ApiError, json } from "./http.js";
import { getConfig, setConfig, editableKeys } from "./config.js";
import { logEvent, aiUsageToday, utcDayStart, anthropicSpendThisMonth } from "./events.js";
import { chooseProvider, generateJson } from "./ai.js";
import { extractionPrompt, checkExtraction, isLinkedInExport } from "./prompts.js";
import { validateImport } from "./import-validate.js";
import { redactContacts, restoreContacts } from "./redact.js";
import { FIXTURES, scoreImport } from "./eval-fixtures.js";

async function requireAdmin(c) {
  const row = await c.env.DB.prepare("SELECT is_admin FROM users WHERE id = ?").bind(c.user.id).first();
  if (!row || !row.is_admin) throw new ApiError(403, "forbidden", "Not allowed");
}

export async function summary(c) {
  await requireAdmin(c);
  const { env } = c;
  const config = await getConfig(env);
  const today = await aiUsageToday(env);
  const since = utcDayStart();
  const [spend, active] = await Promise.all([anthropicSpendThisMonth(env), chooseProvider(env, config)]);
  const [byEndpoint, limits, users, feedbackNew] = await Promise.all([
    env.DB.prepare(
      `SELECT json_extract(properties, '$.endpoint') AS endpoint, COUNT(*) AS calls,
              SUM(json_extract(properties, '$.input_tokens')) AS input_tokens,
              SUM(json_extract(properties, '$.output_tokens')) AS output_tokens,
              SUM(json_extract(properties, '$.neurons')) AS neurons,
              SUM(CASE WHEN json_extract(properties, '$.outcome') = 'ok' THEN 0 ELSE 1 END) AS failed
       FROM events WHERE name = 'llm_call' AND created_at >= ? GROUP BY endpoint ORDER BY neurons DESC`,
    ).bind(since).all(),
    env.DB.prepare(
      `SELECT name, json_extract(properties, '$.scope') AS scope, COUNT(*) AS n
       FROM events WHERE name IN ('rate_limited', 'provider_quota_hit', 'kill_switch_blocked', 'provider_fallback') AND created_at >= ?
       GROUP BY name, scope`,
    ).bind(since).all(),
    env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN last_seen_at >= ? THEN 1 ELSE 0 END) AS active_today FROM users").bind(since).first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM feedback WHERE status = 'new'").first(),
  ]);
  return json({
    day: since.slice(0, 10),
    ai: {
      ...today,
      quota_neurons: config.ai_daily_quota_neurons,
      pct_of_quota: config.ai_daily_quota_neurons ? Math.round((1000 * today.neurons) / config.ai_daily_quota_neurons) / 10 : null,
      by_endpoint: byEndpoint.results,
    },
    claude: {
      preferred: config.ai_provider,
      active: active.provider,          // who answers right now
      skipped_because: active.reason || null, // "budget" | "no_key" | null
      model: config.anthropic_model,
      month_spend_usd: Math.round(spend.usd * 10000) / 10000,
      month_calls: spend.calls,
      monthly_budget_usd: config.monthly_budget_usd,
    },
    guards: limits.results,
    generation_enabled: config.generation_enabled,
    users: { total: users.total, active_today: users.active_today || 0, max: parseInt(env.MAX_USERS, 10) || null },
    feedback_new: feedbackNew.n,
  });
}

export async function getSettings(c) {
  await requireAdmin(c);
  const config = await getConfig(c.env);
  const out = {};
  for (const k of editableKeys()) out[k] = config[k];
  return json({ settings: out, invalid: config._invalid || [] });
}

export async function putSetting(c) {
  await requireAdmin(c);
  const { key, value } = c.body || {};
  const change = await setConfig(c.env, key, value, c.user.id);
  logEvent(c.env, c.ctx, c.user.id, "admin_config_changed", { key, old: change.old, new: change.new });
  return json({ ok: true, key, value: change.new });
}

export async function listFeedback(c) {
  await requireAdmin(c);
  const { results } = await c.env.DB.prepare(
    "SELECT id, type, message, page_url, status, created_at, (user_id IS NOT NULL) AS signed_in FROM feedback ORDER BY created_at DESC LIMIT 100",
  ).all();
  return json({ feedback: results });
}

// ---------------------------------------------------------------- import check (Phase 1 [E] evals)
//
// Runs the fictional fixture resumes through the REAL import pipeline (AI →
// import validator) without saving anything, and scores each against its
// answer key (AT-1.1, AT-1.2, AT-1.4). Costs about US$0.01 per run on Claude.

export async function importCheck(c) {
  await requireAdmin(c);
  const { env } = c;
  const config = await getConfig(env);
  if (!config.generation_enabled) throw new ApiError(503, "ai_paused", "AI features are paused (kill switch), so the check can't run.");
  const started = Date.now();
  const results = await Promise.all(Object.entries(FIXTURES).map(async ([id, fx]) => {
    const t0 = Date.now();
    try {
      const hidden = redactContacts(fx.text);
      const raw = await generateJson(env, extractionPrompt(hidden.text, { linkedin: isLinkedInExport(fx.text) }), checkExtraction, {
        maxTokens: 8192, endpoint: "import_check", userId: c.user.id, ctx: c.ctx, config,
        failMessage: "The AI's answer couldn't be used.",
      });
      const checked = validateImport(restoreContacts(raw, hidden.values), fx.text);
      return { id, title: fx.title, ms: Date.now() - t0, ...scoreImport(fx, checked) };
    } catch (err) {
      return { id, title: fx.title, ms: Date.now() - t0, pass: false, violations: [err.message || "failed"] };
    }
  }));
  logEvent(env, c.ctx, c.user.id, "import_check_run", { count: results.length, verified: results.filter((r) => r.pass).length, duration_ms: Date.now() - started });
  return json({ passed: results.filter((r) => r.pass).length, total: results.length, results });
}
