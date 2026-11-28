// D1 access. EVERY statement filters by user_id, so a user can only ever
// read or write their own rows; another user's id simply matches nothing
// and surfaces as 404.

import { ApiError, bad, notFound, text } from "./http.js";

export const FACT_MAX = 500;
const LIMITS = { name: 120, contact: 300, title: 200, dates: 100, edu: 300, skill: 80 };
export const MAX_SKILLS = 100;

// ---------------------------------------------------------------- reads

export async function loadBank(db, userId) {
  const [profile, roles, education, facts, skills] = await Promise.all([
    db.prepare("SELECT name, contact, contact_email, phone, location, linkedin_url, portfolio_url FROM profiles WHERE user_id = ?").bind(userId).first(),
    db.prepare("SELECT id, title, dates FROM roles WHERE user_id = ? ORDER BY seq").bind(userId).all(),
    db.prepare("SELECT id, text, dates FROM education WHERE user_id = ? ORDER BY seq").bind(userId).all(),
    db.prepare("SELECT id, kind, text FROM facts WHERE user_id = ? ORDER BY seq").bind(userId).all(),
    db.prepare("SELECT skill FROM skills WHERE user_id = ? ORDER BY seq").bind(userId).all(),
  ]);
  return {
    profile: profileView(profile),
    roles: roles.results,
    education: education.results,
    facts: facts.results,
    skills: skills.results.map((r) => r.skill),
  };
}

// ---------------------------------------------------------------- validation helpers

const role = (r, f = "role") => ({
  title: text(r && r.title, `${f}.title`, "Role title", LIMITS.title),
  dates: text(r && r.dates, `${f}.dates`, "Role dates", LIMITS.dates),
});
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

export async function addRole(db, userId, body) {
  const r = role(body);
  const seq = await nextSeq(db, "roles", userId);
  const id = `R${seq}`;
  await db.prepare("INSERT INTO roles (user_id, id, seq, title, dates) VALUES (?, ?, ?, ?, ?)").bind(userId, id, seq, r.title, r.dates).run();
  return id;
}

export async function updateRole(db, userId, id, body) {
  const r = role(body);
  mustChange(await db.prepare("UPDATE roles SET title = ?, dates = ? WHERE user_id = ? AND id = ?").bind(r.title, r.dates, userId, id).run(), "Role");
}

export async function deleteRole(db, userId, id) {
  const { n } = await db.prepare("SELECT COUNT(*) AS n FROM facts WHERE user_id = ? AND kind = ?").bind(userId, id).first();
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

export async function addFact(db, userId, body) {
  const t = factText(body && body.text);
  const k = factKind(body && body.kind, await roleIds(db, userId));
  const seq = await nextSeq(db, "facts", userId);
  const id = `F${seq}`;
  await db.prepare("INSERT INTO facts (user_id, id, seq, kind, text) VALUES (?, ?, ?, ?, ?)").bind(userId, id, seq, k, t).run();
  return id;
}

export async function updateFact(db, userId, id, body) {
  const t = factText(body && body.text);
  const k = factKind(body && body.kind, await roleIds(db, userId));
  mustChange(await db.prepare("UPDATE facts SET kind = ?, text = ? WHERE user_id = ? AND id = ?").bind(k, t, userId, id).run(), "Fact");
}

export async function deleteFact(db, userId, id) {
  mustChange(await db.prepare("DELETE FROM facts WHERE user_id = ? AND id = ?").bind(userId, id).run(), "Fact");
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

// ---------------------------------------------------------------- onboarding save

/**
 * Replace the user's whole bank with reviewed onboarding data, atomically.
 * Facts reference roles by their review ids (R1, R2... in the order given);
 * everything is validated before anything is written.
 */
export async function saveOnboarding(db, userId, body) {
  const b = body && typeof body === "object" ? body : {};
  const name = text(b.profile && b.profile.name, "profile.name", "Name", LIMITS.name);
  const contact = text(b.profile && b.profile.contact, "profile.contact", "Contact line", LIMITS.contact);
  const roles = (Array.isArray(b.roles) ? b.roles : []).map((r, i) => ({ reviewId: r && r.id, ...role(r, `roles[${i}]`) }));
  const education = (Array.isArray(b.education) ? b.education : []).map((e, i) => edu(e, `education[${i}]`));
  const skills = cleanSkills(Array.isArray(b.skills) ? b.skills : []);

  // review id → new sequential id
  const idMap = new Map(roles.map((r, i) => [typeof r.reviewId === "string" ? r.reviewId : `R${i + 1}`, `R${i + 1}`]));
  const facts = (Array.isArray(b.facts) ? b.facts : []).map((f, i) => {
    const t = factText(f && f.text, `facts[${i}].text`);
    const raw = f && typeof f.kind === "string" ? f.kind.trim() : "";
    const kind = idMap.has(raw) ? idMap.get(raw) : factKind(raw, [], `facts[${i}].kind`);
    return { text: t, kind };
  });

  const stmts = ["profiles", "roles", "education", "facts", "skills"].map((t) =>
    db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(userId));
  stmts.push(db.prepare("INSERT INTO profiles (user_id, name, contact) VALUES (?, ?, ?)").bind(userId, name, contact));
  roles.forEach((r, i) => stmts.push(db.prepare("INSERT INTO roles (user_id, id, seq, title, dates) VALUES (?, ?, ?, ?, ?)").bind(userId, `R${i + 1}`, i + 1, r.title, r.dates)));
  education.forEach((e, i) => stmts.push(db.prepare("INSERT INTO education (user_id, id, seq, text, dates) VALUES (?, ?, ?, ?, ?)").bind(userId, `E${i + 1}`, i + 1, e.text, e.dates)));
  facts.forEach((f, i) => stmts.push(db.prepare("INSERT INTO facts (user_id, id, seq, kind, text) VALUES (?, ?, ?, ?, ?)").bind(userId, `F${i + 1}`, i + 1, f.kind, f.text)));
  skills.forEach((s, i) => stmts.push(db.prepare("INSERT INTO skills (user_id, seq, skill) VALUES (?, ?, ?)").bind(userId, i + 1, s)));
  await db.batch(stmts); // one transaction: all or nothing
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

const USER_TABLES = ["profiles", "roles", "education", "facts", "skills", "usage", "sessions"];

/** Statements that permanently remove every row belonging to a user. */
export function deleteUserStatements(db, userId) {
  return [
    // sign-in links are keyed by email, so remove them before the users row goes
    db.prepare("DELETE FROM login_links WHERE email = (SELECT email FROM users WHERE id = ?)").bind(userId),
    // events and feedback are kept for aggregate stats, but anonymised (plan §5)
    db.prepare("UPDATE events SET user_id = NULL WHERE user_id = ?").bind(userId),
    db.prepare("UPDATE feedback SET user_id = NULL WHERE user_id = ?").bind(userId),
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
  return {
    exportedAt: new Date().toISOString(),
    note: "This is everything Backed by Facts stores about you. Tailored resumes, job descriptions and pasted resume text are never stored.",
    account: {
      email: account ? account.email : null,
      createdAt: account ? account.created_at : null,
      lastActiveAt: account ? account.last_seen_at : null,
    },
    profile: bank.profile,
    roles: bank.roles,
    education: bank.education,
    facts: bank.facts,
    skills: bank.skills,
    aiUsage: usage.results,
    activeLogins: sessions.results.map((s) => ({ expiresAt: s.expires_at })),
    feedback: feedback.results,
  };
}
