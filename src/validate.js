// Shared helpers for the provenance checker (src/provenance.js): links,
// copied instructions (prompt leaks) and number containment. Pure, no I/O.
// (The Phase 0/1 validateTailor that rewrote or dropped lines was replaced by
// provenance.js in Phase 2, which flags instead.)

import { extractNumbers, sourceNumbers } from "../public/shared/numbers.js";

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
