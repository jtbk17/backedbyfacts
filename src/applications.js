// Job tracker (Phase 3). One application per job posting (unique index in
// the database); also hand-added applications, with or without a job ad.
// Every query is scoped by user_id; another user's id behaves like a missing one.

import { bad, notFound, text } from "./http.js";
import { logEvent } from "./events.js";
import { insertPostingStmt } from "./resumes.js";

export const STATUSES = ["saved", "applied", "interviewing", "offer", "rejected", "withdrawn"];
export const OUTCOMES = ["interview", "no_response", "rejected"];
/** Statuses that mean the person has applied (so applied_at must be set). */
const APPLIED_OR_LATER = ["applied", "interviewing", "offer", "rejected"];
export const PROMPT_DAYS = 14;
export const FOLLOWUP_DAYS = 7;
const DAY = 864e5;
const MAX_JOB = 20000;

const nowIso = () => new Date().toISOString();
const newId = () => crypto.randomUUID();

function optionalText(v, field, label, max) {
  if (v === undefined || v === null || v === "") return "";
  if (typeof v !== "string") throw bad(`${label} must be text`, field);
  const t = v.trim();
  if (t.length > max) throw bad(`${label} must be ${max.toLocaleString()} characters or fewer`, field);
  return t;
}
function optionalUrl(v) {
  const t = optionalText(v, "url", "Link", 500);
  if (!t) return null;
  let u;
  try { u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`); } catch { throw bad("Link must be a web address", "url"); }
  if (!/^https?:$/.test(u.protocol)) throw bad("Link must be a web address", "url");
  return u.toString();
}

export function appView(r) {
  return {
    id: r.id, job_posting_id: r.job_posting_id ?? null, resume_id: r.resume_id ?? null, cover_letter_id: r.cover_letter_id ?? null,
    title: r.title, company: r.company, url: r.url ?? null, status: r.status,
    applied_at: r.applied_at ?? null, status_updated_at: r.status_updated_at, notes: r.notes,
    outcome: r.outcome ?? null, outcome_prompt_sent_at: r.outcome_prompt_sent_at ?? null,
    prompt_dismissed_at: r.prompt_dismissed_at ?? null, followup_dismissed_at: r.followup_dismissed_at ?? null,
    source: r.source, created_at: r.created_at,
    match_score: r.match_score ?? null, sourced_pct: r.sourced_pct ?? null,
    has_job_ad: !!r.has_job_ad,
  };
}

const SELECT = `SELECT a.*, r.match_score AS match_score, r.sourced_pct AS sourced_pct,
    (p.id IS NOT NULL AND length(p.raw_text) > 0) AS has_job_ad
  FROM applications a
  LEFT JOIN tailored_resumes r ON r.id = a.resume_id AND r.user_id = a.user_id
  LEFT JOIN job_postings p ON p.id = a.job_posting_id AND p.user_id = a.user_id`;

export async function listApplications(db, userId) {
  const { results } = await db.prepare(`${SELECT} WHERE a.user_id = ? ORDER BY a.status_updated_at DESC`).bind(userId).all();
  return results.map(appView);
}

export async function getApplication(db, userId, id) {
  const r = await db.prepare(`${SELECT} WHERE a.id = ? AND a.user_id = ?`).bind(String(id), userId).first();
  return r ? appView(r) : null;
}

/** Hand-added application (owner decision D1, option C): an optional job ad becomes a job posting. */
export async function addApplication(env, ctx, userId, body) {
  const b = body || {};
  const title = text(b.title, "title", "Job title", 120);
  const company = text(b.company, "company", "Company", 120);
  const url = optionalUrl(b.url);
  const notes = optionalText(b.notes, "notes", "Notes", 2000);
  const jobAd = optionalText(b.jobDescription, "jobDescription", "Job description", MAX_JOB);
  const status = STATUSES.includes(b.status) ? b.status : "saved";
  const at = nowIso();
  const id = newId();
  const stmts = [];
  let postingId = null;
  if (jobAd) {
    const ins = insertPostingStmt(env.DB, userId, { title, company, url, raw_text: jobAd, parsed: {}, known_gaps: [] });
    postingId = ins.id;
    stmts.push(ins.stmt);
  }
  stmts.push(env.DB.prepare(`INSERT INTO applications (id, user_id, job_posting_id, title, company, url, status, applied_at, status_updated_at, notes, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?)`).bind(id, userId, postingId, title, company, url, status,
    APPLIED_OR_LATER.includes(status) ? at : null, at, notes, at));
  await env.DB.batch(stmts);
  logEvent(env, ctx, userId, "application_created", { source: "manual", status });
  return getApplication(env.DB, userId, id);
}

/**
 * After a resume is downloaded (Phase 3 R1.2): create the application for its
 * job posting (status saved), or point the existing one at this resume.
 */
export async function upsertFromExport(env, ctx, userId, posting, docId, column = "resume_id") {
  if (!posting || !posting.id) return null;
  // Phase 4: a cover letter download links the card's cover_letter_id instead.
  const col = column === "cover_letter_id" ? "cover_letter_id" : "resume_id";
  const existing = await env.DB.prepare("SELECT id FROM applications WHERE user_id = ? AND job_posting_id = ?").bind(userId, posting.id).first();
  if (existing) {
    await env.DB.prepare(`UPDATE applications SET ${col} = ? WHERE id = ? AND user_id = ?`).bind(docId, existing.id, userId).run();
    return existing.id;
  }
  const at = nowIso();
  const id = newId();
  // ON CONFLICT: a second download racing this one updates instead of failing (unique index).
  await env.DB.prepare(`INSERT INTO applications (id, user_id, job_posting_id, ${col}, title, company, url, status, status_updated_at, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'saved', ?, 'export', ?)
    ON CONFLICT(user_id, job_posting_id) WHERE job_posting_id IS NOT NULL DO UPDATE SET ${col} = excluded.${col}`)
    .bind(id, userId, posting.id, docId, posting.title || "", posting.company || "", posting.url || null, at, at).run();
  logEvent(env, ctx, userId, "application_created", { source: "export", status: "saved" });
  return id;
}

/** Edit title / company / link / notes / status. applied_at is set once, the first time it's needed. */
export async function updateApplication(env, ctx, userId, id, body) {
  const cur = await getApplication(env.DB, userId, id);
  if (!cur) throw notFound("Application");
  const b = body || {};
  const next = { ...cur };
  if (b.title !== undefined) next.title = text(b.title, "title", "Job title", 120);
  if (b.company !== undefined) next.company = text(b.company, "company", "Company", 120);
  if (b.url !== undefined) next.url = optionalUrl(b.url);
  if (b.notes !== undefined) next.notes = optionalText(b.notes, "notes", "Notes", 2000);
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) throw bad("Unknown status", "status");
    next.status = b.status;
  }
  const at = nowIso();
  const changed = next.status !== cur.status;
  if (changed) next.status_updated_at = at;
  if (!next.applied_at && APPLIED_OR_LATER.includes(next.status)) next.applied_at = at;
  await env.DB.prepare(`UPDATE applications SET title = ?, company = ?, url = ?, notes = ?, status = ?, status_updated_at = ?, applied_at = ?
    WHERE id = ? AND user_id = ?`).bind(next.title, next.company, next.url, next.notes, next.status, next.status_updated_at, next.applied_at, cur.id, userId).run();
  if (changed) logEvent(env, ctx, userId, "status_changed", { old: cur.status, new: next.status });
  return getApplication(env.DB, userId, cur.id);
}

export async function deleteApplication(db, userId, id) {
  const r = await db.prepare("DELETE FROM applications WHERE id = ? AND user_id = ?").bind(String(id), userId).run();
  if (!r.meta.changes) throw notFound("Application");
  await db.prepare("DELETE FROM email_tokens WHERE application_id = ? AND user_id = ?").bind(String(id), userId).run();
}

/**
 * Record an outcome (from the app or an email link). Interview → interviewing,
 * rejected → rejected (only while the card is still "applied"); no response
 * leaves the status alone.
 */
export async function recordOutcome(env, ctx, userId, id, answer, now = Date.now()) {
  if (!OUTCOMES.includes(answer)) throw bad("Unknown answer", "answer");
  const cur = await getApplication(env.DB, userId, id);
  if (!cur) throw notFound("Application");
  const status = cur.status === "applied" && answer === "interview" ? "interviewing"
    : cur.status === "applied" && answer === "rejected" ? "rejected" : cur.status;
  const at = new Date(now).toISOString();
  await env.DB.prepare("UPDATE applications SET outcome = ?, status = ?, status_updated_at = ? WHERE id = ? AND user_id = ?")
    .bind(answer, status, status !== cur.status ? at : cur.status_updated_at, cur.id, userId).run();
  const days = cur.applied_at ? Math.floor((now - Date.parse(cur.applied_at)) / DAY) : -1;
  logEvent(env, ctx, userId, "outcome_reported", { outcome: answer, days_since_applied: days });
  if (status !== cur.status) logEvent(env, ctx, userId, "status_changed", { old: cur.status, new: status });
  return getApplication(env.DB, userId, cur.id);
}

export async function dismiss(db, userId, id, what) {
  const col = what === "prompt" ? "prompt_dismissed_at" : what === "followup" ? "followup_dismissed_at" : null;
  if (!col) throw bad("Unknown reminder", "what");
  const r = await db.prepare(`UPDATE applications SET ${col} = ? WHERE id = ? AND user_id = ?`).bind(nowIso(), String(id), userId).run();
  if (!r.meta.changes) throw notFound("Application");
}

// ---------------------------------------------------------------- reminders and stats

const daysSince = (iso, now) => (iso ? (now - Date.parse(iso)) / DAY : -1);

/** In-app "did you hear back?" (R3.3): still applied, 14+ days, no outcome, not dismissed. */
export const isPromptDue = (a, now = Date.now()) =>
  a.status === "applied" && !a.outcome && !a.prompt_dismissed_at && daysSince(a.applied_at, now) >= PROMPT_DAYS;

/** In-app follow-up nudge (D3): applied 7–14 days ago, not dismissed. */
export const isFollowupDue = (a, now = Date.now()) =>
  a.status === "applied" && !a.followup_dismissed_at && daysSince(a.applied_at, now) >= FOLLOWUP_DAYS && daysSince(a.applied_at, now) < PROMPT_DAYS;

/**
 * Personal stats (R5, AT-3.8).
 *   applied      = reached applied (applied_at set)
 *   response     = interview, offer or rejected (by status or outcome) ÷ applied
 *   interview    = reached interviewing or offer (or outcome interview) ÷ applied
 *   match scores = average for interviewed vs not, only with ≥ 3 in each group
 */
export function stats(apps, now = Date.now()) {
  const month = new Date(now).toISOString().slice(0, 7);
  const applied = apps.filter((a) => a.applied_at);
  const interviewed = (a) => a.status === "interviewing" || a.status === "offer" || a.outcome === "interview";
  const responded = (a) => interviewed(a) || a.status === "rejected" || a.outcome === "rejected";
  const pct = (n, d) => (d ? Math.round((100 * n) / d) : null);
  const avg = (xs) => (xs.length >= 3 ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
  const scored = applied.filter((a) => a.match_score !== null && a.match_score !== undefined);
  return {
    this_month: apps.filter((a) => String(a.created_at).slice(0, 7) === month).length,
    applied: applied.length,
    response_rate: pct(applied.filter(responded).length, applied.length),
    interview_rate: pct(applied.filter(interviewed).length, applied.length),
    avg_match_interviewed: avg(scored.filter(interviewed).map((a) => a.match_score)),
    avg_match_not_interviewed: avg(scored.filter((a) => !interviewed(a)).map((a) => a.match_score)),
  };
}

// ---------------------------------------------------------------- anonymous totals (D4, AT-3.9)

/**
 * Applications that reached "applied" and have a known result, joined to the
 * resume's match score and sourced % and the job's seniority. Only
 * applications made through tailoring (they have a resume); no user ids,
 * titles or companies leave this function.
 */
export async function outcomeRows(db) {
  const { results } = await db.prepare(`SELECT
      CASE WHEN a.status IN ('interviewing', 'offer') OR a.outcome = 'interview' THEN 1 ELSE 0 END AS interviewed,
      r.match_score, r.sourced_pct, COALESCE(json_extract(p.parsed, '$.seniority'), 'unknown') AS seniority
    FROM applications a
    JOIN tailored_resumes r ON r.id = a.resume_id AND r.user_id = a.user_id
    JOIN job_postings p ON p.id = a.job_posting_id AND p.user_id = a.user_id
    WHERE a.applied_at IS NOT NULL AND (a.outcome IS NOT NULL OR a.status IN ('interviewing', 'offer', 'rejected'))`).all();
  return results;
}

/** Interview rate by match-score band, for the admin page (counts only). */
export function interviewRateByBand(rows) {
  const bands = [["0–49", 0, 49], ["50–69", 50, 69], ["70–100", 70, 100]];
  return bands.map(([label, lo, hi]) => {
    const inBand = rows.filter((r) => r.match_score !== null && r.match_score >= lo && r.match_score <= hi);
    const yes = inBand.filter((r) => r.interviewed).length;
    return { band: label, applications: inBand.length, interviews: yes, rate: inBand.length ? Math.round((100 * yes) / inBand.length) : null };
  });
}
