// Sign-in + cookie sessions.
//
//   GET  /api/auth/google        → redirect to Google (with a random state cookie)
//   GET  /api/auth/callback      → verify state, exchange code, create session
//   POST /api/auth/email         → email me a sign-in link (via Resend)
//   POST /api/auth/email/verify  → exchange the link's token for a session
//   POST /api/auth/dev           → LOCAL ONLY sign-in (DEV_LOGIN=1 and localhost)
//   POST /api/auth/logout        → destroy session
//
// ONE ACCOUNT PER EMAIL: whichever way someone signs in, the account is found
// by their verified, lowercased email address — so Google and email links
// reach the same account (and the same data / future paid plan).
//
// Sessions: random 256-bit token in an HttpOnly cookie; only its SHA-256
// hash is stored in D1. 7-day expiry.

import { ApiError, bad, json } from "./http.js";
import { sendEmail, emailConfigured } from "./email.js";
import { logEvent } from "./events.js";

export const SESSION_COOKIE = "rt_session";
const STATE_COOKIE = "rt_oauth_state";
const SESSION_DAYS = 7; // logins expire after a week

const LINK_MINUTES = 15;
const LINK_LIMITS = { perEmailPerHour: 5, perIpPerHour: 20, perDay: 90 }; // Resend free tier: 100/day

