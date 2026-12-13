// The provenance checker (Phase 2a). Deterministic code, never an AI call.
//
// Every resume line the AI writes goes through checkLine() before anyone sees
// it, and again on every export. A claim line is `valid` only when everything
// it says is backed by the facts it cites; otherwise it is `flagged` with a
// reason. Nothing is silently rewritten or dropped.
//
// Checks, in order (a line gets the first reason found):
//   1. no source          — no cited fact that is this user's, confirmed and not deleted
//   2. boilerplate        — boilerplate with a number or a named term becomes a claim
//   3. mixed context      — cited facts from two employers/orgs, or a fact under the wrong section
//   4. number not in source
//   5. date mismatch      — a year outside the cited facts' dates (and not in their text)
//   6. unsupported term   — an org, job title, tool or skill not in the cited facts
//   6a. unsupported scope — scope/ownership word or unquantified result not in cited facts
//   7. unexpected content — a link/email not in the facts, copied instructions, too long
//
// The job description is never evidence: nothing here reads it.

import { numberSpans, sourceNumbers } from "../public/shared/numbers.js";
import { evidenceText } from "../public/shared/quality.js";
import { makeAliasIndex, canon, mentionsSkill, phraseRe } from "../public/shared/aliases.js";
import { findTerms } from "../public/shared/terms.js";
import { linksContained, makeLeakDetector, MAX_LINE } from "./validate.js";

export const KINDS = ["claim", "heading", "contact", "boilerplate"];
export const REASONS = {
  noSource: "no source",
  mixed: "mixed context",
  number: "number not in source",
  date: "date mismatch",
  term: "unsupported term",
  scope: "unsupported scope",
  unexpected: "unexpected content",
};

// Scope/ownership word groups (Rule 6a-A). Each group shares a stem; a scope word
// in a resume line is allowed only when at least one cited fact — including role
// title and org text from evidenceOf — uses any word from the same group.
//
// False-positive trade-off: evidenceOf includes the role's job title, so a title
// such as "Team Lead" or "Operations Manager" lets lines for that role use "led"
// or "managed". This is intentional — the title confirms seniority. The edge case
// is a company whose name contains a scope word (e.g. "Pioneer Corp"): its org
// string in the evidence would allow "pioneered" in a line for that role. Those
// are rare; treat any such false positive as a user_override candidate.
const SCOPE_GROUPS = [
  ["lead", "led", "leading"],
  ["manage", "managed", "managing", "manager"],
  ["oversee", "oversaw", "overseeing"],
  ["supervise", "supervised", "supervising"],
  ["direct", "directed", "directing", "director"],
  ["head", "headed"],
  ["spearhead", "spearheaded", "spearheading"],
  ["own", "owned", "owning"],
  ["build", "built", "building"],
  ["develop", "developed", "developing"],
  ["create", "created", "creating"],
  ["design", "designed", "designing"],
  ["launch", "launched", "launching"],
  ["establish", "established", "establishing"],
  ["streamline", "streamlined", "streamlining"],
  ["optimise", "optimised", "optimising", "optimize", "optimized", "optimizing"],
  ["overhaul", "overhauled", "overhauling"],
  ["transform", "transformed", "transforming"],
  ["pioneer", "pioneered", "pioneering"],
  ["end-to-end"],
];
// word → group index (built at module load; never changes at runtime)
const SCOPE_MAP = new Map(SCOPE_GROUPS.flatMap((g, i) => g.map((w) => [w, i])));

// Result words for Rule 6a-B: a claimed outcome (e.g. "reducing food waste") is
// allowed only when the cited fact also states a result word or carries a
// number/metric that could back the claim.
const RESULT_WORDS = new Set([
  "reduced", "reduce", "reducing",
  "cut", "cuts", "cutting",
  "saved", "save", "saving", "savings",
  "improved", "improve", "improving",
  "increased", "increase", "increasing",
  "boosted", "boost", "boosting",
  "lowered", "lower", "lowering",
  "eliminated", "eliminate", "eliminating",
  "minimised", "minimized", "minimise", "minimize", "minimising", "minimizing",
  "maximised", "maximized", "maximise", "maximize", "maximising", "maximizing",
]);

