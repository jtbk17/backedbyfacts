// Term finder (Phase 2a, R4): the orgs, job titles, tools and skills a resume
// line names, so the checker can demand each one appears in the line's facts.
//
// A term is found when it is
//   (a) a known skill or tool (aliases.js),
//   (b) an org or job title from the user's own bank, or
//   (c) "name-like": a capitalised word that isn't at the start of a sentence,
//       an ALL-CAPS acronym, or a word mixing letters with digits or + / #
//       ("S3", "B2B", "C++"), unless it is an ordinary word (ORDINARY_WORDS).
// (c) is what catches an employer the checker has never heard of ("at Lazada").
// Known limit: a capitalised word that *starts* a sentence is not name-like
// (it can't be told apart from "Led" or "Built"), unless it's (a) or (b).

import { phraseRe } from "./aliases.js";

// Words that are often capitalised in resumes but name nothing that needs a
// source. Role words (Manager, Analyst, Senior...) are deliberately NOT here:
// a capitalised job title must be in the facts.
export const ORDINARY_WORDS = new Set(`
i a an the and or of for to in on at by with from as via per vs etc
january february march april may june july august september october november december
jan feb mar apr jun jul aug sep sept oct nov dec
monday tuesday wednesday thursday friday saturday sunday
present today current
singapore
team teams department departments division unit group function company organisation organization
business finance financial marketing sales operations accounting accounts engineering product products
design legal compliance procurement logistics supply chain admin administration research development
strategy planning human resources hr it customer customers client clients user users stakeholder stakeholders
partner partners vendor vendors supplier suppliers management leadership executive board committee
project projects programme program report reports reporting dashboard dashboards analysis
monthly weekly daily annual annually quarterly yearly
key new end cross functional cross-functional global regional local
pte ltd inc llc co corp plc llp
`.split(/\s+/).filter(Boolean));

const TOKEN_RE = /[A-Za-z0-9][A-Za-z0-9+#.&'’/-]*[A-Za-z0-9+#]|[A-Za-z0-9]/g;
const UNIT_RE = /^\d+(?:\.\d+)?(?:st|nd|rd|th|x|k|m|km|kg|g|h|hr|hrs|min|mins|s|am|pm|d|yr|yrs|mo)$/i;
const SENTENCE_BREAK = /(?:^|[.!?:;•–—]|\s-)\s*$/;

function overlaps(spans, start, end) {
  return spans.some(([s, e]) => start < e && end > s);
}

function clean(token) {
  return token.replace(/['’]s$/i, "").replace(/\.+$/, "");
}

/** Is a token (already cleaned) name-like? `atStart` = first word of a sentence. */
export function isNameLike(word, atStart) {
  if (!/[A-Za-z]/.test(word)) return false; // pure numbers: the number check handles them
  if (UNIT_RE.test(word)) return false;
  if (ORDINARY_WORDS.has(word.toLowerCase())) return false;
  if (/[A-Za-z]/.test(word) && (/\d/.test(word) || /[+#]/.test(word))) return true; // S3, B2B, C++
  const letters = word.replace(/[^A-Za-z]/g, "");
  if (letters.length >= 2 && letters === letters.toUpperCase()) return true; // acronym
  if (!atStart && /^[A-Z]/.test(word)) return true; // capitalised mid-sentence
  return false;
}

/**
 * Terms named in `line`.
 * @param {string} line
 * @param {object} vocab  { aliases: makeAliasIndex(), orgs: [string], titles: [string] }
 * @returns {Array<{term, type: "skill"|"org"|"title"|"name", canon?: string}>}
 */
export function findTerms(line, vocab) {
  const text = String(line || "");
  const spans = [];
  const out = [];
  const take = (re, type, extra = {}) => {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const start = m.index, end = m.index + m[0].length;
      if (m[0].length === 0) { re.lastIndex++; continue; }
      if (overlaps(spans, start, end)) continue;
      spans.push([start, end]);
      out.push({ term: m[0], type, ...extra, start });
    }
  };
  for (const n of vocab.aliases ? vocab.aliases.names : []) take(n.re, "skill", { canon: n.canon });
  const named = [
    ...(vocab.orgs || []).map((t) => ({ t, type: "org" })),
    ...(vocab.titles || []).map((t) => ({ t, type: "title" })),
  ].filter((x) => String(x.t || "").trim().length >= 2).sort((a, b) => b.t.length - a.t.length);
  for (const { t, type } of named) take(phraseRe(t), type);

  const re = new RegExp(TOKEN_RE.source, "g");
  let m;
  while ((m = re.exec(text)) !== null) {
    const start = m.index, end = start + m[0].length;
    if (overlaps(spans, start, end)) continue;
    const word = clean(m[0]);
    const atStart = SENTENCE_BREAK.test(text.slice(0, start));
    // Hyphenated words are judged by their parts ("Cross-Functional" → both ordinary).
    // A leading pure-digit part ("4" in "4-person") is a quantity modifier, not a
    // code/acronym — skip it and judge the remaining parts only.
    const parts = word.split("-").filter(Boolean);
    const nameLike = parts.length > 1 && (!/\d/.test(word) || /^\d+$/.test(parts[0]))
      ? parts.some((p, i) => !/^\d+$/.test(p) && isNameLike(p, atStart && i === 0))
      : isNameLike(word, atStart);
    if (nameLike) out.push({ term: word, type: "name", start });
  }
  return out.sort((a, b) => a.start - b.start).map(({ start, ...t }) => t);
}
