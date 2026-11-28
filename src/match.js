// Match score (Phase 2d, R20). Computed in code from the parsed job, the
// user's confirmed facts and skills, and the checked resume lines. The AI's
// own opinion of coverage only counts through facts it cited that are
// confirmed and used by a valid line.
//
// Formula (AT-2.20):
//   score = round( Σ weight_c × covered_c / total_c )   over categories c
//   base weights: must-have skills 50, responsibilities 30, nice-to-have skills 20.
//   A category with no requirements is left out and its weight is shared by
//   the others in proportion (no nice-to-haves → 62.5 / 37.5).
//   No requirements at all → no score (null).

import { canon, mentionsSkill, phraseRe } from "../public/shared/aliases.js";
import { evidenceOf } from "./provenance.js";
import { findTerms } from "../public/shared/terms.js";

export const WEIGHTS = { must: 50, responsibilities: 30, nice: 20 };

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v.trim() : "");

/** coverage: { must: [covered, total], responsibilities: [c, t], nice: [c, t] } → { score, weights } */
export function scoreFromCoverage(coverage) {
  const present = Object.keys(WEIGHTS).filter((k) => coverage[k] && coverage[k][1] > 0);
  if (present.length === 0) return { score: null, weights: {} };
  const sum = present.reduce((s, k) => s + WEIGHTS[k], 0);
  const weights = Object.fromEntries(present.map((k) => [k, (100 * WEIGHTS[k]) / sum]));
  const raw = present.reduce((s, k) => s + weights[k] * (coverage[k][0] / coverage[k][1]), 0);
  return { score: Math.round(raw + 1e-9), weights };
}

/**
 * Is skill requirement `req` backed by the user's confirmed facts or skills list?
 * Exact name (alias-aware) first; otherwise, when the requirement names known
 * skills inside a longer phrase ("SEO fundamentals", "Google SEM / SEO"), it is
 * covered when EVERY known skill in it is in the facts.
 */
export function skillCovered(req, ctx, skills) {
  const text = [...[...ctx.facts.values()].map((f) => evidenceOf(f, ctx)), arr(skills).join(", ")].join("\n");
  const c = canon(req, ctx.aliases);
  if (c && mentionsSkill(text, c, ctx.aliases)) return true;
  if (phraseRe(req).test(text)) return true;
  const inside = findTerms(req, { aliases: ctx.aliases }).filter((t) => t.type === "skill");
  return inside.length > 0 && inside.every((t) => mentionsSkill(text, t.canon, ctx.aliases));
}

/**
 * Full match detail.
 * @param {object} parsed   { must_have_skills, nice_to_have_skills, responsibilities }
 * @param {object} ctx      makeContext(bank)
 * @param {object} opts     { skills: bank.skills, lines: checked lines, coverage: [{responsibility, fact_ids}], knownGaps: [string] }
 */
export function matchScore(parsed, ctx, { skills = [], lines = [], coverage = [], knownGaps = [] } = {}) {
  const gaps = new Set(arr(knownGaps).map((g) => str(g).toLowerCase()));
  const usedByValid = new Set(arr(lines).filter((l) => l.status === "valid").flatMap((l) => arr(l.fact_ids)));
  const cited = new Map(arr(coverage).map((c) => [str(c && c.responsibility).toLowerCase(), arr(c && c.fact_ids)]));
  const detail = (items, covered) => {
    const matched = [], missing = [];
    for (const item of arr(items).map(str).filter(Boolean)) {
      if (covered(item)) matched.push(item);
      else missing.push({ need: item, known_gap: gaps.has(item.toLowerCase()) });
    }
    return { matched, missing };
  };
  const categories = {
    must: detail(parsed && parsed.must_have_skills, (s) => skillCovered(s, ctx, skills)),
    responsibilities: detail(parsed && parsed.responsibilities, (r) =>
      (cited.get(r.toLowerCase()) || []).some((id) => ctx.facts.has(id) && usedByValid.has(id))),
    nice: detail(parsed && parsed.nice_to_have_skills, (s) => skillCovered(s, ctx, skills)),
  };
  const cov = Object.fromEntries(Object.entries(categories).map(([k, v]) => [k, [v.matched.length, v.matched.length + v.missing.length]]));
  return { ...scoreFromCoverage(cov), categories };
}
