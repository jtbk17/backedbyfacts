// Resume Tailor — Cloudflare Worker entry.
//
// Non-/api paths → static files from public/ (with security headers).
// /api/*        → JSON API. Everything except /api/auth/* needs a session.

import { ApiError, bad, json, errorResponse, text } from "./http.js";
import * as db from "./db.js";
import { authOptions, getUser, logout, logoutAll, googleStart, googleCallback, devLogin, clearSessionCookie, requestEmailLink, verifyEmailLink } from "./auth.js";
import { generateJson } from "./ai.js";
import {
  extractionPrompt, checkExtraction, isLinkedInExport, questionsPrompt, checkQuestions,
  factPrompt, checkFact,
} from "./prompts.js";
import { unsourcedNumbers } from "../public/shared/numbers.js";
import { redactContacts, restoreContacts } from "./redact.js";
import { runCleanup } from "./cleanup.js";
import { aiGate } from "./gate.js";
import { getConfig } from "./config.js";
import { logEvent } from "./events.js";
import * as admin from "./admin.js";
import { submitFeedback } from "./feedback.js";
import { validateImport } from "./import-validate.js";
import * as fb from "./factbank.js";
import * as tl from "./tailoring.js";
import * as store from "./resumes.js";
import * as cl from "./cover-letters.js";
import { readJobLink } from "./joblink.js";
import { sendAppEvent, sendAuthEvent, sendAppPageView, scoreBucket } from "./analytics.js";
import * as apps from "./applications.js";
import { runOutcomePrompts, answerByToken, unsubscribeByToken, setEmailReminders } from "./outcomes.js";
import { splitTitle } from "../public/shared/quality.js";

const MAX_RESUME = 30000;
const MAX_NOTE = 2000;
const MAX_ANSWER = 500;

const limit = (env, key, fallback) => {
  const n = parseInt(env[key], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

// Content-Security-Policy: scripts/styles only from this origin, so even a
// rendering bug can't execute injected model text.
const COMMON_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};
// API routes — no content served, so nothing is allowed.
const API_CSP = "default-src 'none'; frame-ancestors 'none'";
// GA4 (Measurement Protocol events come from the server, not the browser; gtag
// is loaded for the _ga cookie and consent signal — no second config call).
const GA_HOSTS = "https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com";
// Cloudflare Web Analytics: cookie-free visitor counter on public pages only.
const CF_ANALYTICS_SCRIPT = "https://static.cloudflareinsights.com";
const CF_ANALYTICS_BEACON = "https://cloudflareinsights.com";
// /app: same GA allowlist as public pages so site.js can load gtag and set the
// _ga cookie (required for server-side Measurement Protocol events). Cloudflare
// Analytics is not needed on the app page so it stays out.
const APP_CSP =
  `default-src 'self'; script-src 'self' https://www.googletagmanager.com; style-src 'self'; img-src 'self' data: ${GA_HOSTS}; connect-src 'self' ${GA_HOSTS}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`;
// Public website pages (marketing, blog, guides) — also allows Cloudflare Analytics.
const PUBLIC_CSP =
  `default-src 'self'; script-src 'self' https://www.googletagmanager.com ${CF_ANALYTICS_SCRIPT}; style-src 'self'; img-src 'self' data: ${GA_HOSTS}; connect-src 'self' ${GA_HOSTS} ${CF_ANALYTICS_BEACON}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`;
// /admin: Decap CMS loaded from CDN; needs GitHub API access to read/write content.
const ADMIN_CMS_CONFIG = `\
backend:
  name: github
  repo: jtbk17/backedbyfacts
  branch: main
  base_url: https://backedbyfacts.com
  auth_endpoint: /admin/oauth/auth

media_folder: public/img/blog
public_folder: /img/blog

collections:
  - name: blog
    label: Blog posts
    folder: content/blog
    create: true
    slug: "{{slug}}"
    fields:
      - {label: Title, name: title, widget: string}
      - {label: Meta description, name: description, widget: string}
      - {label: "Page heading (H1)", name: h1, widget: string, required: false, hint: "Leave blank to use the Title"}
      - {label: Lead paragraph, name: lead, widget: string, required: false}
      - {label: Publish date, name: date, widget: datetime, type: date, format: "YYYY-MM-DD"}
      - {label: Updated date, name: updated, widget: datetime, type: date, format: "YYYY-MM-DD", required: false}
      - {label: Author, name: author, widget: string, default: "Backed by Facts"}
      - {label: "Tags (comma-separated)", name: tags, widget: string, required: false, hint: "e.g. Resume writing, ATS, Fresh graduates"}
      - {label: CTA text, name: cta, widget: string, required: false}
      - {label: CTA link text, name: cta_link, widget: string, required: false}
      - {label: Body, name: body, widget: markdown}
  - name: pages
    label: Pages
    folder: content/pages
    create: true
    slug: "{{slug}}"
    fields:
      - {label: Title, name: title, widget: string}
      - {label: Meta description, name: description, widget: string}
      - {label: "Page heading (H1)", name: h1, widget: string, required: false, hint: "Leave blank to use the Title"}
      - {label: Lead paragraph, name: lead, widget: string, required: false}
      - {label: URL path, name: path, widget: string, hint: "e.g. /how-it-works"}
      - {label: Parent path, name: parent, widget: string, required: false, hint: "e.g. /resume-examples"}
      - {label: Body, name: body, widget: markdown}
`;
const ADMIN_CSP =
  `default-src 'self'; script-src 'self' https://unpkg.com 'unsafe-inline' 'unsafe-eval'; style-src 'self' https://unpkg.com 'unsafe-inline'; img-src 'self' data: blob: https://*.githubusercontent.com https://unpkg.com; connect-src 'self' https://api.github.com https://uploads.github.com https://objects.githubusercontent.com https://unpkg.com; frame-ancestors 'none'; base-uri 'none'; object-src 'none'`;

function withSecurityHeaders(res, url, csp) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(COMMON_HEADERS)) out.headers.set(k, v);
  out.headers.set("content-security-policy", csp);
  if (url.protocol === "https:") out.headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  return out;
}

