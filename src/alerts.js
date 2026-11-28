// Daily AI usage alerts: one email per UTC day per alert kind, race-safe.

import { aiUsageToday, utcDay } from "./events.js";
import { sendEmail, emailConfigured } from "./email.js";

/**
 * Check today's usage and, if a threshold was crossed, email the admin once.
 *   - "quota":  neurons ≥ quota_alert_pct% of ai_daily_quota_neurons
 *   - "cost":   billed SGD ≥ daily_cost_alert_sgd (only on a paid plan)
 * Returns the list of alert kinds sent by this call (usually empty).
 */
export async function maybeSendAlerts(env, config, now = Date.now()) {
  const usage = await aiUsageToday(env, now);
  const due = [];
  if (config.ai_daily_quota_neurons > 0 && usage.neurons >= (config.quota_alert_pct / 100) * config.ai_daily_quota_neurons) due.push("quota");
  if (config.provider_plan === "paid" && usage.billed_cost_sgd >= config.daily_cost_alert_sgd) due.push("cost");
  const sent = [];
  for (const kind of due) {
    // Only the request whose INSERT succeeds sends the email.
    const res = await env.DB.prepare("INSERT OR IGNORE INTO alerts_sent (kind, day, sent_at) VALUES (?, ?, ?)")
      .bind(kind, utcDay(now), new Date(now).toISOString()).run();
    if (!res.meta || res.meta.changes !== 1) continue;
    sent.push(kind);
    const to = env.ADMIN_ALERT_EMAIL;
    if (!to || !emailConfigured(env)) { console.log(`[alert] ${kind} threshold reached (no ADMIN_ALERT_EMAIL / email not configured)`); continue; }
    const pct = config.ai_daily_quota_neurons ? Math.round((100 * usage.neurons) / config.ai_daily_quota_neurons) : 0;
    const lines = [
      kind === "quota"
        ? `Today's AI usage has reached ${pct}% of the daily allowance (${Math.round(usage.neurons)} of ${config.ai_daily_quota_neurons} Neurons).`
        : `Today's AI spend has reached SGD ${usage.billed_cost_sgd.toFixed(2)} (alert at SGD ${config.daily_cost_alert_sgd}).`,
      `AI calls today: ${usage.calls}. Tokens in/out: ${usage.input_tokens}/${usage.output_tokens}. Estimated list-price cost: SGD ${Number(usage.est_cost_sgd).toFixed(2)}.`,
      "The allowance resets at 00:00 UTC (08:00 Singapore). Pause AI features from the admin page if needed.",
    ];
    try {
      await sendEmail(env, { to, subject: `Backed by Facts: AI ${kind === "quota" ? "usage" : "spend"} alert`, text: lines.join("\n\n"), html: lines.map((l) => `<p>${l}</p>`).join("") });
    } catch (err) {
      console.log("[alert] email failed", err && err.message);
    }
  }
  return sent;
}
