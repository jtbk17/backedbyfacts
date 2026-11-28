// Anti-fabrication validation — pure functions, no I/O.
//
// Rules (enforced here in code, independent of any prompt):
//  1. Every line must cite >= 1 existing fact id, or it is dropped.
//  2. Role bullets may only cite facts of that role; projects only "P";
//     certifications only "C"; summary any kind. Off-kind citations are
//     removed; a line left with no valid citation is dropped.
//  3. Every number in a line must appear in its (remaining) cited facts.
//     Otherwise the line is replaced by its first cited fact's text and
//     marked reverted.
//  4. Skills must exactly match (after trimming) the user's stored skills.
//  5. Requirements with no valid evidence are forced to "gap".
//  6. Identity (name, contact, role titles/dates, education) is taken from
//     the stored bank — nothing from the model's output is used for it.
//  7. Injection defense: a line is also reverted if it contains a link or
//     email address not in its cited facts, repeats a chunk of the AI's own
//     instructions (prompt leak), or is longer than MAX_LINE characters.

import { extractNumbers, sourceNumbers } from "../public/shared/numbers.js";
import { evidenceText } from "../public/shared/quality.js";

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v.trim() : "");
const STATUSES = ["match", "partial", "gap"];
export const MAX_LINE = 400;
const SHINGLE = 6; // words in a row that count as copying the instructions

/** True when every number in `text` appears in at least one of `factTexts`. */
export function numbersContained(text, factTexts) {
  const have = new Set(factTexts.flatMap((t) => sourceNumbers(t)));
  return extractNumbers(text).every((n) => have.has(n));
}

const STRICT_LINK = /\b(?:https?:\/\/|www\.)[^\s<>"']+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const BARE_DOMAIN = /\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io|ai|co|me|app|dev|xyz|info|link|ly)(?:\/[^\s<>"']*)?\b/;

/**
 * Links and email addresses in `text`, lowercased, trailing punctuation removed.
 * `bare` also catches domain-like words without http/www (e.g. "evil.com").
 */
export function extractLinks(text, bare = true) {
  const re = new RegExp(bare ? `${STRICT_LINK.source}|${BARE_DOMAIN.source}` : STRICT_LINK.source, "gi");
  return (String(text || "").match(re) || []).map((s) => s.toLowerCase().replace(/[.,;:!?)\]]+$/, ""));
}

/** True when every link/email in `text` appears in one of `factTexts`. */
export function linksContained(text, factTexts) {
  const facts = factTexts.join(" ").toLowerCase();
  return extractLinks(text).every((l) => facts.includes(l));
}

const words = (t) => String(t || "").toLowerCase().match(/[a-z0-9]+/g) || [];

/** Build a detector for text that copies runs of SHINGLE+ words from `secret`. */
export function makeLeakDetector(secret) {
  const w = words(secret);
  const set = new Set();
  for (let i = 0; i + SHINGLE <= w.length; i++) set.add(w.slice(i, i + SHINGLE).join(" "));
  return (text) => {
    if (!set.size) return false;
    const t = words(text);
    for (let i = 0; i + SHINGLE <= t.length; i++) if (set.has(t.slice(i, i + SHINGLE).join(" "))) return true;
    return false;
  };
}

/** Filter skill items to exact stored matches. Returns kept groups + removed items. */
export function filterSkills(groups, storedSkills) {
  const stored = new Set(arr(storedSkills).map((s) => String(s).trim()));
  const seen = new Set();
  const removed = [];
  const kept = [];
  for (const g of arr(groups)) {
    if (!g || typeof g !== "object") continue;
    const items = [];
    for (const raw of arr(g.items)) {
      const item = str(raw);
      if (!item) continue;
      if (!stored.has(item)) { removed.push(item); continue; }
      if (seen.has(item)) continue;
      seen.add(item);
      items.push(item);
    }
    if (items.length) kept.push({ group: str(g.group), items });
  }
  return { groups: kept, removed };
}

/** Fit score: round(100 * (match + 0.5*partial) / total); null when no requirements. */
export function fitScore(requirements) {
  const reqs = arr(requirements);
  if (reqs.length === 0) return null;
  let pts = 0;
  for (const r of reqs) pts += r.status === "match" ? 1 : r.status === "partial" ? 0.5 : 0;
  return Math.floor((100 * pts) / reqs.length + 0.5);
}