// ---------------------------------------------------------------- routes

/** Successful sign-ins also tell GA4 "sign_up" or "login" (only with consent; see analytics.js). */
async function tracked(res, env, request, ctx, method) {
  if (res && res.status < 400) await sendAuthEvent(env, request, ctx, res, method);
  return res;
}

/**
 * resume_started (owner brief 2026-12-03): exactly once per person, on whichever
 * comes first: an import (source upload / paste) or the first fact added by hand
 * (source scratch). The activity log remembers that it happened.
 */
async function resumeStarted(c, source) {
  const done = await c.env.DB.prepare("SELECT 1 FROM events WHERE user_id = ? AND name = 'resume_started' LIMIT 1").bind(c.user.id).first();
  if (done) return;
  await c.env.DB.prepare("INSERT INTO events (user_id, name, properties, created_at) VALUES (?, 'resume_started', ?, ?)")
    .bind(c.user.id, JSON.stringify({ source }), new Date().toISOString()).run();
  sendAppEvent(c.env, c.request, c.ctx, "resume_started", { source });
}
const importSource = (body) => (body && body.source === "upload" ? "upload" : "paste");

// ---------------------------------------------------------------- CMS OAuth (GitHub backend for Decap CMS at /admin/)

function handleOAuthAuth(url, env) {
  const params = new URLSearchParams({
    client_id: env.GITHUB_OAUTH_CLIENT_ID || "",
    redirect_uri: `${url.origin}/admin/oauth/callback`,
    scope: "repo,user",
    state: crypto.randomUUID(),
  });
  return Response.redirect(`https://github.com/login/oauth/authorize?${params}`, 302);
}