// Tokens the scope/result checks operate on: "end-to-end" kept as a unit.
const scopeTokens = (text) => (String(text || "").toLowerCase().match(/\bend-to-end\b|[a-z]+/g) || []);

/**
 * Rules 6a-A and 6a-B: scope/ownership word and unquantified result.
 * Returns the offending word to use as flag_detail, or null if the line is clean.
 */
function checkScope(lineText, evidenceAll) {
  const lineToks = scopeTokens(lineText);
  const evToks = scopeTokens(evidenceAll);
  // Rule A: a scope/ownership word with no word from the same group in the cited facts.
  for (const tok of lineToks) {
    const gIdx = SCOPE_MAP.get(tok);
    if (gIdx === undefined) continue;
    if (evToks.some((e) => SCOPE_MAP.get(e) === gIdx)) continue;
    return tok;
  }
  // Rule B: a result word with neither a result word nor a non-year number in the cited facts.
  // Role date ranges (e.g. "2023 – 2024") always provide year numbers; excluding them avoids
  // treating role dates as metric backing for a result claim.
  const evHasResult = evToks.some((e) => RESULT_WORDS.has(e));
  const evHasNumber = sourceNumbers(evidenceAll).some((v) => !/^(?:19|20)\d{2}$/.test(v));
  if (!evHasResult && !evHasNumber) {
    for (const tok of lineToks) {
      if (RESULT_WORDS.has(tok)) return tok;
    }
  }
  return null;
}

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v.trim() : "");
const YEAR = /^(?:19|20)\d\d$/;
const yearOf = (d) => { const m = /^(\d{4})/.exec(String(d || "")); return m ? Number(m[1]) : null; };

let defaultAliases = null;

/**
 * Everything the checker needs about one user, built once per request.
 * `bank` must be loadBank(db, uid, { forTailoring: true }): only this user's
 * confirmed, live facts. A fact id not in it (another user's, deleted, waiting
 * for review, made up) is simply unknown, so it can never leak or be used.
 */
export function makeContext(bank, opts = {}) {
  const aliases = opts.aliases || (defaultAliases ||= makeAliasIndex());
  const roles = new Map(arr(bank.roles).map((r) => [r.id, r]));
  const facts = new Map(arr(bank.facts)
    .filter((f) => f.confidence === undefined || f.confidence === "confirmed")
    .map((f) => [f.id, f]));
  const orgs = new Set();
  const titles = new Set();
  for (const r of roles.values()) {
    if (str(r.org)) orgs.add(str(r.org));
    if (str(r.job_title)) titles.add(str(r.job_title));
  }
  for (const f of facts.values()) if (str(f.context_org)) orgs.add(str(f.context_org));
  // Cover letters (Phase 4): the job's own company and title may be named without a fact.
  // Exact (case-insensitive) occurrences are blanked out before the name and term checks;
  // anything else that looks like a name still needs a fact.
  const allow = arr(opts.allow).map(str).filter((t) => t.length >= 2).sort((a, b) => b.length - a.length);
  const mask = (text) => allow.reduce((t, a) => t.replace(phraseRe(a), (m) => " ".repeat(m.length)), text);
  return {
    facts, roles, aliases, mask,
    vocab: { aliases, orgs: [...orgs], titles: [...titles] },
    leaks: makeLeakDetector(opts.guardText || ""),
    currentYear: opts.currentYear || new Date().getUTCFullYear(),
  };
}

/** The org a fact belongs to: its role's org, or its own context_org. "" = none. */
export function contextOf(fact, ctx) {
  const role = ctx.roles.get(fact.kind);
  return str(role ? role.org : fact.context_org).toLowerCase();
}

