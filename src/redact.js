// Privacy: hide contact details from the AI during resume import.
//
// Before the pasted resume is sent to the AI, email addresses, phone numbers
// and web links (e.g. LinkedIn) are swapped for placeholders like [EMAIL_1].
// After the AI replies, the Worker puts the real values back. The AI never
// sees them. Pure functions, no I/O.

const digitCount = (s) => (s.match(/\d/g) || []).length;

/** An 8-digit match that isn't a round figure, a range or a DDMMYYYY date. */
function looksLikePhone(m) {
  if (/^\d{8}$/.test(m)) return !/0{5}$/.test(m) && !/^3[01](?:0[1-9]|1[0-2])(?:19|20)\d\d$/.test(m);
  const [a, b] = [Number(m.slice(0, 4)), Number(m.slice(-4))];
  return !(a < b && a % 50 === 0 && b % 50 === 0); // "3000-5000", "6500 8000"
}

const PATTERNS = [
  ["EMAIL", /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ["LINK", /\b(?:https?:\/\/|www\.)[^\s<>"'|,;)]+|\b(?:linkedin\.com|github\.com|gitlab\.com|behance\.net|dribbble\.com)\/[^\s<>"'|,;)]+/gi],
  // Singapore numbers with the country code: "+65 9123 4567", "(65) 9123-4567".
  ["PHONE", /(?<![\d+])\(?\+?65\)?[ \t-]?[3689]\d{3}[ \t-]?\d{4}(?!\d)/g],
  // Any other number with a "+" country code (7+ digits).
  ["PHONE", /\+\d[\d\s().-]{6,}\d/g],
  // Singapore numbers without it: "9123 4567", "61234567", "Tel:8123-4567".
  // Not part of a longer number, an ID ("TP91234567") or an amount ("S$91234567").
  ["PHONE", /(?:(?<![\w$€£¥+])|(?<=\b(?:tel|hp|mobile|phone|cell)))(?<!\d[.,-])(?<![$€£¥][ \t])(?<!\b(?:SGD|USD|MYR|EUR|GBP)[ \t]?)[3689]\d{3}[ \t-]?\d{4}(?![\w%]|[.,-]\d)/gi, looksLikePhone],
  // Other phones: "(02) 9876 5432", "012-345 6789"... A run of
  // digits/spaces/dots/dashes/parens with 9+ digits in total. Years like
  // "2014 – 2018" (8 digits) are left alone.
  ["PHONE", /\(?\d[\d\s().-]{7,}\d/g, (m) => digitCount(m) >= 9],
];

/**
 * @returns {{ text: string, values: Map<string, string> }}
 *   text with placeholders; values maps each placeholder back to the original.
 */
export function redactContacts(input) {
  let text = String(input || "");
  const values = new Map();
  const byOriginal = new Map();
  const counts = {};
  for (const [label, re, accept] of PATTERNS) {
    text = text.replace(re, (m) => {
      if (accept && !accept(m)) return m;
      if (byOriginal.has(m)) return byOriginal.get(m);
      counts[label] = (counts[label] || 0) + 1;
      const key = `[${label}_${counts[label]}]`;
      values.set(key, m);
      byOriginal.set(m, key);
      return key;
    });
  }
  return { text, values };
}

/** Put the original values back into every string inside `value` (deep). */
export function restoreContacts(value, values) {
  if (!values || values.size === 0) return value;
  const fix = (s) => s.replace(/\[(?:EMAIL|LINK|PHONE)_\d+\]/g, (k) => values.get(k) ?? k);
  const walk = (v) => {
    if (typeof v === "string") return fix(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}
