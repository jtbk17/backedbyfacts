// D1 access. EVERY statement filters by user_id, so a user can only ever
// read or write their own rows; another user's id simply matches nothing
// and surfaces as 404.

import { exportResumes, exportCoverLetters } from "./resumes.js";
import { ApiError, bad, notFound, text } from "./http.js";
import { splitTitle, roleLabel, parseDates, FACT_TYPES } from "../public/shared/quality.js";
import { extractNumbers } from "../public/shared/numbers.js";

export const FACT_MAX = 500;
const LIMITS = { name: 120, contact: 300, title: 200, dates: 100, edu: 300, skill: 80 };
export const MAX_SKILLS = 100;

// ---------------------------------------------------------------- reads

const FACT_COLS = "id, kind, text, type, context_org, metrics, skills, evidence_url, source, confidence, version, nudge_dismissed, created_at, updated_at";
const jsonList = (s) => { try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };

/** A role as the app sees it. `title` stays the resume label ("Title, Org"). */
export function roleView(row) {
  // Legacy rows (org NULL) hold "Title, Company" in title: split for display only.
  const parts = row.org === null || row.org === undefined ? splitTitle(row.title) : { title: row.title, org: row.org };
  return {
    id: row.id,
    title: row.org === null || row.org === undefined ? row.title : roleLabel(row.title, row.org),
    job_title: parts.title,
    org: parts.org,
    dates: row.dates,
    start_date: row.start_date ?? null,
    end_date: row.end_date ?? null,
    org_unverified: !!row.org_unverified,
  };
}

export function factView(row) {
  return {
    id: row.id, kind: row.kind, text: row.text, type: row.type,
    context_org: row.context_org || "",
    metrics: jsonList(row.metrics), skills: jsonList(row.skills),
    evidence_url: row.evidence_url || "",
    source: row.source, confidence: row.confidence, version: row.version,
    nudge_dismissed: !!row.nudge_dismissed,
    created_at: row.created_at, updated_at: row.updated_at,
  };
}

/**
 * The user's bank. Soft-deleted facts are never included.
 * forTailoring: only CONFIRMED facts (Phase 1 R6 / AT-1.6), so facts waiting
 * for review are never sent to the AI or accepted by the validator.
 */
export async function loadBank(db, userId, { forTailoring = false } = {}) {
  const factWhere = forTailoring ? "AND confidence = 'confirmed'" : "";
  const [profile, roles, education, facts, skills] = await Promise.all([
    db.prepare("SELECT name, contact, contact_email, phone, location, linkedin_url, portfolio_url FROM profiles WHERE user_id = ?").bind(userId).first(),
    db.prepare("SELECT id, title, org, dates, start_date, end_date, org_unverified FROM roles WHERE user_id = ? ORDER BY seq").bind(userId).all(),
    db.prepare("SELECT id, text, dates FROM education WHERE user_id = ? ORDER BY seq").bind(userId).all(),
    db.prepare(`SELECT ${FACT_COLS} FROM facts WHERE user_id = ? AND deleted_at IS NULL ${factWhere} ORDER BY seq`).bind(userId).all(),
    db.prepare("SELECT skill FROM skills WHERE user_id = ? ORDER BY seq").bind(userId).all(),
  ]);
  return {
    profile: profileView(profile),
    roles: roles.results.map(roleView),
    education: education.results,
    facts: facts.results.map(factView),
    skills: skills.results.map((r) => r.skill),
  };
}

// ---------------------------------------------------------------- validation helpers

const edu = (e, f = "education") => ({
  text: text(e && e.text, `${f}.text`, "Education", LIMITS.edu),
  dates: text(e && e.dates, `${f}.dates`, "Education dates", LIMITS.dates),
});
const factText = (t, f = "fact.text") => text(t, f, "Fact text", FACT_MAX);

function factKind(kind, roleIds, field = "fact.kind") {
  const k = typeof kind === "string" ? kind.trim() : "";
  if (["P", "C", "G"].includes(k) || roleIds.includes(k)) return k;
  throw bad('Kind must be one of your roles, or P (project), C (certification), G (background)', field);
}

export function cleanSkills(list) {
  if (!Array.isArray(list)) throw bad("Skills must be a list", "skills");
  const out = [];
  for (const s of list) {
    if (typeof s !== "string") continue;
    const v = s.trim();
    if (!v || out.includes(v)) continue;
    if (v.length > LIMITS.skill) throw bad(`Skill "${v.slice(0, 20)}…" is too long`, "skills");
    out.push(v);
  }
  if (out.length > MAX_SKILLS) throw bad(`At most ${MAX_SKILLS} skills`, "skills");
  return out;
}