async function handleOAuthCallback(url, env) {
  const code = url.searchParams.get("code");
  if (!code) return new Response("Missing code", { status: 400 });
  let token = null;
  try {
    const r = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ client_id: env.GITHUB_OAUTH_CLIENT_ID, client_secret: env.GITHUB_OAUTH_CLIENT_SECRET, code }),
    });
    const d = await r.json();
    token = d.access_token || null;
  } catch {}
  const payload = token
    ? `success:${JSON.stringify({ token, provider: "github" })}`
    : `error:${JSON.stringify({ message: "Token exchange failed" })}`;
  const msg = `authorization:github:${payload}`;
  // GitHub sets COOP: same-origin, permanently severing window.opener once the popup
  // passes through github.com. Write the token to localStorage instead; the admin
  // page picks it up via a 'storage' event (fires cross-window for same-origin writes).
  // DEBUG: show first 120 chars for 4 s so we can confirm success/error from exchange.
  const html = `<!doctype html><html><body><pre id=d style="font:14px monospace;padding:1em"></pre><script>(function(){
  var m=${JSON.stringify(msg)};
  document.getElementById('d').textContent=m.slice(0,120);
  try{localStorage.setItem('sveltia-cms-auth-token',m);}catch(e){}
  setTimeout(function(){window.close();},4000);
})();<\/script></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "x-robots-tag": "noindex, nofollow",
      "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'",
      "x-content-type-options": "nosniff",
    },
  });
}

const routes = [];
// crossSite: the route may be called from other sites (only the one-click
// unsubscribe that Gmail/Yahoo POST to; it can only turn emails off, for the
// token's owner). Its body is not parsed.
const route = (method, path, handler, { auth = true, crossSite = false } = {}) =>
  routes.push({ method, parts: path.split("/").filter(Boolean), handler, auth, crossSite });

function match(method, pathname) {
  const parts = pathname.split("/").filter(Boolean);
  for (const r of routes) {
    if (r.method !== method || r.parts.length !== parts.length) continue;
    const params = {};
    if (r.parts.every((p, i) => (p.startsWith(":") ? ((params[p.slice(1)] = decodeURIComponent(parts[i])), true) : p === parts[i]))) {
      return { r, params };
    }
  }
  return null;
}

// --- auth (public)
route("GET", "/api/auth/options", ({ env, url }) => json(authOptions(env, url)), { auth: false });
route("GET", "/api/auth/google", ({ env, url }) => googleStart(env, url), { auth: false });
route("GET", "/api/auth/callback", async ({ env, request, url, ctx }) => tracked(await googleCallback(env, request, url), env, request, ctx, "google"), { auth: false });
route("POST", "/api/auth/dev", async ({ env, request, url, body, ctx }) => tracked(await devLogin(env, url, body), env, request, ctx, "dev"), { auth: false });
route("POST", "/api/auth/email", ({ env, request, url, body }) => requestEmailLink(env, request, url, body), { auth: false });
route("POST", "/api/auth/email/verify", async ({ env, request, body, ctx }) => tracked(await verifyEmailLink(env, body), env, request, ctx, "email_link"), { auth: false });
// A page view for an app screen (the app is one page with #/ screens). Only the
// screen's name is accepted; GA4 gets it only with consent (see analytics.js).
route("POST", "/api/pv", ({ env, request, body, ctx }) => {
  sendAppPageView(env, request, ctx, body && body.route);
  return json({ ok: true });
}, { auth: false });
route("POST", "/api/auth/logout", ({ env, request }) => logout(env, request), { auth: false });

// --- account
/** The signed-in user's account summary (Account page, nav badges, limits). */
async function meData(env, user) {
  const usage = await db.usageToday(env.DB, user.id);
  const { n, review } = await env.DB.prepare(
    "SELECT SUM(confidence = 'confirmed') AS n, SUM(confidence = 'needs_review') AS review FROM facts WHERE user_id = ? AND deleted_at IS NULL",
  ).bind(user.id).first();
  const acct = await env.DB.prepare("SELECT created_at, is_admin, email_verified, plan, email_reminders FROM users WHERE id = ?").bind(user.id).first();
  const config = await getConfig(env);
  const limits = config.plan_limits[acct?.plan] || config.plan_limits.free;
  return json({
    email: user.email,
    memberSince: acct ? acct.created_at : null,
    isAdmin: Boolean(acct && acct.is_admin),
    emailVerified: Boolean(acct && acct.email_verified),
    aiEnabled: config.generation_enabled,
    inactiveDays: limit(env, "INACTIVE_DAYS", 365),
    factCount: n || 0,
    reviewCount: review || 0,
    emailReminders: acct ? acct.email_reminders !== 0 : true,
    usage: {
      tailor: { used: usage.tailor || 0, limit: limits.tailor_per_day },
      ai: { used: usage.ai || 0, limit: limits.ai_per_day },
      cover_letter: { used: usage.cover_letter || 0, limit: limits.cover_letter_per_day ?? 5 },
    },
  });
}
route("GET", "/api/me", async ({ env, user }) => meData(env, user));
// "Am I signed in?" for the app's start-up: 200 either way, so a signed-out
// visit doesn't log a 401 in the browser console.
route("GET", "/api/session", async ({ env, request }) => {
  const user = await getUser(env, request);
  return user ? meData(env, user) : json({ signedIn: false });
}, { auth: false });

// --- privacy: export, sign out everywhere, delete account
route("GET", "/api/account/export", async ({ env, user }) => {
  const data = await db.exportUserData(env.DB, user.id);
  return json(data, 200, { "content-disposition": 'attachment; filename="resume-tailor-my-data.json"' });
});
route("POST", "/api/account/logout-all", async ({ env, user }) => logoutAll(env, user.id));
route("POST", "/api/account/delete", async ({ env, user, body }) => {
  if (!body || body.confirm !== "DELETE") throw bad('Type DELETE to confirm', "confirm");
  await db.deleteUserData(env.DB, user.id);
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
});

// --- feedback (signed in or out)
route("POST", "/api/feedback", (c) => submitFeedback(c), { auth: false });

// --- admin (403 for non-admins)
route("GET", "/api/admin/summary", (c) => admin.summary(c));
route("GET", "/api/admin/config", (c) => admin.getSettings(c));
route("PUT", "/api/admin/config", (c) => admin.putSetting(c));
route("GET", "/api/admin/feedback", (c) => admin.listFeedback(c));
route("POST", "/api/admin/import-check", (c) => admin.importCheck(c));
route("GET", "/api/admin/tailor-check", (c) => admin.tailorCheckList(c));
route("GET", "/api/admin/tracker", (c) => admin.trackerStats(c));
route("GET", "/api/admin/users", (c) => admin.userStats(c));
route("GET", "/api/admin/cover-letter-check", (c) => admin.coverLetterCheckList(c));
route("POST", "/api/admin/cover-letter-check", (c) => admin.coverLetterCheck(c));
route("POST", "/api/admin/tailor-check", (c) => admin.tailorCheck(c));

// --- fact bank
route("GET", "/api/bank", async ({ env, user }) => json(await db.loadBank(env.DB, user.id)));
route("PUT", "/api/profile", async ({ env, user, body }) => { await db.saveProfile(env.DB, user.id, body); return json({ ok: true }); });
route("POST", "/api/roles", async ({ env, user, body }) => json({ id: await db.addRole(env.DB, user.id, body) }));
route("PUT", "/api/roles/:id", async ({ env, user, body, params }) => { await db.updateRole(env.DB, user.id, params.id, body); return json({ ok: true }); });
route("DELETE", "/api/roles/:id", async ({ env, user, params }) => { await db.deleteRole(env.DB, user.id, params.id); return json({ ok: true }); });
route("POST", "/api/education", async ({ env, user, body }) => json({ id: await db.addEducation(env.DB, user.id, body) }));
route("PUT", "/api/education/:id", async ({ env, user, body, params }) => { await db.updateEducation(env.DB, user.id, params.id, body); return json({ ok: true }); });
route("DELETE", "/api/education/:id", async ({ env, user, params }) => { await db.deleteEducation(env.DB, user.id, params.id); return json({ ok: true }); });
route("POST", "/api/facts", async (c) => {
  const { env, user, body, ctx } = c;
  const id = await db.addFact(env.DB, user.id, body);
  const source = body && ["interview", "gap_prompt"].includes(body.source) ? body.source : "manual";
  logEvent(env, ctx, user.id, "fact_added", { source });
  if (source !== "gap_prompt") await resumeStarted(c, "scratch"); // Add fact or the mini interview
  return json({ id });
});
route("PUT", "/api/facts/:id", async ({ env, user, body, params }) => json({ ok: true, version: await db.updateFact(env.DB, user.id, params.id, body) }));
route("DELETE", "/api/facts/:id", async ({ env, user, params }) => { await db.deleteFact(env.DB, user.id, params.id); return json({ ok: true }); });
route("PUT", "/api/skills", async ({ env, user, body }) => json({ count: await db.replaceSkills(env.DB, user.id, body && body.skills) }));

// --- import (Phase 1): AI extract → import validator → added to the bank for review
route("POST", "/api/import", async (c) => {
  const { env, user, body } = c;
  const started = Date.now();
  const resume = text(body && body.text, "text", "Resume text", MAX_RESUME);
  const linkedin = isLinkedInExport(resume);
  const source = linkedin ? "linkedin_import" : "resume_import";
  logEvent(env, c.ctx, user.id, "import_started", { source });
  // Privacy: the AI sees placeholders instead of emails, phone numbers and links.
  const hidden = redactContacts(resume);
  const raw = await aiGate(c, "ai", "extract", (config) => generateJson(env, extractionPrompt(hidden.text, { linkedin }), checkExtraction, {
    maxTokens: 8192,
    failMessage: "Couldn't read that resume. Try again, or add your facts by hand.",
    endpoint: "extract", userId: user.id, ctx: c.ctx, config,
  }));
  const checked = validateImport(restoreContacts(raw, hidden.values), resume);
  const saved = await fb.importIntoBank(env.DB, user.id, checked, { source, header: fb.headerFromContacts(hidden.values) });
  const leftOut = [...checked.leftOut, ...saved.tooLong];
  logEvent(env, c.ctx, user.id, "import_completed", {
    source, facts: saved.added, skipped: saved.skipped, dropped: leftOut.length, roles: saved.rolesAdded, duration_ms: Date.now() - started,
  });
  await resumeStarted(c, importSource(body));
  return json({ source, added: saved.added, skipped: saved.skipped, leftOut, reviewCount: saved.reviewCount });
});

/** Our CSV template (typed by the user, no AI): added for review the same way. */
route("POST", "/api/import/csv", async (c) => {
  const { env, user, body } = c;
  const b = body && typeof body === "object" ? body : {};
  const str = (v) => (typeof v === "string" ? v : "");
  const v = {
    profile: { name: str(b.profile && b.profile.name), contact: str(b.profile && b.profile.contact) },
    // The template has one "Title, Company" column: split it the same way as legacy roles.
    roles: (Array.isArray(b.roles) ? b.roles : []).map((r) => {
      const org = str(r && r.org);
      const parts = org ? { title: str(r && r.title), org } : splitTitle(str(r && r.title));
      return { title: parts.title, org: parts.org, dates: str(r && r.dates) };
    }),
    education: (Array.isArray(b.education) ? b.education : []).map((e) => ({ text: str(e && e.text), dates: str(e && e.dates) })),
    facts: (Array.isArray(b.facts) ? b.facts : []).map((f) => ({ kind: str(f && f.kind) || "G", text: str(f && f.text) })),
    skills: (Array.isArray(b.skills) ? b.skills : []).filter((x) => typeof x === "string"),
  };
  const saved = await fb.importIntoBank(env.DB, user.id, v, { source: "csv_import" });
  logEvent(env, c.ctx, user.id, "import_completed", { source: "csv_import", facts: saved.added, skipped: saved.skipped, dropped: saved.tooLong.length, roles: saved.rolesAdded });
  await resumeStarted(c, "upload"); // the CSV template counts as an upload
  return json({ source: "csv_import", added: saved.added, skipped: saved.skipped, leftOut: saved.tooLong, reviewCount: saved.reviewCount });
});

// --- review (Phase 1b)
route("GET", "/api/review", async ({ env, user }) => json(await fb.reviewList(env.DB, user.id)));
route("POST", "/api/facts/confirm", async ({ env, user, body, ctx }) => {
  const count = await fb.confirmFacts(env.DB, user.id, body && body.ids);
  logEvent(env, ctx, user.id, "fact_confirmed", { count });
  return json({ ok: true, count });
});
route("POST", "/api/facts/merge", async ({ env, user, body, ctx }) => {
  const id = await fb.mergeFacts(env.DB, user.id, body);
  logEvent(env, ctx, user.id, "fact_merged", { count: body.ids.length });
  return json({ id });
});
route("POST", "/api/facts/:id/split", async ({ env, user, body, params, ctx }) => {
  const ids = await fb.splitFact(env.DB, user.id, params.id, body);
  logEvent(env, ctx, user.id, "fact_split", { count: ids.length });
  return json({ ids });
});
route("POST", "/api/facts/:id/metrics", async ({ env, user, body, params, ctx }) => {
  const metric = await fb.addMetric(env.DB, user.id, params.id, body);
  logEvent(env, ctx, user.id, "metric_added_via_nudge", {});
  return json({ metric });
});
route("POST", "/api/facts/:id/dismiss-nudge", async ({ env, user, params, ctx }) => {
  await fb.dismissNudge(env.DB, user.id, params.id);
  logEvent(env, ctx, user.id, "nudge_dismissed", {});
  return json({ ok: true });
});

// --- mini interview
route("POST", "/api/interview/questions", async (c) => {
  const { env, user, body } = c;
  const note = text(body && body.note, "note", "Note", MAX_NOTE);
  return json({ questions: await aiGate(c, "ai", "interview_questions", (config) => generateJson(env, questionsPrompt(note), checkQuestions, {
    endpoint: "interview_questions", userId: user.id, ctx: c.ctx, config,
  })) });
});
route("POST", "/api/interview/fact", async (c) => {
  const { env, user, body } = c;
  const note = text(body && body.note, "note", "Note", MAX_NOTE);
  const qa = (Array.isArray(body && body.answers) ? body.answers : []).slice(0, 4).map((x, i) => ({
    q: typeof x?.q === "string" ? x.q.slice(0, 500) : "",
    a: x?.a == null ? "" : typeof x.a === "string" ? x.a.trim().slice(0, MAX_ANSWER) : (() => { throw bad("Answers must be text", `answers[${i}]`); })(),
  }));
  const fact = await aiGate(c, "ai", "interview_fact", (config) => generateJson(env, factPrompt(note, qa), checkFact, {
    endpoint: "interview_fact", userId: user.id, ctx: c.ctx, config,
  }));
  // Flag numbers the user never typed (questions don't count as a source).
  return json({ fact, flags: unsourcedNumbers(fact, [note, ...qa.map((x) => x.a)]) });
});


// --- Phase 3: job tracker
route("GET", "/api/applications", async ({ env, user }) => {
  const list = await apps.listApplications(env.DB, user.id);
  const now = Date.now();
  return json({ applications: list, stats: apps.stats(list, now),
    prompts: list.filter((a) => apps.isPromptDue(a, now)).map((a) => a.id),
    followups: list.filter((a) => apps.isFollowupDue(a, now)).map((a) => a.id) });
});
route("POST", "/api/applications", async (c) => {
  const a = await apps.addApplication(c.env, c.ctx, c.user.id, c.body);
  if (a.job_posting_id) sendAppEvent(c.env, c.request, c.ctx, "jd_added", { jd_source: "paste" }); // hand-added job with its job ad
  return json(a);
});
route("PUT", "/api/applications/:id", async ({ env, user, body, params, ctx }) => json(await apps.updateApplication(env, ctx, user.id, params.id, body)));
route("DELETE", "/api/applications/:id", async ({ env, user, params }) => { await apps.deleteApplication(env.DB, user.id, params.id); return json({ ok: true }); });
route("POST", "/api/applications/:id/outcome", async ({ env, user, body, params, ctx }) => json(await apps.recordOutcome(env, ctx, user.id, params.id, body && body.answer)));
route("POST", "/api/applications/:id/dismiss", async ({ env, user, body, params }) => { await apps.dismiss(env.DB, user.id, params.id, body && body.what); return json({ ok: true }); });
route("GET", "/api/postings/:id", async ({ env, user, params }) => {
  const p = await store.getPosting(env.DB, user.id, params.id);
  if (!p) throw new ApiError(404, "not_found", "Job not found");
  return json({ id: p.id, title: p.title, company: p.company, url: p.url, raw_text: p.raw_text });
});
route("PUT", "/api/account/email-prefs", async ({ env, user, body, ctx }) => {
  await setEmailReminders(env, ctx, user.id, !!(body && body.reminders));
  return json({ reminders: !!(body && body.reminders) });
});
route("POST", "/api/outcome", async ({ env, body, ctx }) => json(await answerByToken(env, ctx, body && body.token, body && body.answer)), { auth: false });
route("POST", "/api/unsubscribe", async ({ env, body, ctx }) => json(await unsubscribeByToken(env, ctx, body && body.token)), { auth: false });
// One-click unsubscribe (RFC 8058) for Gmail/Yahoo's Unsubscribe button: a POST from their servers.
route("POST", "/api/unsubscribe/one-click", async ({ env, url, ctx }) => json(await unsubscribeByToken(env, ctx, url.searchParams.get("t"))), { auth: false, crossSite: true });

// --- Phase 2: read a job from a link (no AI; 10 links an hour per user)
const JOB_LINKS_PER_HOUR = 10;
route("POST", "/api/job-link", async ({ env, user, body, ctx }) => {
  const since = new Date(Date.now() - 3600_000).toISOString();
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE user_id = ? AND name = 'job_link_read' AND created_at > ?").bind(user.id, since).first();
  if (n && n.n >= JOB_LINKS_PER_HOUR) throw new ApiError(429, "rate_limited", "You've read a lot of links this hour. Paste the job text instead, or try again later.");
  // Logged before the fetch (awaited), so every attempt counts toward the limit.
  await logEvent(env, null, user.id, "job_link_read", {});
  try {
    const job = await readJobLink(body && body.url, env.JOB_FETCH || fetch);
    logEvent(env, ctx, user.id, "job_link_result", { site: job.site, outcome: "ok" });
    return json(job);
  } catch (e) {
    logEvent(env, ctx, user.id, "job_link_result", { outcome: "failed", reason: e && e.extra && e.extra.reason ? e.extra.reason : "error" });
    throw e;
  }
});

// --- Phase 2: saved, checked resumes
route("POST", "/api/resumes", async (c) => {
  const started = Date.now();
  sendAppEvent(c.env, c.request, c.ctx, "tailor_started");
  const id = await tl.createTailored(c, c.body);
  sendAppEvent(c.env, c.request, c.ctx, "jd_added", { jd_source: c.body && c.body.jd_source === "url" ? "url" : "paste" });
  const view = await tl.getView(c.env, c.user.id, id);
  sendAppEvent(c.env, c.request, c.ctx, "tailor_completed", { duration_ms: Date.now() - started, match_score_bucket: scoreBucket(view.resume.match_score) });
  return json(view);
});
route("GET", "/api/resumes", async ({ env, user }) => json({ resumes: await store.listResumes(env.DB, user.id) }));

// --- Phase 4: cover letters
route("POST", "/api/cover-letters", async (c) => {
  const id = await cl.createLetter(c, c.body);
  sendAppEvent(c.env, c.request, c.ctx, "cover_letter_created");
  return json(await cl.getLetterView(c.env, c.user.id, id));
});
route("GET", "/api/cover-letters/:id", async ({ env, user, params }) => json(await cl.getLetterView(env, user.id, params.id)));
route("PUT", "/api/cover-letters/:id", async ({ env, user, params, body }) => json(await cl.updateLetter(env, user.id, params.id, body)));
route("DELETE", "/api/cover-letters/:id", async ({ env, user, params }) => json(await cl.deleteLetter(env, user.id, params.id)));
route("POST", "/api/cover-letters/:id/regenerate", async (c) => {
  const id = await cl.regenerateLetter(c, c.params.id, c.body);
  sendAppEvent(c.env, c.request, c.ctx, "cover_letter_created");
  return json(await cl.getLetterView(c.env, c.user.id, id));
});
route("POST", "/api/cover-letters/:id/recheck", async ({ env, user, params }) => json(await cl.recheckLetter(env, user.id, params.id)));
route("POST", "/api/cover-letters/:id/export", async (c) => json(await cl.exportLetter(c, c.params.id, c.body)));
route("PUT", "/api/cover-letters/:id/lines/:lineId", async ({ env, user, params, body }) => json(await cl.updateLetterLine(env, user.id, params.id, params.lineId, body)));
route("POST", "/api/cover-letters/:id/lines/:lineId/override", (c) => cl.overrideLetterLine(c, c.params.id, c.params.lineId).then(json));
route("DELETE", "/api/cover-letters/:id/lines/:lineId", async ({ env, user, params }) => json(await cl.removeLetterLine(env, user.id, params.id, params.lineId)));
route("GET", "/api/resumes/:id", async ({ env, user, params }) => json(await tl.getView(env, user.id, params.id)));
route("DELETE", "/api/resumes/:id", async ({ env, user, params }) => {
  if (!(await store.deleteResume(env.DB, user.id, params.id))) throw new ApiError(404, "not_found", "Resume not found");
  return json({ ok: true });
});
route("DELETE", "/api/postings/:id", async ({ env, user, params }) => {
  if (!(await store.deletePosting(env.DB, user.id, params.id))) throw new ApiError(404, "not_found", "Job not found");
  return json({ ok: true });
});
route("POST", "/api/resumes/:id/regenerate", async (c) => {
  const started = Date.now();
  sendAppEvent(c.env, c.request, c.ctx, "tailor_started");
  const id = await tl.regenerate(c, c.params.id);
  const view = await tl.getView(c.env, c.user.id, id);
  sendAppEvent(c.env, c.request, c.ctx, "tailor_completed", { duration_ms: Date.now() - started, match_score_bucket: scoreBucket(view.resume.match_score) });
  return json(view);
});
route("POST", "/api/resumes/:id/recheck", async ({ env, user, params }) => json(await tl.recheck(env, user.id, params.id)));
route("POST", "/api/resumes/:id/export", async (c) => {
  const view = await tl.exportCheck(c, c.params.id, c.body);
  sendAppEvent(c.env, c.request, c.ctx, "resume_downloaded", { format: c.body && c.body.format === "docx" ? "docx" : "pdf" });
  return json(view);
});
route("PUT", "/api/resumes/:id/lines/:lineId", async ({ env, user, params, body }) => json(await tl.updateLine(env, user.id, params.id, params.lineId, body)));
route("POST", "/api/resumes/:id/lines/:lineId/override", (c) => tl.overrideLine(c, c.params.id, c.params.lineId).then(json));
route("DELETE", "/api/resumes/:id/lines/:lineId", async ({ env, user, params }) => json(await tl.removeLine(env, user.id, params.id, params.lineId)));
route("PUT", "/api/resumes/:id/order", async ({ env, user, params, body }) => json(await tl.reorderSection(env, user.id, params.id, body)));
route("POST", "/api/resumes/:id/lines", async ({ env, user, params, body }) => json(await tl.addLineFromFact(env, user.id, params.id, body)));
route("PUT", "/api/resumes/:id/skills", async ({ env, user, params, body }) => json(await tl.updateSkills(env, user.id, params.id, body)));
route("POST", "/api/postings/:id/gaps", (c) => tl.addKnownGap(c, c.params.id, c.body && c.body.term).then(json));

// ---------------------------------------------------------------- entry

async function handleApi(request, env, url, ctx) {
  const found = match(request.method, url.pathname);
  if (!found) throw new ApiError(404, "not_found", "Unknown API route");

  // CSRF: state-changing requests must provably come from our own pages.
  // Browsers always send Origin (or Sec-Fetch-Site) on these; missing both = refuse.
  if (request.method !== "GET" && !found.r.crossSite) {
    const origin = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    const sameOrigin = origin ? origin === url.origin : site === "same-origin";
    if (!sameOrigin) throw new ApiError(403, "bad_origin", "Cross-site request blocked");
  }

  let user = null;
  if (found.r.auth) {
    user = await getUser(env, request);
    if (!user) {
      return json({ error: { code: "unauthorized", message: "Please sign in." } }, 401, { "set-cookie": clearSessionCookie() });
    }
  }

  // Optional burst limit (see API_LIMITER in wrangler.toml): per signed-in
  // user, or per IP for sign-in routes.
  if (env.API_LIMITER) {
    const key = user ? `u:${user.id}` : `ip:${request.headers.get("cf-connecting-ip") || "unknown"}`;
    const { success } = await env.API_LIMITER.limit({ key });
    if (!success) throw new ApiError(429, "too_many_requests", "Too many requests — slow down and try again in a minute.");
  }

  let body;
  if (["POST", "PUT"].includes(request.method) && !found.r.crossSite) {
    if (Number(request.headers.get("content-length") || 0) > 100_000) throw bad("Request too large");
    const raw = await request.text();
    if (raw.length > 100_000) throw bad("Request too large");
    try { body = raw ? JSON.parse(raw) : {}; } catch { throw bad("Request body must be JSON"); }
  }
  return found.r.handler({ env, request, url, user, body, params: found.params, ctx });
}

export default {
  // Daily privacy cleanup (cron in wrangler.toml): inactive accounts,
  // expired logins, old usage counters.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runCleanup(env).then((r) => console.log("[cleanup]", JSON.stringify(r))));
    // Phase 3: "did you hear back?" emails, 14 days after applying.
    ctx.waitUntil(runOutcomePrompts(env).then((r) => console.log("[outcomes]", JSON.stringify(r))).catch((e) => console.log("[outcomes] failed", e && e.message)));
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // One official address: https://<domain>. www.<domain> → <domain> and http → https
    // (keeps sign-in cookies, Google redirects and search results consistent).
    // Local development (localhost) stays on http.
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.hostname.startsWith("www.") || (url.protocol === "http:" && !local)) {
      url.hostname = url.hostname.replace(/^www\./, "");
      if (!local) url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname.startsWith("/api/")) {
      let res;
      try {
        res = await handleApi(request, env, url, ctx);
      } catch (err) {
        res = errorResponse(err);
      }
      return withSecurityHeaders(res, url, API_CSP);
    }
    if (url.pathname === "/admin/oauth/auth") return handleOAuthAuth(url, env);
    if (url.pathname === "/admin/oauth/callback") return handleOAuthCallback(url, env);
    if (url.pathname === "/admin/config.yml") return new Response(ADMIN_CMS_CONFIG, { headers: { "content-type": "text/yaml; charset=utf-8", "x-robots-tag": "noindex, nofollow" } });
    return servePage(request, env, url);
  },
};

// ---------------------------------------------------------------- pages
//   /app                      → the app (APP_CSP allows GA for server-side events, noindex)
//   /, /how-it-works, /faq, /guides, /guides/x, /privacy → public pages (PUBLIC_CSP, GA4 allowed)
//   /file.ext                 → static file
//   /x/ → /x, /x.html → /x, /index.html → /   (one address per page, 301)
//   anything else             → 404.html with status 404

const assetAt = (env, url, file) => env.ASSETS.fetch(new Request(new URL(file, url), { method: "GET" }));
const redirect = (url, path) => Response.redirect(new URL(path + url.search, url).toString(), 301);

async function servePage(request, env, url) {
  const path = url.pathname;
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
  if (path === "/index.html" || path === "/app/index.html") return redirect(url, path.replace(/index\.html$/, "").replace(/\/$/, "") || "/");
  if (/\.html$/.test(path) && path !== "/404.html") return redirect(url, path.replace(/(\/index)?\.html$/, ""));
  if (path.length > 1 && path.endsWith("/")) return redirect(url, path.replace(/\/+$/, ""));

  if (path === "/app") {
    const res = withSecurityHeaders(await assetAt(env, url, "/app/index.html"), url, APP_CSP);
    res.headers.set("x-robots-tag", "noindex, nofollow");
    return res;
  }
  if (path === "/admin" || path.startsWith("/admin/")) {
    const file = /\.[a-z0-9]+$/i.test(path) ? path : `${path}/index.html`;
    const res = await assetAt(env, url, file);
    if (res.status === 404) return notFoundPage(env, url);
    const out = withSecurityHeaders(res, url, ADMIN_CSP);
    // OAuth popup needs window.opener to relay the token; same-origin-allow-popups
    // preserves opener for popups this page opens while still blocking cross-origin
    // pages from interacting with this window (identical to same-origin in that respect).
    out.headers.set("cross-origin-opener-policy", "same-origin-allow-popups");
    out.headers.set("x-robots-tag", "noindex, nofollow");
    return out;
  }
  if (/\.[a-z0-9]+$/i.test(path)) {
    const res = await env.ASSETS.fetch(request);
    if (res.status === 404) return notFoundPage(env, url);
    const out = withSecurityHeaders(res, url, APP_CSP);
    // Images and third-party libraries rarely change: let browsers keep them for a day
    // instead of re-checking on every page (PageSpeed). Pages, CSS and our scripts still
    // re-check every time, so updates show straight away.
    if (res.status === 200 && /^\/(img|vendor)\//.test(path)) out.headers.set("cache-control", "public, max-age=86400");
    // Google indexed the download files; noindex tells it to drop them without blocking crawling
    // (the crawl is needed so Google can see the noindex directive itself).
    if (path.startsWith("/downloads/")) out.headers.set("x-robots-tag", "noindex");
    return out;
  }
  const res = await assetAt(env, url, path === "/" ? "/index.html" : `${path}/index.html`);
  if (res.status === 404) return notFoundPage(env, url);
  return withSecurityHeaders(res, url, PUBLIC_CSP);
}

async function notFoundPage(env, url) {
  const page = await assetAt(env, url, "/404.html");
  const res = new Response(page.status === 200 ? page.body : "Not found", { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
  return withSecurityHeaders(res, url, PUBLIC_CSP);
}
