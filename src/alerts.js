// AI usage alerts, race-safe: each kind is sent at most once per period
// (alerts_sent primary key = kind + period). Daily kinds use the UTC day
// (YYYY-MM-DD); the Claude budget kinds use the UTC month (YYYY-MM).

import { aiUsageToday, utcDay, utcDayStart, utcMonth, anthropicSpendThisMonth } from "./events.js";
import { sendEmail, emailConfigured } from "./email.js";

const money = (n) => Number(n || 0).toFixed(2);

/**
 * Check usage and, if a threshold was crossed, email the admin once.
 *   - "quota":      Workers AI Neurons ≥ quota_alert_pct% of the daily allowance
 *   - "cost":       billed SGD today ≥ daily_cost_alert_sgd
 *   - "budget_80":  Claude spend this month ≥ quota_alert_pct% of monthly_budget_usd
 *   - "budget_100": Claude budget used up → the site is now on the free AI
 *   - "claude_problem": Claude rejected the key or billing today (needs a fix)
 * Returns the list of alert kinds sent by this call (usually empty).
 */
export async function maybeSendAlerts(env, config, now = Date.now()) {
  const usage = await aiUsageToday(env, now);
  const due = []; // [kind, period, lines]
  const pct = config.ai_daily_quota_neurons ? Math.round((100 * usage.neurons) / config.ai_daily_quota_neurons) : 0;
  const summary = `AI calls today: ${usage.calls}. Tokens in/out: ${usage.input_tokens}/${usage.output_tokens}. Estimated list-price cost today: SGD ${money(usage.est_cost_sgd)}.`;

  if (config.ai_daily_quota_neurons > 0 && usage.neurons >= (config.quota_alert_pct / 100) * config.ai_daily_quota_neurons) {
    due.push(["quota", utcDay(now), "usage", [
      `Today's free Cloudflare AI usage has reached ${pct}% of the daily allowance (${Math.round(usage.neurons)} of ${config.ai_daily_quota_neurons} Neurons).`,
      summary, "The allowance resets at 00:00 UTC (08:00 Singapore). Pause AI features from the admin page if needed."]]);
  }
  if (usage.billed_cost_sgd > 0 && usage.billed_cost_sgd >= config.daily_cost_alert_sgd) {
    due.push(["cost", utcDay(now), "spend", [
      `Today's AI spend has reached SGD ${money(usage.billed_cost_sgd)} (alert at SGD ${config.daily_cost_alert_sgd}).`, summary]]);
  }

  if (config.ai_provider === "anthropic" && config.monthly_budget_usd > 0) {
    const spend = await anthropicSpendThisMonth(env, now);
    const budget = config.monthly_budget_usd;
    const month = utcMonth(now);
    if (spend.usd >= budget) {
      due.push(["budget_100", month, "Claude budget used up", [
        `Claude spending this month has reached US$${money(spend.usd)}, the US$${money(budget)} monthly budget.`,
        "The site has switched to the free Cloudflare AI until the 1st of next month (UTC). Nothing is broken; answers may be a little lower quality.",
        "To keep using Claude, raise monthly_budget_usd on the admin page (and the spend limit in the Anthropic console)."]]);
    } else if (spend.usd >= (config.quota_alert_pct / 100) * budget) {
      due.push(["budget_80", month, "Claude budget at " + config.quota_alert_pct + "%", [
        `Claude spending this month is US$${money(spend.usd)} of the US$${money(budget)} budget (${spend.calls} calls).`,
        "When it reaches the budget, the site automatically switches to the free Cloudflare AI for the rest of the month."]]);
    }
    const problems = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM events WHERE name = 'provider_fallback' AND created_at >= ?
         AND json_extract(properties, '$.reason') IN ('auth', 'bad_request')`,
    ).bind(utcDayStart(now)).first();
    if (problems.n > 0) {
      due.push(["claude_problem", utcDay(now), "Claude needs attention", [
        `Claude rejected ${problems.n} request(s) today because of the API key or billing (for example, no credit left or the Anthropic spend limit was reached).`,
        "The site is answering with the free Cloudflare AI meanwhile. Check the key and billing at console.anthropic.com."]]);
    }
  }

  const sent = [];
  for (const [kind, period, label, lines] of due) {
    // Only the request whose INSERT succeeds sends the email.
    const res = await env.DB.prepare("INSERT OR IGNORE INTO alerts_sent (kind, day, sent_at) VALUES (?, ?, ?)")
      .bind(kind, period, new Date(now).toISOString()).run();
    if (!res.meta || res.meta.changes !== 1) continue;
    sent.push(kind);
    const to = env.ADMIN_ALERT_EMAIL;
    if (!to || !emailConfigured(env)) { console.log(`[alert] ${kind} (no ADMIN_ALERT_EMAIL / email not configured)`); continue; }
    try {
      await sendEmail(env, { to, subject: `Backed by Facts: AI ${label} alert`, text: lines.join("\n\n"), html: lines.map((l) => `<p>${l}</p>`).join("") });
    } catch (err) {
      console.log("[alert] email failed", err && err.message);
    }
  }
  return sent;
}