async function nextSeq(db, table, userId) {
  const row = await db.prepare(`SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM ${table} WHERE user_id = ?`).bind(userId).first();
  return row.n;
}

async function roleIds(db, userId) {
  const { results } = await db.prepare("SELECT id FROM roles WHERE user_id = ?").bind(userId).all();
  return results.map((r) => r.id);
}

const mustChange = (res, what) => { if (!res.meta || res.meta.changes === 0) throw notFound(what); };

// ---------------------------------------------------------------- profile
//
// Resume header: full name plus optional email (for the resume; may differ
// from the sign-in email), phone, location, LinkedIn and portfolio. Older
// accounts have a single free-text `contact` line, which is still used until
// any structured field is filled in.


/** Shape returned to the app (and used for the resume header). */
export function profileView(row) {
  const p = {
    name: row?.name || "",
    contact: row?.contact || "",
    email: row?.contact_email || "",
    phone: row?.phone || "",
    location: row?.location || "",
    linkedin_url: row?.linkedin_url || "",
    portfolio_url: row?.portfolio_url || "",
  };
  p.header = headerLine(p);
  return p;
}

const showUrl = (u) => u.replace(/^https?:\/\//i, "").replace(/\/$/, "");

/** "Singapore · +65 9123 4567 · jane@x.com · linkedin.com/in/jane · jane.dev" (or the legacy line). */
export function headerLine(p) {
  const parts = [p.location, p.phone, p.email, p.linkedin_url && showUrl(p.linkedin_url), p.portfolio_url && showUrl(p.portfolio_url)].filter(Boolean);
  return parts.length ? parts.join(" · ") : (p.contact || "");
}

function optional(value, field, label, max) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw bad(`${label} must be text`, field);
  const v = value.trim();
  if (!v) return null;
  if (v.length > max) throw bad(`${label} must be ${max} characters or fewer`, field);
  return v;
}

/** Accept "https://…", "http://…" or a bare "linkedin.com/in/…" style address. */
function optionalUrl(value, field, label) {
  const v = optional(value, field, label, 200);
  if (!v) return null;
  const withScheme = /^https?:\/\//i.test(v) ? v : `https://${v}`;
  let u;
  try { u = new URL(withScheme); } catch { throw bad(`${label} must be a web address`, field); }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) throw bad(`${label} must be a web address`, field);
  return withScheme;
}

export async function saveProfile(db, userId, body) {
  const b = body && typeof body === "object" ? body : {};
  const name = text(b.name, "name", "Name", LIMITS.name);
  const email = optional(b.email, "email", "Email", 254);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad("Enter a valid email address", "email");
  const phone = optional(b.phone, "phone", "Phone", 40);
  const location = optional(b.location, "location", "Location", 80);
  const linkedin = optionalUrl(b.linkedin_url, "linkedin_url", "LinkedIn");
  const portfolio = optionalUrl(b.portfolio_url, "portfolio_url", "Portfolio");
  // The legacy contact line is only changed when it's sent.
  const contact = b.contact === undefined ? undefined : (optional(b.contact, "contact", "Contact line", LIMITS.contact) || "");
  await db.prepare(
    `INSERT INTO profiles (user_id, name, contact, contact_email, phone, location, linkedin_url, portfolio_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET name = excluded.name,
       contact = CASE WHEN ? THEN excluded.contact ELSE profiles.contact END,
       contact_email = excluded.contact_email, phone = excluded.phone, location = excluded.location,
       linkedin_url = excluded.linkedin_url, portfolio_url = excluded.portfolio_url`,
  ).bind(userId, name, contact ?? "", email, phone, location, linkedin, portfolio, contact === undefined ? 0 : 1).run();
}

// ---------------------------------------------------------------- roles
//
// New clients send { job_title, org, dates }; older ones { title, dates }
// with "Title, Company" in one string (stored as-is, org NULL).

function roleInput(body, f = "role") {
  const b = body && typeof body === "object" ? body : {};
  const dates = text(b.dates, `${f}.dates`, "Role dates", LIMITS.dates);
  const { start, end } = parseDates(dates);
  if (b.job_title !== undefined || b.org !== undefined) {
    return {
      title: text(b.job_title, `${f}.job_title`, "Job title", LIMITS.title),
      org: optional(b.org, `${f}.org`, "Company", LIMITS.title) || "",
      dates, start, end,
    };
  }
  return { title: text(b.title, `${f}.title`, "Role title", LIMITS.title), org: null, dates, start, end };
}