/** All text that may back a line citing `fact`. */
export function evidenceOf(fact, ctx) {
  const role = ctx.roles.get(fact.kind);
  return [
    evidenceText(fact),
    arr(fact.skills).join(", "),
    str(fact.context_org),
    role ? [role.org, role.job_title, role.title, role.dates].filter(Boolean).join(" · ") : "",
  ].filter(Boolean).join("\n");
}

/** [startYear, endYear] for a fact: from its role, else years in its text. null = no dates. */
function yearsOf(fact, ctx) {
  const role = ctx.roles.get(fact.kind);
  if (role && yearOf(role.start_date)) {
    const start = yearOf(role.start_date);
    const end = role.end_date ? yearOf(role.end_date) : ctx.currentYear; // no end = present
    return [start, Math.max(start, end || start)];
  }
  const ys = sourceNumbers(fact.text).filter((n) => YEAR.test(n)).map(Number);
  return ys.length ? [Math.min(...ys), Math.max(...ys)] : null;
}

/** Which fact kinds may be cited in a section. */
function sectionAllows(section, kind) {
  const s = str(section);
  if (s.startsWith("role:")) return kind === s.slice(5);
  if (s === "projects") return kind === "P";
  if (s === "certifications") return kind === "C";
  return true; // summary, or unknown section: any kind
}

const masked = (text, ctx) => (ctx.mask ? ctx.mask(text) : text);
const flag = (reason, detail, base) => ({ ...base, status: "flagged", flag_reason: reason, flag_detail: detail || null });

/**
 * Check one line.
 * @param {{text, kind, fact_ids, section}} line
 * @returns {{kind, fact_ids, fact_versions, status, flag_reason, flag_detail}}
 */
export function checkLine(line, ctx) {
  const text = str(line && line.text);
  let kind = KINDS.includes(line && line.kind) ? line.kind : "claim";
  // Headings and contact lines are built from the user's profile, never taken
  // from the AI; one the AI wrote is checked as a claim.
  if (kind === "heading" || kind === "contact") kind = "claim";
  const cited = [...new Set(arr(line && line.fact_ids).map((x) => str(String(x))).filter(Boolean))];
  const facts = cited.map((id) => ctx.facts.get(id)).filter(Boolean);
  const base = { kind, fact_ids: facts.map((f) => f.id), fact_versions: facts.map((f) => f.version ?? 1) };

  // 2. Boilerplate may not carry any claim.
  if (kind === "boilerplate") {
    const claimy = numberSpans(text).length > 0 || findTerms(masked(text, ctx), ctx.vocab).length > 0;
    if (!claimy && text.length <= MAX_LINE && !ctx.leaks(text) && linksContained(text, [])) {
      return { ...base, fact_ids: [], fact_versions: [], status: "valid", flag_reason: null, flag_detail: null };
    }
    kind = "claim";
    base.kind = "claim";
  }

  // 1. Source.
  if (!text || facts.length === 0) return flag(REASONS.noSource, null, base);

  // 3. Mixed context (and facts placed under the wrong job or section).
  const contexts = new Set(facts.map((f) => contextOf(f, ctx)).filter(Boolean));
  if (contexts.size > 1) return flag(REASONS.mixed, null, base);
  const misplaced = facts.find((f) => !sectionAllows(line.section, f.kind));
  if (misplaced) return flag(REASONS.mixed, "wrong section", base);

  const evidence = facts.map((f) => evidenceOf(f, ctx));
  const evidenceAll = evidence.join("\n");
  const have = new Set(evidence.flatMap((e) => sourceNumbers(e)));

  // 4. Numbers (years are left to step 5).
  const spans = numberSpans(text);
  const years = [];
  for (const sp of spans) {
    const raw = text.slice(sp.start, sp.end);
    // A digit glued to letters before it is part of a name ("GA4", "S3", "Q3"),
    // which the term check (step 6) handles.
    if (sp.start > 0 && /[A-Za-z]/.test(text[sp.start - 1])) continue;
    if (YEAR.test(raw)) { years.push(Number(raw)); continue; }
    if (!have.has(sp.value)) return flag(REASONS.number, raw, base);
  }

  // 5. Dates: a year must be in the facts' text, or inside their date range.
  if (years.length) {
    const ranges = facts.map((f) => yearsOf(f, ctx)).filter(Boolean);
    const lo = ranges.length ? Math.min(...ranges.map((r) => r[0])) : null;
    const hi = ranges.length ? Math.max(...ranges.map((r) => r[1])) : null;
    for (const y of years) {
      if (have.has(String(y))) continue;
      if (lo === null || y < lo || y > hi) return flag(REASONS.date, String(y), base);
    }
  }

  // 6. Terms: orgs, titles, tools, skills, other names.
  for (const t of findTerms(masked(text, ctx), ctx.vocab)) {
    if (!termSupported(t, evidenceAll, ctx)) return flag(REASONS.term, t.term, base);
  }

  // 6a. Scope and ownership.
  const scopeWord = checkScope(text, evidenceAll);
  if (scopeWord !== null) return flag(REASONS.scope, scopeWord, base);

  // 7. Injection leftovers.
  if (text.length > MAX_LINE) return flag(REASONS.unexpected, "too long", base);
  if (!linksContained(text, evidence)) return flag(REASONS.unexpected, "link", base);
  if (ctx.leaks(text)) return flag(REASONS.unexpected, "copied instructions", base);

  return { ...base, status: "valid", flag_reason: null, flag_detail: null };
}

