// Number rules shared by the Worker (validation) and the browser (highlighting,
// "no numbers" nudge). One implementation so both sides always agree.
//
// A number is a digit run, optionally with thousands separators and a decimal
// part: "40", "1,200", "3.5". Values are normalized before comparing, so
// "1,000" == "1000", "3.50" == "3.5", "40%" == "40", "1.2 million" == "1,200,000",
// "5k" == "5000", "twenty-five" == "25", "one hundred and fifty" == "150".
// Years count as numbers too — a model must not add a year that isn't in the
// cited facts. "per cent", "%", "~", "about", "over" are not numbers, so
// "about 20 per cent" == "~20%" (same value; no rounding is ever allowed).
//
// "one" on its own ("one of the first") is a *weak* number: it is not counted
// in a line being checked, but it counts as evidence in a source text, so a
// fact saying "trained one new hire" supports "trained 1 new hire".

const NUMBER_RE = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
// Scale words after a digit number: "2 million" = 2000000, "3 hundred" = 300,
// "1.5k" = 1500, "$3M" = 3000000. Word scales may follow a space; letter scales
// must touch the number and end the word ("10km" and "4kg" are not scaled).
// Never applied to a number glued to a preceding letter ("B2B", "Q3").
const SCALE_RE = /^(?:\s?(hundred|thousand|million|billion|mil|mn|bn)\b|(k|K|M|B)(?![A-Za-z0-9]))/;
const SCALES = { hundred: 100, thousand: 1e3, k: 1e3, million: 1e6, mil: 1e6, mn: 1e6, m: 1e6, billion: 1e9, bn: 1e9, b: 1e9 };

// Number words. A run is number words joined by spaces or hyphens; "and" joins
// only after a scale word ("one hundred and fifty"), otherwise it separates
// two numbers ("two and three teams" = 2 and 3).
const UNITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const WORD_SCALES = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9 };
const NUM_WORD = `(?:${[...UNITS, ...Object.keys(TENS), ...Object.keys(WORD_SCALES)].join("|")})`;
const WORD_RUN_RE = new RegExp(String.raw`\b${NUM_WORD}(?:(?:[\s-]+|\s+and\s+)${NUM_WORD})*\b`, "gi");
const WORD_RE = new RegExp(String.raw`\b(?:${NUM_WORD}|and)\b`, "gi");

function wordKind(w) {
  const i = UNITS.indexOf(w);
  if (i >= 0) return i < 10 ? "unit" : "teen";
  return w in TENS ? "tens" : "scale";
}

/** Split one run of number words into numbers: [{start, end, value, weak}]. */
function parseWords(run, offset) {
  const out = [];
  let cur = null; // { start, end, total, group, last, words[] }
  let pendingAnd = false;
  const close = () => {
    if (cur && cur.words.some((w) => wordKind(w) !== "scale")) {
      out.push({
        start: offset + cur.start, end: offset + cur.end,
        value: String(cur.total + cur.group),
        weak: cur.words.length === 1 && cur.words[0] === "one",
      });
    }
    cur = null;
  };
  const re = new RegExp(WORD_RE.source, "gi");
  let m;
  while ((m = re.exec(run)) !== null) {
    const w = m[0].toLowerCase();
    if (w === "and") { pendingAnd = true; continue; }
    const kind = wordKind(w);
    if (pendingAnd && !(cur && cur.last === "scale")) close();
    pendingAnd = false;
    // Word orders that can't continue a number start a new one:
    // "five six", "twelve five", "twenty thirty", "twenty twelve".
    if (cur && (kind === "unit" || kind === "teen") && cur.last !== null && cur.last !== "scale" && cur.last !== "tens") close();
    if (cur && kind === "teen" && cur.last === "tens") close();
    if (cur && kind === "tens" && cur.last !== "scale") close();
    if (!cur) {
      if (kind === "scale") continue; // "thousand" with nothing before it isn't a number
      cur = { start: m.index, end: m.index, total: 0, group: 0, last: null, words: [] };
    }
    if (kind === "scale") {
      const sc = WORD_SCALES[w];
      if (sc === 100) cur.group = (cur.group || 1) * 100;
      else { cur.total += (cur.group || 1) * sc; cur.group = 0; }
    } else {
      cur.group += kind === "tens" ? TENS[w] : UNITS.indexOf(w);
    }
    cur.words.push(w);
    cur.last = kind;
    cur.end = m.index + m[0].length;
  }
  close();
  return out;
}

export function normalizeNumber(token) {
  let s = String(token).replace(/,/g, "");
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  s = s.replace(/^0+(?=\d)/, "");
  return s;
}

/** Every number in `text` with its position, normalized value and weak flag, in order. */
function scan(text) {
  const out = [];
  if (typeof text !== "string" || !text) return out;
  const words = new RegExp(WORD_RUN_RE.source, "gi");
  let w;
  while ((w = words.exec(text)) !== null) out.push(...parseWords(w[0], w.index));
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
    out.push({ start: m.index, end, value, weak: false });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** All numbers in `text`, normalized, in order (duplicates kept). A lone "one" is skipped. */
export function extractNumbers(text) {
  return scan(text).filter((x) => !x.weak).map((x) => x.value);
}

/** Numbers a source text provides as evidence: extractNumbers plus a lone "one". */
export function sourceNumbers(text) {
  return scan(text).map((x) => x.value);
}

/** Positions of numbers in `text` (for highlighting). */
export function numberSpans(text) {
  return scan(text).filter((x) => !x.weak).map(({ start, end, value }) => ({ start, end, value }));
}

export function hasNumber(text) {
  return extractNumbers(text).length > 0;
}

/** Numbers in `text` that appear in none of `sources` (unique, in order). */
export function unsourcedNumbers(text, sources) {
  const have = new Set((sources || []).flatMap((s) => sourceNumbers(s)));
  const out = [];
  for (const n of extractNumbers(text)) if (!have.has(n) && !out.includes(n)) out.push(n);
  return out;
}