function randomToken() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export async function sha256(value) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function cookies(request) {
  const out = {};
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

const cookie = (name, value, maxAge, path = "/") =>
  `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

const isLocal = (url) => ["localhost", "127.0.0.1"].includes(url.hostname);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const normalizeEmail = (e) => String(e || "").trim().toLowerCase();

export function authOptions(env, url) {
  const dev = env.DEV_LOGIN === "1" && isLocal(url);
  return {
    google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    email: emailConfigured(env) || dev, // locally, links are shown on screen instead of emailed
    dev,
  };
}

// ---------------------------------------------------------------- who may use the app
//
// ALLOWED_EMAILS: comma-separated emails and/or "@domain.com" entries. When set,
//   only those people can sign in (and someone removed from the list loses
//   access on their next request).
// MAX_USERS: when set, only the first N accounts can be created; existing
//   users keep access.

function allowList(env) {
  return String(env.ALLOWED_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export function emailAllowed(env, email) {
  const list = allowList(env);
  if (list.length === 0) return true;
  const e = normalizeEmail(email);
  return list.some((x) => (x.startsWith("@") ? e.endsWith(x) : e === x));
}

const findUserId = async (env, email) =>
  (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(normalizeEmail(email)).first())?.id || null;

/** Throws if this email may not sign in (invite list) or may not create an account (app full). */
async function admit(env, email) {
  if (!emailAllowed(env, email)) {
    throw new ApiError(403, "not_invited", "This app is invite-only, and your email isn't on the list.");
  }
  if (await findUserId(env, email)) return; // existing users always get in
  const max = parseInt(env.MAX_USERS, 10);
  if (Number.isFinite(max) && max > 0) {
    const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first();
    if (n >= max) throw new ApiError(403, "app_full", "This app is full right now and isn't taking new users.");
  }
}

// ---------------------------------------------------------------- sessions

const isAdminEmail = (env, email) =>
  String(env.ADMIN_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).includes(email);

/** Sign in by verified email: find or create the account, start a session, return the cookie. */
async function signIn(env, rawEmail, method = "unknown") {
  const email = normalizeEmail(rawEmail);
  await admit(env, email);
  const now = new Date().toISOString();
  let userId = await findUserId(env, email);
  // Both sign-in methods prove ownership of the email, so it is verified.
  // Admin status follows ADMIN_EMAILS on every sign-in.
  const admin = isAdminEmail(env, email) ? 1 : 0;
  if (userId) {
    await env.DB.prepare("UPDATE users SET last_seen_at = ?, email_verified = 1, is_admin = ? WHERE id = ?").bind(now, admin, userId).run();
  } else {
    userId = `u_${randomToken().slice(0, 24)}`;
    await env.DB.prepare("INSERT INTO users (id, email, created_at, last_seen_at, email_verified, is_admin) VALUES (?, ?, ?, ?, 1, ?)")
      .bind(userId, email, now, now, admin).run();
  }
  await logEvent(env, null, userId, "signed_in", { method });
  // Housekeeping: drop this user's expired sessions.
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at < ?").bind(userId, now).run();
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sha256(token), userId, expires).run();
  return cookie(SESSION_COOKIE, token, SESSION_DAYS * 86400);
}

/** Returns { id, email } for a valid session, else null. */
export async function getUser(env, request) {
  const token = cookies(request)[SESSION_COOKIE];
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const row = await env.DB.prepare(
    "SELECT s.user_id, s.expires_at, u.email, u.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
  ).bind(await sha256(token)).first();
  if (!row || Date.parse(row.expires_at) <= Date.now()) return null;
  if (!emailAllowed(env, row.email)) return null; // removed from the invite list
  // Record activity (at most once a day) so inactive accounts can be cleaned up.
  if (!row.last_seen_at || Date.now() - Date.parse(row.last_seen_at) > 864e5) {
    await env.DB.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?").bind(new Date().toISOString(), row.user_id).run();
  }
  return { id: row.user_id, email: row.email };
}

export const clearSessionCookie = () => cookie(SESSION_COOKIE, "", 0);

/** "Sign out everywhere": end every session for this user, on all devices. */
export async function logoutAll(env, userId) {
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
}

export async function logout(env, request) {
  const token = cookies(request)[SESSION_COOKIE];
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
}

// ---------------------------------------------------------------- email sign-in links

/**
 * POST /api/auth/email { email }
 * Sends a single-use link valid for 15 minutes. The link points at
 * /app#/email-login?token=… — the token sits in the URL fragment, so it is never
 * sent to servers or leaked via Referer, and email scanners that pre-open
 * links can't use it up (the page must POST it back with JavaScript).
 */
export async function requestEmailLink(env, request, url, body) {
  const opts = authOptions(env, url);
  if (!opts.email) throw new ApiError(503, "email_not_configured", "Email sign-in isn't set up yet.");
  const email = normalizeEmail(body?.email);
  if (!EMAIL_RE.test(email) || email.length > 254) throw bad("Enter a valid email address", "email");

  // Tell people plainly when the app is full (not secret). For the invite
  // list, don't reveal who's on it: answer the same way, but send nothing.
  try {
    await admit(env, email);
  } catch (err) {
    if (err.code === "not_invited") return json({ ok: true }); // same answer, no email sent
    throw err;
  }

  const now = Date.now();
  const hourAgo = new Date(now - 36e5).toISOString();
  const ipHash = await sha256(`ip:${request.headers.get("cf-connecting-ip") || "unknown"}`);
  const count = async (sql, ...args) => (await env.DB.prepare(sql).bind(...args).first()).n;
  const [byEmail, byIp, byDay] = await Promise.all([
    count("SELECT COUNT(*) AS n FROM login_links WHERE email = ? AND created_at > ?", email, hourAgo),
    count("SELECT COUNT(*) AS n FROM login_links WHERE ip_hash = ? AND created_at > ?", ipHash, hourAgo),
    count("SELECT COUNT(*) AS n FROM login_links WHERE created_at > ?", new Date(now - 864e5).toISOString()),
  ]);
  if (byEmail >= LINK_LIMITS.perEmailPerHour || byIp >= LINK_LIMITS.perIpPerHour) {
    throw new ApiError(429, "too_many_links", "Too many sign-in links requested. Please wait an hour and try again.");
  }
  if (byDay >= LINK_LIMITS.perDay) {
    throw new ApiError(429, "email_quota", "Email sign-in is busy today. Please try again tomorrow, or sign in with Google.");
  }

  const token = randomToken();
  await env.DB.prepare("INSERT INTO login_links (token_hash, email, ip_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(await sha256(token), email, ipHash, new Date(now).toISOString(), new Date(now + LINK_MINUTES * 6e4).toISOString()).run();
  const link = `${url.origin}/app#/email-login?token=${token}`;

  // Local development without Resend: show the link instead of emailing it.
  if (!emailConfigured(env) && opts.dev) return json({ ok: true, devLink: link });

  // Deliverability notes (2026-12-03):
  //   from:     noreply@backedbyfacts.com (must be verified in Resend)
  //   reply_to: hello@backedbyfacts.com  (so replies go somewhere useful, not to noreply)
  //   link:     ${url.origin}/app#/email-login?token=... — same domain as the sender
  //   Resend does NOT add link-tracking redirects by default, so the link in the
  //   email is the direct backedbyfacts.com URL. Good for deliverability.
  await sendEmail(env, {
    to: email,
    subject: "Your sign-in link for Backed by Facts",
    headers: { "Reply-To": "Backed by Facts <hello@backedbyfacts.com>" },
    text: [
      "Sign in to Backed by Facts",
      "",
      "Click the link below to sign in. It works once and expires in " + LINK_MINUTES + " minutes.",
      "",
      link,
      "",
      "If you didn't request this, you can ignore this email. Nobody can sign in without clicking the link.",
      "",
      "— Backed by Facts  |  backedbyfacts.com",
    ].join("\n"),
    html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f5f7fa;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" style="max-width:560px;width:100%;background:#fff;border-radius:12px;border:1px solid #e3e8ef;padding:40px 36px">
<tr><td>
<p style="margin:0 0 8px;font-size:22px;font-weight:700;color:#111">Sign in to Backed by Facts</p>
<p style="margin:0 0 28px;font-size:15px;color:#444;line-height:1.5">Click the button below to sign in. The link works once and expires in ${LINK_MINUTES} minutes.</p>
<p style="margin:0 0 28px"><a href="${link}" style="display:inline-block;padding:12px 24px;background:#2357d9;color:#fff;border-radius:8px;text-decoration:none;font-size:15px;font-weight:600">Sign in to Backed by Facts</a></p>
<p style="margin:0 0 20px;font-size:13px;color:#5d6b7b;line-height:1.5">If the button doesn't work, copy and paste this link into your browser:</p>
<p style="margin:0 0 32px;font-size:12px;color:#2357d9;word-break:break-all"><a href="${link}" style="color:#2357d9">${link}</a></p>
<hr style="border:none;border-top:1px solid #e3e8ef;margin:0 0 20px">
<p style="margin:0;font-size:12px;color:#8a96a3;line-height:1.5">If you didn't request this, you can safely ignore this email. Nobody can sign in to your account without clicking the link above.</p>
<p style="margin:8px 0 0;font-size:12px;color:#8a96a3"><a href="https://backedbyfacts.com" style="color:#8a96a3">backedbyfacts.com</a></p>
</td></tr>
</table>
</td></tr></table>
</body></html>`,
  });
  return json({ ok: true });
}

/** POST /api/auth/email/verify { token } → session cookie. */
export async function verifyEmailLink(env, body) {
  const token = typeof body?.token === "string" ? body.token : "";
  const invalid = () => new ApiError(400, "link_invalid", "This sign-in link is invalid, expired, or already used. Request a new one.");
  if (!/^[0-9a-f]{64}$/.test(token)) throw invalid();
  const hash = await sha256(token);
  // Single use: only the first request that flips used 0→1 wins.
  const res = await env.DB.prepare("UPDATE login_links SET used = 1 WHERE token_hash = ? AND used = 0 AND expires_at > ?")
    .bind(hash, new Date().toISOString()).run();
  if (!res.meta || res.meta.changes !== 1) throw invalid();
  const row = await env.DB.prepare("SELECT email FROM login_links WHERE token_hash = ?").bind(hash).first();
  return json({ ok: true }, 200, { "set-cookie": await signIn(env, row.email, "email_link") });
}

// ---------------------------------------------------------------- Google

export function googleStart(env, url) {
  if (!authOptions(env, url).google) throw new ApiError(503, "google_not_configured", "Google sign-in isn't set up yet.");
  const state = randomToken();
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: `${url.origin}/api/auth/callback`,
    response_type: "code",
    scope: "openid email",
    state,
    prompt: "select_account",
  });
  const headers = new Headers({ location: `https://accounts.google.com/o/oauth2/v2/auth?${params}` });
  headers.append("set-cookie", cookie(STATE_COOKIE, state, 600, "/api/auth"));
  return new Response(null, { status: 302, headers });
}

function decodeJwtPayload(jwt) {
  const part = String(jwt).split(".")[1] || "";
  const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
}

export async function googleCallback(env, request, url, fetchImpl = fetch) {
  const fail = (why) => {
    const headers = new Headers({ location: `/app#/signin?error=${encodeURIComponent(why)}` });
    headers.append("set-cookie", cookie(STATE_COOKIE, "", 0, "/api/auth"));
    return new Response(null, { status: 302, headers });
  };
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  if (!state || !code || cookies(request)[STATE_COOKIE] !== state) return fail("Sign-in expired. Please try again.");

  // Exchange the code directly with Google over TLS. Per Google's docs, an ID
  // token received this way can be trusted without verifying its signature;
  // we still check audience, issuer, expiry and verified email.
  const res = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${url.origin}/api/auth/callback`,
      grant_type: "authorization_code",
    }),
  });
  if (!res.ok) return fail("Google sign-in failed. Please try again.");
  let claims;
  try { claims = decodeJwtPayload((await res.json()).id_token); } catch { return fail("Google sign-in failed."); }
  const okIssuer = ["accounts.google.com", "https://accounts.google.com"].includes(claims.iss);
  if (claims.aud !== env.GOOGLE_CLIENT_ID || !okIssuer || !(claims.exp * 1000 > Date.now()) || claims.email_verified !== true || !claims.email) {
    return fail("Google sign-in could not be verified.");
  }

  let sessionCookie;
  try {
    sessionCookie = await signIn(env, claims.email, "google");
  } catch (err) {
    if (err instanceof ApiError) return fail(err.message); // not invited / app full
    throw err;
  }
  const headers = new Headers({ location: "/app" });
  headers.append("set-cookie", sessionCookie);
  headers.append("set-cookie", cookie(STATE_COOKIE, "", 0, "/api/auth"));
  return new Response(null, { status: 302, headers });
}

// ---------------------------------------------------------------- dev login

export async function devLogin(env, url, body) {
  if (!authOptions(env, url).dev) throw new ApiError(404, "not_found", "Not found");
  const email = normalizeEmail(body?.email);
  if (!EMAIL_RE.test(email)) throw bad("Enter an email address", "email");
  return json({ ok: true }, 200, { "set-cookie": await signIn(env, email, "dev") });
}
