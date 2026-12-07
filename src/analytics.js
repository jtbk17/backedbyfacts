// App analytics events → Google Analytics 4, sent from our server with GA4's
// Measurement Protocol (public-site spec R4.3, AT-P.6; owner brief 2026-12-03).
// The app page itself loads no Google code. Full event list: docs/analytics/README.md
//
// Sent only when ALL of these hold:
//   - the event name is in EVENTS, and every parameter is one of that event's
//     allowed parameters with an allowed value (enums, buckets, whole numbers,
//     known app routes). Anything else is dropped, never sent;
//   - the visitor's current consent is "granted": they haven't declined (cookie
//     bbf_consent is not "denied"), and if they're in the EEA, UK or Switzerland
//     (Cloudflare's country for the request) they have accepted (bbf_consent is
//     "granted"). Otherwise nothing is sent and the GA cookies aren't read;
//   - they have GA's own first-party _ga cookie (Google only sets it where
//     analytics is allowed). We never create ids ourselves;
//   - GA_MEASUREMENT_ID and the GA_API_SECRET secret are configured (server only).
// Every event carries engagement_time_msec, and session_id from GA's _ga_<ID>
// cookie when present, so it joins the visitor's web session and keeps its source.
// Staff devices (cookie bbf_internal=1) are sent as traffic_type "internal".
// Never sent: facts, resume text, job ads, names, emails, user or resume ids.
// Fire-and-forget: a failure never affects the user's request.

import { sha256, SESSION_COOKIE } from "./auth.js";

const MP_URL = "https://www.google-analytics.com/mp/collect";
export const MP_DEBUG_URL = "https://www.google-analytics.com/debug/mp/collect";

// The EEA, UK and Switzerland: opt-in regions (the same list as public/site.js).
export const OPT_IN_REGIONS = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU",
  "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  "IS", "LI", "NO", "GB", "CH"];

const oneOf = (...vals) => (v) => (vals.includes(v) ? v : undefined);
const wholeMs = (v) => (Number.isInteger(v) && v >= 0 && v < 3_600_000 ? v : undefined);
/** App screens, as their route name only (ids are never sent). */
export const APP_ROUTES = ["signin", "onboarding", "review", "bank", "interview", "tailor", "resume", "tracker",
  "cover-letter", "account", "admin", "email-login", "outcome", "unsubscribe"];

