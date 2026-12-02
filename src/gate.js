// The gate every AI request passes through, in this order:
//   1. verified email          → 403 email_unverified
//   2. kill switch             → 503 ai_paused
//   3. per-user / per-IP rate  → 429 rate_limited   (exact rolling 60 s window)
//   4. site-wide daily quota   → 429 ai_busy_today
//   5. per-user daily cap      → 429 daily_limit    (counted; refunded if the AI call fails)
// Nothing here calls the AI, so a blocked request costs nothing.

import { ApiError } from "./http.js";
import { getConfig } from "./config.js";
import { logEvent, aiUsageToday } from "./events.js";
import { consumeQuota, refundQuota } from "./db.js";

const WINDOW_MS = 60_000;

async function sha256(value) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export const ipHash = (env, request) =>
  sha256(`${env.IP_HASH_SALT || "bbf-ip"}:${request.headers.get("cf-connecting-ip") || "unknown"}`);

async function countRecent(env, key, now) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM ai_requests WHERE key = ? AND at > ?").bind(key, now - WINDOW_MS).first();
  return row.n;
}

/**
 * Run `fn` (the AI work) behind all the guards. `kind` is "tailor", "cover_letter" or "ai".
 * Returns whatever `fn` returns.
 */
export async function aiGate(c, kind, endpoint, fn, now = Date.now()) {
  const { env, request, user, ctx } = c;
  const block = (status, code, message, event, props) => {
    if (event) logEvent(env, ctx, user.id, event, { endpoint, ...props });
    throw new ApiError(status, code, message);
  };

  // 1. verified email
  const acct = await env.DB.prepare("SELECT email_verified, plan FROM users WHERE id = ?").bind(user.id).first();
  if (!acct || !acct.email_verified) block(403, "email_unverified", "Please verify your email first.");

  const config = await getConfig(env, now);

  // 2. kill switch
  if (!config.generation_enabled) {
    block(503, "ai_paused", "AI features are paused for maintenance. Your facts are safe — please try again later.", "kill_switch_blocked", {});
  }

  // 3. rate limits (per user, per IP); blocked requests are not counted
  const userKey = `u:${user.id}`;
  const ipKey = `ip:${await ipHash(env, request)}`;
  const [byUser, byIp] = await Promise.all([countRecent(env, userKey, now), countRecent(env, ipKey, now)]);
  if (byUser >= config.rate_limit_user_per_min) {
    block(429, "rate_limited", "You're going a bit fast — wait a minute and try again.", "rate_limited", { scope: "user", limit: config.rate_limit_user_per_min });
  }
  if (byIp >= config.rate_limit_ip_per_min) {
    block(429, "rate_limited", "Too many requests from your network — wait a minute and try again.", "rate_limited", { scope: "ip", limit: config.rate_limit_ip_per_min });
  }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO ai_requests (key, at) VALUES (?, ?)").bind(userKey, now),
    env.DB.prepare("INSERT INTO ai_requests (key, at) VALUES (?, ?)").bind(ipKey, now),
  ]);

  // 4. site-wide daily allowance (stop before the provider does)
  if (config.ai_daily_quota_neurons > 0) {
    const usage = await aiUsageToday(env, now);
    if (usage.neurons >= config.ai_daily_quota_neurons) {
      block(429, "ai_busy_today", "We've hit today's AI limit. Please try again tomorrow (it resets at 8am Singapore time).", "provider_quota_hit", { scope: "site" });
    }
  }

  // 5. per-user daily cap (from plan_limits; refunded if the AI call fails)
  const limits = config.plan_limits[acct.plan] || config.plan_limits.free;
  const max = kind === "tailor" ? limits.tailor_per_day
    : kind === "cover_letter" ? (limits.cover_letter_per_day ?? 5) // Phase 4 (D2): its own allowance
    : limits.ai_per_day;
  await consumeQuota(env.DB, user.id, kind, max);
  try {
    return await fn(config);
  } catch (err) {
    await refundQuota(env.DB, user.id, kind);
    throw err;
  }
}
