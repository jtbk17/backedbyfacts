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
import { BANKS, JOBS, bankView, scoreTailor, strictCheck } from "./tailor-fixtures.js";
import { runPipeline, checkOutput } from "./tailoring.js";
import { outcomeRows, interviewRateByBand } from "./applications.js";
import { computeUserMetrics, FEATURE_EVENTS } from "./user-metrics.js";
import { parseJobPrompt, checkParsedJob } from "./tailor-prompts.js";
import { coverLetterPrompt, checkCoverLetterOutput, toLetterLines, verifyGreeting } from "./cover-letter-prompts.js";
import { makeContext, checkResume } from "./provenance.js";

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

// ---------------------------------------------------------------- tailoring check (AT-2.13 to 2.15)

/** GET: the eval matrix, so the admin page can run it pair by pair with a progress bar. */
export async function tailorCheckList(c) {
  await requireAdmin(c);
  return json({
    banks: Object.entries(BANKS).map(([id, b]) => ({ id, title: b.title })),
    jobs: Object.entries(JOBS).map(([id, j]) => ({ id, title: j.title })),
  });
}

/** POST {bank, job}: one fixture bank × one fixture job through the real AI. Nothing is saved. */
export async function tailorCheck(c) {
  await requireAdmin(c);
  const { env, body } = c;
  const bankId = String(body && body.bank || "");
  const jobId = String(body && body.job || "");
  if (!BANKS[bankId] || !JOBS[jobId]) throw new ApiError(400, "invalid_input", "Unknown bank or job");
  const config = await getConfig(env);
  if (!config.generation_enabled) throw new ApiError(503, "ai_paused", "AI features are paused (kill switch), so the check can't run.");
  const t0 = Date.now();
  const bank = bankView(BANKS[bankId]);
  try {
    const gen = await runPipeline(env, { userId: c.user.id, ctx: c.ctx, config, endpoints: { parse: "tailor_check_parse", tailor: "tailor_check" } }, bank, JOBS[jobId].text, null, []);
    const checked = checkOutput(bank, gen);
    const match = { score: checked.scores.match_score, categories: checked.scores.match_detail.categories };
    return json({ bank: bankId, job: jobId, ms: Date.now() - t0, ...scoreTailor(BANKS[bankId], jobId, checked.lines, match, checked.ctx) });
  } catch (err) {
    return json({ bank: bankId, job: jobId, ms: Date.now() - t0, pass: false, error: true, violations: [err.message || "failed"], claims: 0, valid: 0, flagged: 0, suspicious: 0, reasons: {}, sample: [] });
  }
}

/** GET: anonymous tracker totals (Phase 3 D4). Counts only, no individual jobs. */
export async function trackerStats(c) {
  await requireAdmin(c);
  const { env } = c;
  const [byStatus, rows] = await Promise.all([
    env.DB.prepare("SELECT status, COUNT(*) AS n FROM applications GROUP BY status").all(),
    outcomeRows(env.DB),
  ]);
  return json({
    byStatus: Object.fromEntries(byStatus.results.map((r) => [r.status, r.n])),
    withOutcome: rows.length,
    byMatchScore: interviewRateByBand(rows),
  });
}

// User metrics card: totals only (see src/user-metrics.js). Admin accounts excluded.
export async function userStats(c) {
  await requireAdmin(c);
  const { env } = c;
  const today = new Date().toISOString().slice(0, 10);
  const since35 = new Date(Date.now() - 35 * 86400000).toISOString();
  const since30 = new Date(Date.parse(`${today}T00:00:00Z`) - 29 * 86400000).toISOString();
  const ids = (r) => new Set(r.results.map((x) => x.user_id));
  const [users, activity, facts, tailored, downloaded, tracker, features] = await Promise.all([
    env.DB.prepare("SELECT id, created_at, last_seen_at FROM users WHERE is_admin = 0").all(),
    env.DB.prepare("SELECT DISTINCT user_id, substr(created_at, 1, 10) AS day FROM events WHERE user_id IS NOT NULL AND created_at >= ?").bind(since35).all(),
    env.DB.prepare("SELECT DISTINCT user_id FROM facts").all(),
    env.DB.prepare("SELECT DISTINCT user_id FROM tailored_resumes").all(),
    env.DB.prepare("SELECT DISTINCT user_id FROM events WHERE name = 'resume_exported' AND user_id IS NOT NULL").all(),
    env.DB.prepare("SELECT DISTINCT user_id FROM applications").all(),
    env.DB.prepare(`SELECT name, COUNT(DISTINCT e.user_id) AS n FROM events e JOIN users u ON u.id = e.user_id
                    WHERE u.is_admin = 0 AND e.created_at >= ? AND e.name IN (${FEATURE_EVENTS.map(() => "?").join(", ")}) GROUP BY name`)
      .bind(since30, ...FEATURE_EVENTS.map(([n]) => n)).all(),
  ]);
  return json(computeUserMetrics({
    users: users.results,
    activity: activity.results,
    reached: { facts: ids(facts), tailored: ids(tailored), downloaded: ids(downloaded), tracker: ids(tracker) },
    featureUsers: Object.fromEntries(features.results.map((r) => [r.name, r.n])),
    today,
  }));
}

