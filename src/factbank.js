// Fact Bank: import (adds facts for review) and review actions (Phase 1).
// Every statement filters by user_id: another user's ids match nothing → 404.

import { bad, notFound, text } from "./http.js";
import { normText, parseDates, splitTitle } from "../public/shared/quality.js";
import { loose } from "./import-validate.js";
import {
  FACT_MAX, MAX_SKILLS, roleView, factView, getFact, insertFactStmt, softDeleteStmt, cleanMetrics,
} from "./db.js";

const MAX_IMPORT_FACTS = 300;
const clip = (s, n) => String(s || "").trim().slice(0, n);
const nowIso = () => new Date().toISOString();
const nextSeqOf = async (db, table, userId) =>
  (await db.prepare(`SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM ${table} WHERE user_id = ?`).bind(userId).first()).n;
const withScheme = (u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`);

/** Header fields from the redaction placeholders (we know which value is an email, phone or link). */
export function headerFromContacts(values) {
  const out = {};
  for (const [key, value] of values || []) {
    const v = String(value).trim();
    if (key.startsWith("[EMAIL") && !out.contact_email && v.length <= 254) out.contact_email = v;
    else if (key.startsWith("[PHONE") && !out.phone && v.length <= 40) out.phone = v;
    else if (key.startsWith("[LINK") && v.length <= 200) {
      if (/linkedin\.com\/in\//i.test(v)) out.linkedin_url = out.linkedin_url || withScheme(v);
      else out.portfolio_url = out.portfolio_url || withScheme(v);
    }
  }
  return out;
}

/**
 * Add a validated extraction to the bank, in one transaction.
 *   - roles matched to existing ones by org + job title; others created
 *   - facts saved as needs_review; ones already in the bank are skipped
 *   - education and skills added without duplicates
 *   - profile fields filled only where empty
 * @param v       output of validateImport (or a CSV template import)
 * @param opts    { source, header: headerFromContacts(...), confidence }
 */
export async function importIntoBank(db, userId, v, { source, header = {}, confidence = "needs_review" } = {}) {
  const [rolesRes, factsRes, eduRes, skillsRes, profile, roleSeq, factSeq, eduSeq] = await Promise.all([
    db.prepare("SELECT id, title, org, dates, start_date, end_date, org_unverified FROM roles WHERE user_id = ?").bind(userId).all(),
    db.prepare("SELECT text FROM facts WHERE user_id = ? AND deleted_at IS NULL").bind(userId).all(),
    db.prepare("SELECT text FROM education WHERE user_id = ?").bind(userId).all(),
    db.prepare("SELECT skill FROM skills WHERE user_id = ? ORDER BY seq").bind(userId).all(),
    db.prepare("SELECT name, contact, contact_email, phone, location, linkedin_url, portfolio_url FROM profiles WHERE user_id = ?").bind(userId).first(),
    nextSeqOf(db, "roles", userId), nextSeqOf(db, "facts", userId), nextSeqOf(db, "education", userId),
  ]);
  const stmts = [];

  // ---- roles: "R1".."Rn" in the extraction → existing or new ids
  const existing = rolesRes.results.map(roleView);
  const key = (title, org) => `${loose(title)}|${loose(org)}`;
  const byKey = new Map(existing.map((r) => [key(r.job_title, r.org), r.id]));
  const idMap = new Map();
  let rs = roleSeq;
  let rolesAdded = 0;
  (v.roles || []).forEach((r, i) => {
    const title = clip(r.title, 200) || clip(r.org, 200);
    if (!title) return;
    const org = r.title ? clip(r.org, 200) : "";
    const k = key(title, org);
    if (byKey.has(k)) { idMap.set(`R${i + 1}`, byKey.get(k)); return; }
    const id = `R${rs}`;
    const dates = clip(r.dates, 100);
    const { start, end } = parseDates(dates);
    stmts.push(db.prepare("INSERT INTO roles (user_id, id, seq, title, org, dates, start_date, end_date, org_unverified) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(userId, id, rs, title, org, dates, start, end, r.org_unverified ? 1 : 0));
    byKey.set(k, id);
    idMap.set(`R${i + 1}`, id);
    rs++;
    rolesAdded++;
  });

  // ---- facts
  const seen = new Set(factsRes.results.map((f) => normText(f.text)));
  let fs = factSeq;
  let added = 0;
  let skipped = 0;
  const tooLong = [];
  for (const f of (v.facts || []).slice(0, MAX_IMPORT_FACTS)) {
    const t = String(f.text || "").trim();
    if (!t) continue;
    if (t.length > FACT_MAX) { tooLong.push({ what: "fact", text: t.slice(0, 200), reason: "too_long" }); continue; }
    const n = normText(t);
    if (seen.has(n)) { skipped++; continue; }
    seen.add(n);
    let kind = f.kind;
    if (/^R\d+$/.test(kind)) kind = idMap.get(kind) || "G"; // role dropped → "other"
    else if (!["P", "C", "G"].includes(kind)) kind = "G";
    stmts.push(insertFactStmt(db, userId, fs, {
      kind, text: t, type: f.type, context_org: f.context_org, metrics: f.metrics, skills: f.skills, source, confidence,
    }));
    fs++;
    added++;
  }

  // ---- education
  const eduSeen = new Set(eduRes.results.map((e) => normText(e.text)));
  let es = eduSeq;
  for (const e of v.education || []) {
    const t = clip(e.text, 300);
    if (!t || eduSeen.has(normText(t))) continue;
    eduSeen.add(normText(t));
    stmts.push(db.prepare("INSERT INTO education (user_id, id, seq, text, dates) VALUES (?, ?, ?, ?, ?)").bind(userId, `E${es}`, es, t, clip(e.dates, 100)));
    es++;
  }

  // ---- skills (keep order, no duplicates ignoring case)
  const have = skillsRes.results.map((r) => r.skill);
  const haveLower = new Set(have.map((s) => s.toLowerCase()));
  let skillsAdded = 0;
  for (const s of v.skills || []) {
    const t = clip(s, 80);
    if (!t || haveLower.has(t.toLowerCase()) || have.length + skillsAdded >= MAX_SKILLS) continue;
    haveLower.add(t.toLowerCase());
    stmts.push(db.prepare("INSERT INTO skills (user_id, seq, skill) VALUES (?, ?, ?)").bind(userId, have.length + skillsAdded + 1, t));
    skillsAdded++;
  }

  // ---- profile: fill empty fields only
  const name = clip(v.profile && v.profile.name, 120);
  const structured = ["contact_email", "phone", "linkedin_url", "portfolio_url"];
  if (!profile) {
    const anyHeader = structured.some((k) => header[k]);
    stmts.push(db.prepare("INSERT INTO profiles (user_id, name, contact, contact_email, phone, linkedin_url, portfolio_url) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(userId, name, anyHeader ? "" : clip(v.profile && v.profile.contact, 300), header.contact_email || null, header.phone || null, header.linkedin_url || null, header.portfolio_url || null));
  } else {
    const sets = [];
    const args = [];
    if (!profile.name && name) { sets.push("name = ?"); args.push(name); }
    for (const k of structured) if (!profile[k] && header[k]) { sets.push(`${k} = ?`); args.push(header[k]); }
    if (sets.length) stmts.push(db.prepare(`UPDATE profiles SET ${sets.join(", ")} WHERE user_id = ?`).bind(...args, userId));
  }

  if (stmts.length) await db.batch(stmts); // all or nothing
  const reviewCount = (await db.prepare("SELECT COUNT(*) AS n FROM facts WHERE user_id = ? AND deleted_at IS NULL AND confidence = 'needs_review'").bind(userId).first()).n;
  return { added, skipped, rolesAdded, skillsAdded, tooLong, reviewCount };
}

// ---------------------------------------------------------------- review (1b)

const GROUPS = [["P", "Projects"], ["C", "Certifications"], ["G", "Other background"]];

/** Facts waiting for review, grouped by job (newest import order), then P / C / G. */
export async function reviewList(db, userId) {
  const [roles, facts] = await Promise.all([
    db.prepare("SELECT id, title, org, dates, start_date, end_date, org_unverified FROM roles WHERE user_id = ? ORDER BY seq").bind(userId).all(),
    db.prepare("SELECT * FROM facts WHERE user_id = ? AND deleted_at IS NULL AND confidence = 'needs_review' ORDER BY seq").bind(userId).all(),
  ]);
  const list = facts.results.map(factView);
  const groups = [];
  for (const r of roles.results.map(roleView)) {
    const fs = list.filter((f) => f.kind === r.id);
    if (fs.length) groups.push({ kind: r.id, title: r.job_title, org: r.org, dates: r.dates, org_unverified: r.org_unverified, facts: fs });
  }
  for (const [kind, title] of GROUPS) {
    const fs = list.filter((f) => f.kind === kind);
    if (fs.length) groups.push({ kind, title, org: "", dates: "", org_unverified: false, facts: fs });
  }
  const placed = new Set(groups.flatMap((g) => g.facts.map((f) => f.id)));
  const strays = list.filter((f) => !placed.has(f.id));
  if (strays.length) groups.push({ kind: "G", title: "Other background", org: "", dates: "", org_unverified: false, facts: strays });
  return { count: list.length, groups };
}

function idList(ids, min, max) {
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string" && /^F\d+$/.test(x))) throw bad("ids must be a list of fact ids", "ids");
  const uniq = [...new Set(ids)];
  if (uniq.length < min) throw bad(`Choose at least ${min} fact${min > 1 ? "s" : ""}`, "ids");
  if (uniq.length > max) throw bad(`At most ${max} facts at once`, "ids");
  return uniq;
}

/** Load all live facts by id for this user; 404 (nothing changed) if any is missing. */
async function liveFacts(db, userId, ids) {
  const rows = await db.prepare(`SELECT * FROM facts WHERE user_id = ? AND deleted_at IS NULL AND id IN (${ids.map(() => "?").join(", ")})`).bind(userId, ...ids).all();
  if (rows.results.length !== ids.length) throw notFound("Fact");
  const byId = new Map(rows.results.map((r) => [r.id, factView(r)]));
  return ids.map((id) => byId.get(id));
}

/** Confirm facts (e.g. "Confirm all" for one group). Doesn't change versions. */
export async function confirmFacts(db, userId, ids) {
  const list = idList(ids, 1, 300);
  await liveFacts(db, userId, list);
  await db.batch(list.map((id) => db.prepare("UPDATE facts SET confidence = 'confirmed' WHERE user_id = ? AND id = ? AND deleted_at IS NULL").bind(userId, id)));
  return list.length;
}

const uniqBy = (arr, k) => [...new Map(arr.map((x) => [k(x), x])).values()];

/** Merge 2+ facts of the same group into one confirmed fact with the user's text. */
export async function mergeFacts(db, userId, body) {
  const ids = idList(body && body.ids, 2, 20);
  const t = text(body && body.text, "text", "Merged fact", FACT_MAX);
  const facts = await liveFacts(db, userId, ids);
  if (new Set(facts.map((f) => f.kind)).size > 1) throw bad("You can only merge facts from the same job or section", "ids");
  const seq = await nextSeqOf(db, "facts", userId);
  const first = facts[0];
  const at = nowIso();
  await db.batch([
    ...ids.map((id) => softDeleteStmt(db, userId, id, at)),
    insertFactStmt(db, userId, seq, {
      kind: first.kind, text: t, type: first.type, context_org: first.context_org, evidence_url: first.evidence_url,
      metrics: uniqBy(facts.flatMap((f) => f.metrics), (m) => `${m.value}|${m.unit}`),
      skills: [...new Set(facts.flatMap((f) => f.skills))],
      source: first.source, confidence: "confirmed",
    }),
  ]);
  return `F${seq}`;
}

/** Split one fact into 2+ confirmed facts with the user's texts. */
export async function splitFact(db, userId, id, body) {
  const texts = body && body.texts;
  if (!Array.isArray(texts) || texts.length < 2 || texts.length > 10) throw bad("Write 2 to 10 facts", "texts");
  const clean = texts.map((x, i) => text(x, `texts[${i}]`, "Fact text", FACT_MAX));
  const f = await getFact(db, userId, id);
  const seq = await nextSeqOf(db, "facts", userId);
  const at = nowIso();
  const has = (txt, s) => txt.toLowerCase().includes(String(s).toLowerCase());
  await db.batch([
    softDeleteStmt(db, userId, id, at),
    ...clean.map((t, i) => insertFactStmt(db, userId, seq + i, {
      kind: f.kind, text: t, type: f.type, context_org: f.context_org, evidence_url: f.evidence_url,
      metrics: f.metrics.filter((m) => has(t, m.value)),
      skills: f.skills.filter((s) => has(t, s)),
      source: f.source, confidence: "confirmed",
    })),
  ]);
  return clean.map((_, i) => `F${seq + i}`);
}

/** "Add a number" nudge answer: stored exactly as typed. Bumps the version. */
export async function addMetric(db, userId, id, body) {
  const [m] = cleanMetrics([body && typeof body === "object" ? body : {}]);
  const f = await getFact(db, userId, id);
  if (f.metrics.length >= 10) throw bad("This fact already has 10 numbers", "value");
  await db.prepare("UPDATE facts SET metrics = ?, version = version + 1, updated_at = ? WHERE user_id = ? AND id = ? AND deleted_at IS NULL")
    .bind(JSON.stringify([...f.metrics, m]), nowIso(), userId, id).run();
  return m;
}

export async function dismissNudge(db, userId, id) {
  await getFact(db, userId, id);
  await db.prepare("UPDATE facts SET nudge_dismissed = 1 WHERE user_id = ? AND id = ?").bind(userId, id).run();
}

