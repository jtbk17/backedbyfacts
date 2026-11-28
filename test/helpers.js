// Shared test helpers.

import { parseDates } from "../public/shared/quality.js";

/**
 * Replace a user's bank with `body` (profile, roles, education, facts, skills),
 * the way the old onboarding save did. Test-only: the app itself only ever
 * ADDS facts (Phase 1). Facts are confirmed unless they say otherwise.
 *   roles: [{ id: "R1", title, dates, org? }]   facts: [{ kind, text, ...fields }]
 */
export async function seedBank(db, email, body) {
  const user = await db.prepare("SELECT id FROM users WHERE email = ?").bind(email.toLowerCase()).first();
  if (!user) throw new Error(`seedBank: no user ${email}`);
  const uid = user.id;
  const b = body || {};
  const at = new Date().toISOString();
  const stmts = ["profiles", "roles", "education", "facts", "skills"].map((t) => db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(uid));
  const p = b.profile || {};
  stmts.push(db.prepare("INSERT INTO profiles (user_id, name, contact, contact_email, phone, location, linkedin_url, portfolio_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(uid, p.name || "", p.contact || "", p.email || null, p.phone || null, p.location || null, p.linkedin_url || null, p.portfolio_url || null));
  const idMap = new Map();
  (b.roles || []).forEach((r, i) => {
    idMap.set(r.id || `R${i + 1}`, `R${i + 1}`);
    const d = parseDates(r.dates || ""); // like the app's own addRole
    stmts.push(db.prepare("INSERT INTO roles (user_id, id, seq, title, org, dates, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(uid, `R${i + 1}`, i + 1, r.title, r.org ?? null, r.dates || "", d.start, d.end));
  });
  (b.education || []).forEach((e, i) => stmts.push(db.prepare("INSERT INTO education (user_id, id, seq, text, dates) VALUES (?, ?, ?, ?, ?)").bind(uid, `E${i + 1}`, i + 1, e.text, e.dates || "")));
  (b.facts || []).forEach((f, i) => stmts.push(db.prepare(
    `INSERT INTO facts (user_id, id, seq, kind, text, type, metrics, skills, source, confidence, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(uid, `F${i + 1}`, i + 1, idMap.get(f.kind) || f.kind, f.text, f.type || "achievement",
    JSON.stringify(f.metrics || []), JSON.stringify(f.skills || []), f.source || "manual", f.confidence || "confirmed", at, at)));
  (b.skills || []).forEach((s, i) => stmts.push(db.prepare("INSERT INTO skills (user_id, seq, skill) VALUES (?, ?, ?)").bind(uid, i + 1, s)));
  await db.batch(stmts);
  return uid;
}
