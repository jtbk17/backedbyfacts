// Feedback (minimal Phase 0 version; the full hub is Phase 5).
// POST /api/feedback works signed in or out (AT-0.9).
//   - honeypot field "website": if filled, pretend success and store nothing
//   - signed-out: max 3 per hour per IP (hashed); signed-in: max 10 per hour
//   - page_url keeps only path + hash route, never query strings (no tokens)

import { ApiError, bad, json } from "./http.js";
import { getUser } from "./auth.js";
import { ipHash } from "./gate.js";
import { logEvent } from "./events.js";

export const FEEDBACK_TYPES = ["bug", "feature_request", "wrong_content", "other"];

/** "/#/bank?x=1" or "https://backedbyfacts.com/#/email-login?token=…" → "/#/bank" / "/#/email-login". */
export function cleanPageUrl(raw, origin) {
  if (typeof raw !== "string" || !raw) return null;
  let u;
  try { u = new URL(raw, origin); } catch { return null; }
  if (u.origin !== origin) return null;
  const hashRoute = u.hash.split("?")[0].slice(0, 100);
  return (u.pathname + hashRoute).slice(0, 200);
}

export async function submitFeedback(c) {
  const { env, request, url, body, ctx } = c;
  const b = body && typeof body === "object" ? body : {};
  if (typeof b.website === "string" && b.website.trim()) return json({ ok: true }); // bot

  const type = FEEDBACK_TYPES.includes(b.type) ? b.type : null;
  if (!type) throw bad("Choose a feedback type", "type");
  const message = typeof b.message === "string" ? b.message.trim() : "";
  if (!message) throw bad("Write a message", "message");
  if (message.length > 2000) throw bad("Message must be 2,000 characters or fewer", "message");

  const user = await getUser(env, request);
  const ip = await ipHash(env, request);
  const hourAgo = new Date(Date.now() - 36e5).toISOString();
  const recent = user
    ? (await env.DB.prepare("SELECT COUNT(*) AS n FROM feedback WHERE user_id = ? AND created_at > ?").bind(user.id, hourAgo).first()).n
    : (await env.DB.prepare("SELECT COUNT(*) AS n FROM feedback WHERE user_id IS NULL AND ip_hash = ? AND created_at > ?").bind(ip, hourAgo).first()).n;
  if (recent >= (user ? 10 : 3)) {
    throw new ApiError(429, "too_many_feedback", "Thanks — you've sent a lot of feedback this hour. Please try again later.");
  }

  await env.DB.prepare(
    "INSERT INTO feedback (user_id, type, message, page_url, user_agent, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    user ? user.id : null, type, message,
    cleanPageUrl(b.page_url, url.origin),
    (request.headers.get("user-agent") || "").slice(0, 300) || null,
    ip, new Date().toISOString(),
  ).run();
  logEvent(env, ctx, user ? user.id : null, "feedback_submitted", { type });
  return json({ ok: true });
}
