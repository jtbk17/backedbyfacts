// Number rules shared by the Worker (validation) and the browser (highlighting,
// "no numbers" nudge). One implementation so both sides always agree.
//
// A number is a digit run, optionally with thousands separators and a decimal
// part: "40", "1,200", "3.5". Values are normalized before comparing, so
// "1,000" == "1000", "3.50" == "3.5", "40%" == "40". Years count as numbers
// too — a model must not add a year that isn't in the cited facts.

const NUMBER_RE = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

export function normalizeNumber(token) {
  let s = String(token).replace(/,/g, "");
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  s = s.replace(/^0+(?=\d)/, "");
  return s;
}

/** All numbers in `text`, normalized, in order (duplicates kept). */
export function extractNumbers(text) {
  if (typeof text !== "string" || !text) return [];
  return (text.match(NUMBER_RE) || []).map(normalizeNumber);
}

/** Positions of numbers in `text` (for highlighting). */
export function numberSpans(text) {
  const spans = [];
  if (typeof text !== "string") return spans;
  const re = new RegExp(NUMBER_RE.source, "g");
  let m;
  while ((m = re.exec(text)) !== null) {
    spans.push({ start: m.index, end: m.index + m[0].length, value: normalizeNumber(m[0]) });
  }
  return spans;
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