/** Event → its allowed parameters and how each value is checked. */
export const EVENTS = {
  sign_up: { method: oneOf("email_link", "google", "dev") },
  login: { method: oneOf("email_link", "google", "dev") },
  resume_started: { source: oneOf("upload", "paste", "scratch") },
  jd_added: { jd_source: oneOf("paste", "url") },
  tailor_started: {},
  tailor_completed: { duration_ms: wholeMs, match_score_bucket: oneOf("0-39", "40-69", "70-100", "none") },
  resume_downloaded: { format: oneOf("pdf", "docx") },
  cover_letter_created: {},
  ats_check_completed: { score_bucket: oneOf("0-39", "40-69", "70-100"), mode: oneOf("paste", "file"), job_ad: (v) => (typeof v === "boolean" ? v : undefined) },
  file_download: { format: oneOf("pdf", "docx") },
  // Built by sendAppPageView from APP_ROUTES only; anything else is dropped.
  page_view: {
    page_location: (v) => (/^https?:\/\/[a-z0-9.:-]+\/app#\/([a-z-]+)$/i.test(String(v)) && APP_ROUTES.includes(String(v).split("#/")[1]) ? v : undefined),
    page_title: (v) => (/^\/app#\/([a-z-]+)$/.test(String(v)) && APP_ROUTES.includes(String(v).slice(6)) ? v : undefined),
  },
};
export const ALLOWED_EVENTS = Object.keys(EVENTS);

/** A job match score (0–100 or null) → the bucket sent to GA4. */
export const scoreBucket = (score) => (score === null || score === undefined ? "none" : score < 40 ? "0-39" : score < 70 ? "40-69" : "70-100");

function cookieMap(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/**
 * True when analytics consent is currently granted for this visitor:
 * not declined, and accepted if they're in an opt-in region.
 */
export function consentGranted(request) {
  const consent = cookieMap(request.headers.get("cookie")).bbf_consent;
  if (consent === "denied") return false;
  const country = request.cf && request.cf.country;
  if (country && OPT_IN_REGIONS.includes(String(country).toUpperCase())) return consent === "granted";
  return true;
}

/** GA's client id from the _ga cookie ("GA1.1.123.456" → "123.456"), only with consent. */
export function consentedClientId(request) {
  if (!consentGranted(request)) return null;
  const m = /^GA\d+\.\d+\.(\d+\.\d+)$/.exec(cookieMap(request.headers.get("cookie"))._ga || "");
  return m ? m[1] : null;
}

/**
 * GA's session id for this property from its _ga_<ID> cookie, e.g.
 * "GS1.1.1700000123.3.1..." (older) or "GS2.1.s1700000123$o3$g1..." (newer). Null if absent.
 */
export function gaSessionId(request, measurementId) {
  const name = `_ga_${String(measurementId || "").replace(/^G-/, "")}`;
  const v = cookieMap(request.headers.get("cookie"))[name] || "";
  const m = /^GS1\.\d+\.(\d{6,12})\./.exec(v) || /^GS2\.\d+\.s(\d{6,12})\$/.exec(v);
  return m ? m[1] : null;
}

const isInternal = (request) => cookieMap(request.headers.get("cookie")).bbf_internal === "1";
// A browser marked with /?bbf_debug=on (cookie bbf_debug=1, one day) sends debug_mode, so
// its events show in GA4 DebugView. Never set for anyone else.
const isDebug = (request) => cookieMap(request.headers.get("cookie")).bbf_debug === "1";

/** Keep only the event's allowed parameters with allowed values. */
export function cleanParams(name, params = {}) {
  const spec = EVENTS[name] || {};
  const out = {};
  for (const [k, check] of Object.entries(spec)) {
    const v = check(params[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** The full Measurement Protocol body for one event (also used by scripts/validate-mp.mjs). */
export function mpBody(clientId, name, params, { sessionId = null, internal = false, debug = false } = {}) {
  const p = { ...cleanParams(name, params), engagement_time_msec: 1 };
  if (sessionId) p.session_id = sessionId;
  if (internal) p.traffic_type = "internal";
  if (debug) p.debug_mode = 1;
  return { client_id: clientId, events: [{ name, params: p }] };
}

/**
 * Send one allowed event with its (checked) parameters. Returns the pending
 * promise (already handed to ctx.waitUntil when given).
 * GA_DEBUG_LOG=1 logs each event (name and params; never personal data).
 * GA_MP_DEBUG=1 sends to GA's validation endpoint instead and logs its verdict.
 */
export function sendAppEvent(env, request, ctx, name, params = {}, fetchImpl = fetch) {
  if (!EVENTS[name]) return Promise.resolve(false);
  if (!env.GA_MEASUREMENT_ID || !env.GA_API_SECRET) return Promise.resolve(false);
  const clientId = consentedClientId(request);
  if (!clientId) return Promise.resolve(false);
  const body = mpBody(clientId, name, params, { sessionId: gaSessionId(request, env.GA_MEASUREMENT_ID), internal: isInternal(request), debug: isDebug(request) });
  if (env.GA_DEBUG_LOG === "1") console.log("[ga4]", name, JSON.stringify(body.events[0].params));
  const debug = env.GA_MP_DEBUG === "1";
  const url = `${debug ? MP_DEBUG_URL : MP_URL}?measurement_id=${encodeURIComponent(env.GA_MEASUREMENT_ID)}&api_secret=${encodeURIComponent(env.GA_API_SECRET)}`;
  const p = Promise.resolve()
    .then(() => fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }))
    .then(async (r) => {
      if (debug && r && typeof r.json === "function") console.log("[ga4 debug]", name, JSON.stringify((await r.json()).validationMessages || []));
      return r && r.ok !== false;
    })
    .catch((err) => { console.log("[analytics] send failed", err && err.message); return false; });
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(p);
  return p;
}

/** page_view for an app screen: only a known route name, never ids or query strings. */
export function sendAppPageView(env, request, ctx, route, fetchImpl = fetch) {
  const r = String(route || "");
  if (!APP_ROUTES.includes(r)) return Promise.resolve(false);
  const origin = new URL(request.url).origin;
  return sendAppEvent(env, request, ctx, "page_view", { page_location: `${origin}/app#/${r}`, page_title: `/app#/${r}` }, fetchImpl);
}

/**
 * After a successful sign-in response: "sign_up" if the account was created
 * by this sign-in, else "login", with the sign-in method. Reads the new session from the response.
 */
export async function sendAuthEvent(env, request, ctx, response, method, fetchImpl = fetch) {
  try {
    if (!consentedClientId(request)) return false;
    const set = response.headers.get("set-cookie") || "";
    const m = new RegExp(`(?:^|[,\\s])${SESSION_COOKIE}=([0-9a-f]{64})`).exec(set);
    if (!m) return false;
    const row = await env.DB.prepare("SELECT u.created_at, u.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?")
      .bind(await sha256(m[1])).first();
    if (!row) return false;
    return sendAppEvent(env, request, ctx, row.created_at === row.last_seen_at ? "sign_up" : "login", { method }, fetchImpl);
  } catch (err) {
    console.log("[analytics] auth event failed", err && err.message);
    return false;
  }
}