export async function addRole(db, userId, body) {
  const r = roleInput(body);
  const seq = await nextSeq(db, "roles", userId);
  const id = `R${seq}`;
  await db.prepare("INSERT INTO roles (user_id, id, seq, title, org, dates, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(userId, id, seq, r.title, r.org, r.dates, r.start, r.end).run();
  return id;
}

export async function updateRole(db, userId, id, body) {
  const r = roleInput(body);
  mustChange(await db.prepare("UPDATE roles SET title = ?, org = ?, dates = ?, start_date = ?, end_date = ?, org_unverified = 0 WHERE user_id = ? AND id = ?")
    .bind(r.title, r.org, r.dates, r.start, r.end, userId, id).run(), "Role");
}

export async function deleteRole(db, userId, id) {
  const { n } = await db.prepare("SELECT COUNT(*) AS n FROM facts WHERE user_id = ? AND kind = ? AND deleted_at IS NULL").bind(userId, id).first();
  if (n > 0) {
    throw new ApiError(409, "role_has_facts",
      `Can't delete ${id}: ${n} fact${n === 1 ? "" : "s"} still belong${n === 1 ? "s" : ""} to it. Delete or move them first.`,
      { factCount: n });
  }
  mustChange(await db.prepare("DELETE FROM roles WHERE user_id = ? AND id = ?").bind(userId, id).run(), "Role");
}

// ---------------------------------------------------------------- education

export async function addEducation(db, userId, body) {
  const e = edu(body);
  const seq = await nextSeq(db, "education", userId);
  const id = `E${seq}`;
  await db.prepare("INSERT INTO education (user_id, id, seq, text, dates) VALUES (?, ?, ?, ?, ?)").bind(userId, id, seq, e.text, e.dates).run();
  return id;
}

export async function updateEducation(db, userId, id, body) {
  const e = edu(body);
  mustChange(await db.prepare("UPDATE education SET text = ?, dates = ? WHERE user_id = ? AND id = ?").bind(e.text, e.dates, userId, id).run(), "Education entry");
}

export async function deleteEducation(db, userId, id) {
  mustChange(await db.prepare("DELETE FROM education WHERE user_id = ? AND id = ?").bind(userId, id).run(), "Education entry");
}

// ---------------------------------------------------------------- facts
//
// Versioning (R2): any content change bumps `version`; confirming doesn't.
// Delete is a soft delete (deleted_at); ids are never reused because nextSeq
// counts deleted rows too. Erased for good 90 days later (cleanup.js).

export const MAX_METRICS = 10;
export const MAX_FACT_SKILLS = 20;
const TYPE_BY_KIND = { P: "project", C: "certification", G: "other" };

/** Metrics typed by the user: each value must contain exactly one number. */
export function cleanMetrics(list, field = "metrics") {
  if (list === undefined) return undefined;
  if (!Array.isArray(list)) throw bad("Metrics must be a list", field);
  if (list.length > MAX_METRICS) throw bad(`At most ${MAX_METRICS} numbers per fact`, field);
  return list.map((m, i) => {
    const value = text(m && String(m.value ?? ""), `${field}[${i}].value`, "Number", 30);
    if (extractNumbers(value).length !== 1) throw bad("Enter one number, e.g. 35 or 1,200", `${field}[${i}].value`);
    return {
      value,
      unit: optional(m.unit, `${field}[${i}].unit`, "Unit", 20) || "",
      label: optional(m.label, `${field}[${i}].label`, "What it measures", 60) || "",
    };
  });
}

function cleanFactSkills(list, field = "skills") {
  if (list === undefined) return undefined;
  if (!Array.isArray(list)) throw bad("Skills must be a list", field);
  const out = [...new Set(list.filter((s) => typeof s === "string").map((s) => s.trim()).filter(Boolean))];
  if (out.length > MAX_FACT_SKILLS) throw bad(`At most ${MAX_FACT_SKILLS} skills per fact`, field);
  if (out.some((s) => s.length > LIMITS.skill)) throw bad("A skill is too long", field);
  return out;
}

/** Validate the editable fields present in `body` (undefined = not sent). */
async function factFields(db, userId, body) {
  const b = body && typeof body === "object" ? body : {};
  const out = {};
  if (b.text !== undefined) out.text = factText(b.text);
  if (b.kind !== undefined) out.kind = factKind(b.kind, await roleIds(db, userId));
  if (b.type !== undefined) {
    if (!FACT_TYPES.includes(b.type)) throw bad(`Type must be one of: ${FACT_TYPES.join(", ")}`, "type");
    out.type = b.type;
  }
  if (b.context_org !== undefined) out.context_org = optional(b.context_org, "context_org", "Organisation", LIMITS.title) || "";
  if (b.evidence_url !== undefined) out.evidence_url = optionalUrl(b.evidence_url, "evidence_url", "Evidence link") || "";
  const metrics = cleanMetrics(b.metrics);
  if (metrics !== undefined) out.metrics = metrics;
  const skills = cleanFactSkills(b.skills);
  if (skills !== undefined) out.skills = skills;
  return out;
}

const nowIso = () => new Date().toISOString();

/** Insert statement for a new fact (used by add, import, merge, split). */
export function insertFactStmt(db, userId, seq, f) {
  const at = nowIso();
  return db.prepare(
    `INSERT INTO facts (user_id, id, seq, kind, text, type, context_org, metrics, skills, evidence_url, source, confidence, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  ).bind(userId, `F${seq}`, seq, f.kind, f.text, f.type || TYPE_BY_KIND[f.kind] || "achievement",
    /^R\d+$/.test(f.kind) ? null : (f.context_org || null),
    JSON.stringify(f.metrics || []), JSON.stringify(f.skills || []), f.evidence_url || null,
    f.source || "manual", f.confidence || "confirmed", at, at);
}

export async function addFact(db, userId, body) {
  const f = await factFields(db, userId, body);
  if (f.text === undefined) factText(undefined); // throws "Fact text is required"
  if (f.kind === undefined) factKind(undefined, []); // throws the kind message
  const source = body && (body.source === "interview" || body.source === "gap_prompt") ? body.source : "manual";
  const seq = await nextSeq(db, "facts", userId);
  await insertFactStmt(db, userId, seq, { ...f, source, confidence: "confirmed" }).run();
  return `F${seq}`;
}

/** Load one live fact of this user, or 404. */
export async function getFact(db, userId, id) {
  const row = await db.prepare(`SELECT ${FACT_COLS} FROM facts WHERE user_id = ? AND id = ? AND deleted_at IS NULL`).bind(userId, id).first();
  if (!row) throw notFound("Fact");
  return factView(row);
}

const CONTENT = ["text", "kind", "type", "context_org", "evidence_url", "metrics", "skills"];
const same = (a, b) => JSON.stringify(a ?? "") === JSON.stringify(b ?? "");

/** Partial update; bumps the version only if something actually changed. Returns the new version. */
export async function updateFact(db, userId, id, body) {
  const cur = await getFact(db, userId, id);
  const f = await factFields(db, userId, body);
  const next = { ...cur, ...f };
  if (/^R\d+$/.test(next.kind)) next.context_org = "";
  const changed = CONTENT.some((k) => !same(cur[k], next[k]));
  if (!changed) return cur.version;
  await db.prepare(
    `UPDATE facts SET text = ?, kind = ?, type = ?, context_org = ?, evidence_url = ?, metrics = ?, skills = ?,
       version = version + 1, updated_at = ?
     WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
  ).bind(next.text, next.kind, next.type, next.context_org || null, next.evidence_url || null,
    JSON.stringify(next.metrics), JSON.stringify(next.skills), nowIso(), userId, id).run();
  return cur.version + 1;
}

export function softDeleteStmt(db, userId, id, at = nowIso()) {
  return db.prepare("UPDATE facts SET deleted_at = ? WHERE user_id = ? AND id = ? AND deleted_at IS NULL").bind(at, userId, id);
}

export async function deleteFact(db, userId, id) {
  mustChange(await softDeleteStmt(db, userId, id).run(), "Fact");
}

// ---------------------------------------------------------------- skills

export async function replaceSkills(db, userId, list) {
  const skills = cleanSkills(list);
  await db.batch([
    db.prepare("DELETE FROM skills WHERE user_id = ?").bind(userId),
    ...skills.map((s, i) => db.prepare("INSERT INTO skills (user_id, seq, skill) VALUES (?, ?, ?)").bind(userId, i + 1, s)),
  ]);
  return skills.length;
}

// ---------------------------------------------------------------- daily usage limits

/** Count one AI call; throws 429 when the user's daily limit is reached. */
export async function consumeQuota(db, userId, kind, limit) {
  const day = new Date().toISOString().slice(0, 10);
  const row = await db.prepare(
    `INSERT INTO usage (user_id, day, kind, count) VALUES (?, ?, ?, 1)
     ON CONFLICT(user_id, day, kind) DO UPDATE SET count = count + 1
     RETURNING count`,
  ).bind(userId, day, kind).first();
  if (row.count > limit) {
    throw new ApiError(429, "daily_limit",
      kind === "tailor"
        ? `You've used all ${limit} tailors for today. The limit resets at midnight UTC.`
        : kind === "cover_letter"
          ? `You've written all ${limit} cover letters for today. The limit resets at midnight UTC.`
          : `You've reached today's limit of ${limit} AI requests. It resets at midnight UTC.`);
  }
  return { used: row.count, limit };
}

/** Give back one call when the AI request failed, so failures don't eat the user's limit. */
export async function refundQuota(db, userId, kind) {
  const day = new Date().toISOString().slice(0, 10);
  await db.prepare("UPDATE usage SET count = MAX(count - 1, 0) WHERE user_id = ? AND day = ? AND kind = ?").bind(userId, day, kind).run();
}

export async function usageToday(db, userId) {
  const day = new Date().toISOString().slice(0, 10);
  const { results } = await db.prepare("SELECT kind, count FROM usage WHERE user_id = ? AND day = ?").bind(userId, day).all();
  return Object.fromEntries(results.map((r) => [r.kind, r.count]));
}

// ---------------------------------------------------------------- privacy: delete + export

// feedback includes copies of reported resume lines (owner decision 2026-12-12: deleted too).
const USER_TABLES = ["feedback", "email_tokens", "applications", "cover_letter_lines", "cover_letters", "resume_lines", "tailored_resumes", "job_postings", "profiles", "roles", "education", "facts", "skills", "usage", "sessions"];

/** Statements that permanently remove every row belonging to a user. */
export function deleteUserStatements(db, userId) {
  return [
    // sign-in links are keyed by email, so remove them before the users row goes
    db.prepare("DELETE FROM login_links WHERE email = (SELECT email FROM users WHERE id = ?)").bind(userId),
    // events are kept for aggregate stats, but anonymised (plan §5)
    db.prepare("UPDATE events SET user_id = NULL WHERE user_id = ?").bind(userId),
    ...USER_TABLES.map((t) => db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(userId)),
    db.prepare("DELETE FROM users WHERE id = ?").bind(userId),
  ];
}

/** Permanently delete a user and all their data, in one transaction. */
export async function deleteUserData(db, userId) {
  await db.batch(deleteUserStatements(db, userId));
}

/** Everything stored about a user, for "Download my data". */
export async function exportUserData(db, userId) {
  const [account, bank, usage, sessions] = await Promise.all([
    db.prepare("SELECT email, created_at, last_seen_at FROM users WHERE id = ?").bind(userId).first(),
    loadBank(db, userId),
    db.prepare("SELECT day, kind, count FROM usage WHERE user_id = ? ORDER BY day").bind(userId).all(),
    db.prepare("SELECT expires_at FROM sessions WHERE user_id = ? ORDER BY expires_at").bind(userId).all(),
  ]);
  const feedback = await db.prepare("SELECT type, message, page_url, status, created_at FROM feedback WHERE user_id = ? ORDER BY created_at").bind(userId).all();
  // Soft-deleted facts are still stored (erased 90 days after deletion), so they are exported too.
  const deleted = await db.prepare(`SELECT ${FACT_COLS}, deleted_at FROM facts WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY seq`).bind(userId).all();
  const saved = await exportResumes(db, userId);
  const letters = await exportCoverLetters(db, userId);
  const apps = await db.prepare("SELECT id, title, company, url, status, applied_at, status_updated_at, notes, outcome, outcome_prompt_sent_at, source, job_posting_id, resume_id, cover_letter_id, created_at FROM applications WHERE user_id = ? ORDER BY created_at").bind(userId).all();
  const prefs = await db.prepare("SELECT email_reminders FROM users WHERE id = ?").bind(userId).first();
  return {
    exportedAt: new Date().toISOString(),
    note: "Your account details, facts, jobs, tailored resumes, cover letters, job tracker and feedback. Not included: the activity log (email hello@backedbyfacts.com for it) and short-lived security records. Deleted facts are kept for 90 days, then erased. Job descriptions, tailored resumes, cover letters and your job tracker are kept until you delete them. Your resume files are never stored.",
    account: {
      email: account ? account.email : null,
      createdAt: account ? account.created_at : null,
      lastActiveAt: account ? account.last_seen_at : null,
    },
    profile: bank.profile,
    roles: bank.roles,
    education: bank.education,
    facts: bank.facts,
    deletedFacts: deleted.results.map((r) => ({ ...factView(r), deleted_at: r.deleted_at })),
    skills: bank.skills,
    aiUsage: usage.results,
    activeLogins: sessions.results.map((s) => ({ expiresAt: s.expires_at })),
    jobPostings: saved.jobPostings,
    tailoredResumes: saved.tailoredResumes,
    coverLetters: letters,
    applications: apps.results,
    emailReminders: prefs ? !!prefs.email_reminders : null,
    feedback: feedback.results,
  };
}