/**
 * Validate a model's tailor output against the user's bank.
 *
 * @param {object} output  parsed model JSON (any shape — treated defensively)
 * @param {object} bank    { profile, roles:[{id,title,dates}], education:[{text,dates}],
 *                           facts:[{id,kind,text}], skills:[string] }
 * @param {object} [opts]  { guardText }: the AI's instructions; lines copying
 *                         them are treated as a prompt leak (rule 7)
 * @returns {object} the resume model: identity, summary, roles, projects,
 *                   certifications, skills, requirements, fitScore, integrity
 */
export function validateTailor(output, bank, opts = {}) {
  const out = output && typeof output === "object" && !Array.isArray(output) ? output : {};
  const leaks = makeLeakDetector(opts.guardText || "");
  // Free-text fields that aren't resume lines (job title, requirement text,
  // skill group names): blank them if they carry links or copied instructions.
  const safeText = (v, max) => {
    const t = str(v);
    return t.length > max || extractLinks(t, false).length > 0 || leaks(t) ? "" : t;
  };
  const facts = new Map(arr(bank.facts).map((f) => [f.id, f]));
  const integrity = { verified: 0, reverted: 0, dropped: 0, removedSkills: [] };

  // Rules 1–3 for one line. `allowKind(kind)` decides which fact kinds may be cited.
  function checkLine(line, allowKind) {
    const text = str(line && line.text);
    const cited = [...new Set(arr(line && line.facts).map((x) => str(String(x))))];
    const valid = cited.filter((id) => facts.has(id) && allowKind(facts.get(id).kind));
    if (!text || valid.length === 0) {
      integrity.dropped += 1;
      return null;
    }
    const factTexts = valid.map((id) => facts.get(id).text);
    // Numbers the user added as metrics (Phase 1 nudges) count as evidence too.
    const evidence = valid.map((id) => evidenceText(facts.get(id)));
    const ok = text.length <= MAX_LINE
      && numbersContained(text, evidence)
      && linksContained(text, factTexts)
      && !leaks(text);
    if (ok) {
      integrity.verified += 1;
      return { text, facts: valid, reverted: false };
    }
    integrity.reverted += 1;
    return { text: factTexts[0], facts: valid, reverted: true };
  }
  const checkAll = (lines, allowKind) => arr(lines).map((l) => checkLine(l, allowKind)).filter(Boolean);

  const summary = checkAll(out.summary, () => true);

  // Bullets grouped by stored role id. Unknown role ids → all bullets dropped.
  const bulletsByRole = new Map();
  for (const entry of arr(out.roles)) {
    const roleId = str(entry && (entry.role ?? entry.roleId));
    const known = arr(bank.roles).some((r) => r.id === roleId);
    const lines = checkAll(entry && entry.bullets, (kind) => known && kind === roleId);
    if (known && lines.length) bulletsByRole.set(roleId, [...(bulletsByRole.get(roleId) || []), ...lines]);
  }
  // Rule 6: every stored role, in stored order, with stored title + dates.
  const roles = arr(bank.roles).map((r) => ({
    id: r.id, title: r.title, dates: r.dates, bullets: bulletsByRole.get(r.id) || [],
  }));

  const projects = checkAll(out.projects, (k) => k === "P");
  const certifications = checkAll(out.certifications, (k) => k === "C");

  const skillResult = filterSkills(out.skills, bank.skills);
  integrity.removedSkills = skillResult.removed;
  for (const g of skillResult.groups) g.group = safeText(g.group, 60) || "Skills";

  // Rule 5: evidence must exist; otherwise "gap".
  const requirements = arr(out.requirements)
    .filter((r) => r && typeof r === "object" && safeText(r.need, 200))
    .slice(0, 30)
    .map((r) => {
      const ev = [...new Set(arr(r.facts).map((x) => str(String(x))))].filter((id) => facts.has(id));
      let status = STATUSES.includes(r.status) ? r.status : "partial";
      if (ev.length === 0) status = "gap";
      return { need: safeText(r.need, 200), status, note: safeText(r.note, 300), facts: ev };
    });

  return {
    job: safeText(out.job, 120),
    identity: {
      name: bank.profile ? bank.profile.name : "",
      contact: bank.profile ? (bank.profile.header ?? bank.profile.contact) : "",
      education: arr(bank.education).map((e) => ({ text: e.text, dates: e.dates })),
    },
    summary,
    roles,
    projects,
    certifications,
    skills: skillResult.groups,
    requirements,
    fitScore: fitScore(requirements),
    integrity,
  };
}
