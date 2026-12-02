// App analytics events → Google Analytics 4, sent from our server with GA4's
// Measurement Protocol (public-site spec R4.3, AT-P.6). The app page itself
// loads no Google code.
//
// Sent only when ALL of these hold:
//   - the event name is one of ALLOWED_EVENTS (names only, no parameters
//     except GA's technical engagement_time_msec);
//   - the visitor hasn't declined analytics (cookie bbf_consent is not "denied");
//   - they have GA's own first-party _ga cookie. Google only sets it where
//     analytics is allowed for that visitor: by default outside Europe, and in
//     the EEA/UK/Switzerland only after they accept. So no _ga = no event, and
//     we never create ids ourselves;
//   - GA_MEASUREMENT_ID and the GA_API_SECRET secret are configured.
// Never sent: facts, resume text, job ads, names, emails, user or resume ids.
// Fire-and-forget: a failure never affects the user's request.

import { sha256, SESSION_COOKIE } from "./auth.js";

export const ALLOWED_EVENTS = ["sign_up", "login", "import_completed", "resume_created", "resume_downloaded", "cover_letter_created"];
const MP_URL = "https://www.google-analytics.com/mp/collect";

function cookieMap(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/** GA's client id from the _ga cookie ("GA1.1.123.456" → "123.456"), unless the visitor declined. */
export function consentedClientId(request) {
  const c = cookieMap(request.headers.get("cookie"));
  if (c.bbf_consent === "denied") return null;
  const m = /^GA\d+\.\d+\.(\d+\.\d+)$/.exec(c._ga || "");
  return m ? m[1] : null;
}

/** Send one allowed event. Returns the pending promise (already handed to ctx.waitUntil when given). */
export function sendAppEvent(env, request, ctx, name, fetchImpl = fetch) {
  if (!ALLOWED_EVENTS.includes(name)) return Promise.resolve(false);
  if (!env.GA_MEASUREMENT_ID || !env.GA_API_SECRET) return Promise.resolve(false);
  const clientId = consentedClientId(request);
  if (!clientId) return Promise.resolve(false);
  const url = `${MP_URL}?measurement_id=${encodeURIComponent(env.GA_MEASUREMENT_ID)}&api_secret=${encodeURIComponent(env.GA_API_SECRET)}`;
  const body = JSON.stringify({ client_id: clientId, events: [{ name, params: { engagement_time_msec: 1 } }] });
  const p = Promise.resolve()
    .then(() => fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body }))
    .then((r) => r && r.ok !== false)
    .catch((err) => { console.log("[analytics] send failed", err && err.message); return false; });
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(p);
  return p;
}

/**
 * After a successful sign-in response: "sign_up" if the account was created
 * by this sign-in, else "login". Reads the new session from the response.
 */
export async function sendAuthEvent(env, request, ctx, response, fetchImpl = fetch) {
  try {
    if (!consentedClientId(request)) return false;
    const set = response.headers.get("set-cookie") || "";
    const m = new RegExp(`(?:^|[,\\s])${SESSION_COOKIE}=([0-9a-f]{64})`).exec(set);
    if (!m) return false;
    const row = await env.DB.prepare("SELECT u.created_at, u.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?")
      .bind(await sha256(m[1])).first();
    if (!row) return false;
    return sendAppEvent(env, request, ctx, row.created_at === row.last_seen_at ? "sign_up" : "login", fetchImpl);
  } catch (err) {
    console.log("[analytics] auth event failed", err && err.message);
    return false;
  }
}