// ---------------------------------------------------------------- Phase 4: cover letter check (AT-4.2, AT-4.4)

const CL_TONES = ["concise", "warm", "formal"];
const CL_TARGET = { short: 150, standard: 250 };

/** GET: the 10 made-up bank × job × tone × length runs the check uses. */
export async function coverLetterCheckList(c) {
  await requireAdmin(c);
  const banks = Object.keys(BANKS), jobs = Object.keys(JOBS).filter((j) => j !== "jd_prompt_injection");
  const runs = Array.from({ length: 10 }, (_, i) => ({
    bank: banks[i % banks.length], job: jobs[(i * 3) % jobs.length],
    tone: CL_TONES[i % 3], length: i % 2 ? "short" : "standard",
  }));
  return json({ runs });
}

/** POST {bank, job, tone, length}: one made-up run through the real AI. Nothing is saved. */
export async function coverLetterCheck(c) {
  await requireAdmin(c);
  const { env, body } = c;
  const b = body || {};
  if (!BANKS[b.bank] || !JOBS[b.job] || !CL_TONES.includes(b.tone) || !CL_TARGET[b.length]) throw new ApiError(400, "invalid_input", "Unknown run");
  const config = await getConfig(env);
  if (!config.generation_enabled) throw new ApiError(503, "ai_paused", "AI features are paused (kill switch), so the check can't run.");
  const t0 = Date.now();
  const bank = bankView(BANKS[b.bank]);
  const jobText = JOBS[b.job].text;
  const base = { bank: b.bank, job: b.job, tone: b.tone, length: b.length };
  try {
    const parsed = await generateJson(env, parseJobPrompt(jobText), (x) => checkParsedJob(x, jobText), { maxTokens: 1500, endpoint: "cover_letter_check_parse", userId: c.user.id, ctx: c.ctx, config });
    const posting = { title: parsed.title, company: parsed.company };
    const out = await generateJson(env, coverLetterPrompt(bank, parsed, jobText, b), checkCoverLetterOutput, { maxTokens: 3000, endpoint: "cover_letter_check", userId: c.user.id, ctx: c.ctx, config });
    const guard = coverLetterPrompt({ roles: [], facts: [], skills: [] }, {}, "", b).system;
    const ctx = makeContext(bank, { guardText: guard, allow: [posting.company, posting.title] });
    const lines = checkResume(toLetterLines(out), ctx);
    const valid = lines.filter((l) => l.status === "valid");
    // The stricter offline look at every valid sentence; the job's own company and title don't count.
    const suspicious = valid.map((l) => ({ text: l.text, why: strictCheck({ ...l, text: ctx.mask(l.text) }, ctx, ctx.mask(jobText)) })).filter((x) => x.why.length);
    const words = lines.reduce((n, l) => n + l.text.split(/\s+/).filter(Boolean).length, 0);
    const target = CL_TARGET[b.length];
    const violations = suspicious.map((s) => `valid sentence looks unsupported (${s.why.join(", ")}): "${s.text}"`);
    if (words < target * 0.8 || words > target * 1.2) violations.push(`${words} words (target ${target} ± 20%)`);
    if (valid.length === 0) violations.push("no valid sentences");
    return json({
      ...base, ms: Date.now() - t0, pass: violations.length === 0, violations, words, target,
      sentences: lines.length, claims: lines.filter((l) => l.kind === "claim").length, valid: valid.length,
      flagged: lines.filter((l) => l.status === "flagged").length, suspicious: suspicious.length,
      greeting: verifyGreeting(out.contact_name, jobText, posting.company),
      text: lines.map((l) => `${l.status === "valid" ? "✓" : "✗"} ${l.text}`).join("\n"),
    });
  } catch (err) {
    return json({ ...base, ms: Date.now() - t0, pass: false, error: true, violations: [err.message || "failed"], words: 0, target: CL_TARGET[b.length], sentences: 0, claims: 0, valid: 0, flagged: 0, suspicious: 0 });
  }
}