/** Is a found term backed by the evidence? Skills are alias-aware; other names case-insensitive. */
export function termSupported(t, evidence, ctx) {
  const skill = t.canon || canon(t.term, ctx.aliases);
  if (skill && mentionsSkill(evidence, skill, ctx.aliases)) return true;
  const re = phraseRe(t.term);
  return re.test(evidence);
}

/** Check every line; returns new line objects with the result merged in. */
export function checkResume(lines, ctx) {
  return arr(lines).map((l) => ({ ...l, ...checkLine(l, ctx) }));
}

// ---------------------------------------------------------------- R10, R11

/**
 * sourced_pct = valid claims ÷ all claims × 100, rounded down (R10).
 * Overrides and stale lines don't count as sourced. null when there are no claims.
 */
export function sourcedPct(lines) {
  const claims = arr(lines).filter((l) => l.kind === "claim");
  if (claims.length === 0) return null;
  return Math.floor((100 * claims.filter((l) => l.status === "valid").length) / claims.length);
}

/** The "100% sourced" badge shows only at exactly 100. */
export const showSourcedBadge = (lines) => sourcedPct(lines) === 100;

/** True when any cited fact changed version, was deleted or un-confirmed since the check. */
export function isStale(line, ctx) {
  const ids = arr(line.fact_ids);
  const versions = arr(line.fact_versions);
  return ids.some((id, i) => {
    const f = ctx.facts.get(id);
    return !f || (f.version ?? 1) !== versions[i];
  });
}

/**
 * R11.1: valid and overridden claims whose facts changed become `stale`
 * (an override was given for the old fact). Returns { lines, changed: [ids] }.
 */
export function markStale(lines, ctx) {
  const changed = [];
  const out = arr(lines).map((l) => {
    if (l.kind !== "claim" || (l.status !== "valid" && l.status !== "user_override")) return l;
    if (!isStale(l, ctx)) return l;
    changed.push(l.id);
    return { ...l, status: "stale" };
  });
  return { lines: out, changed };
}

/** R11.2 "Re-check": re-run the checker on stale and flagged lines against current facts. */
export function recheckLines(lines, ctx) {
  return arr(lines).map((l) => (l.status === "stale" || l.status === "flagged" ? { ...l, ...checkLine(l, ctx) } : l));
}
