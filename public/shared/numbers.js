// Number rules shared by the Worker (validation) and the browser (highlighting,
// "no numbers" nudge). One implementation so both sides always agree.
//
// A number is a digit run, optionally with thousands separators and a decimal
// part: "40", "1,200", "3.5". Values are normalized before comparing, so
// "1,000" == "1000", "3.50" == "3.5", "40%" == "40", "1.2 million" == "1,200,000",
// "5k" == "5000". Years count as numbers
// too — a model must not add a year that isn't in the cited facts.

const NUMBER_RE = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
// Scale words after a number: "2 million" = 2000000, "1.5k" = 1500, "$3M" = 3000000.
// Word scales may follow a space; letter scales must touch the number and end
// the word ("10km" and "4kg" are not scaled). Never applied to a number glued
// to a preceding letter ("B2B", "Q3").
const SCALE_RE = /^(?:\s?(thousand|million|billion|mil|mn|bn)\b|(k|K|M|B)(?![A-Za-z0-9]))/;
const SCALES = { thousand: 1e3, k: 1e3, million: 1e6, mil: 1e6, mn: 1e6, m: 1e6, billion: 1e9, bn: 1e9, b: 1e9 };

export function normalizeNumber(token) {
  let s = String(token).replace(/,/g, "");
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  s = s.replace(/^0+(?=\d)/, "");
  return s;
}

/** Every number in `text` with its position and normalized value (scale words applied). */
function scan(text) {
  const out = [];
  if (typeof text !== "string" || !text) return out;
  const re = new RegExp(NUMBER_RE.source, "g");
  let m;
  while ((m = re.exec(text)) !== null) {
    let value = normalizeNumber(m[0]);
    let end = m.index + m[0].length;
    const before = m.index > 0 ? text[m.index - 1] : "";
    const sc = /[A-Za-z]/.test(before) ? null : SCALE_RE.exec(text.slice(end));
    if (sc) {
      const mult = SCALES[(sc[1] || sc[2]).toLowerCase()];
      const scaled = Math.round(Number(value) * mult * 1e6) / 1e6;
      if (Number.isFinite(scaled) && scaled < 1e15) { value = normalizeNumber(String(scaled)); end += sc[0].length; }
    }
    out.push({ start: m.index, end, value });
  }
  return out;
}

/** All numbers in `text`, normalized, in order (duplicates kept). */
export function extractNumbers(text) {
  return scan(text).map((x) => x.value);
}

/** Positions of numbers in `text` (for highlighting). */
export function numberSpans(text) {
  return scan(text);
}

export function hasNumber(text) {
  return extractNumbers(text).length > 0;
}

/** Numbers in `text` that appear in none of `sources` (unique, in order). */
export function unsourcedNumbers(text, sources) {
  const have = new Set((sources || []).flatMap((s) => extractNumbers(s)));
  const out = [];
  for (const n of extractNumbers(text)) if (!have.has(n) && !out.includes(n)) out.push(n);
  return out;
}
