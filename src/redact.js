// Privacy: hide contact details from the AI during resume import.
//
// Before the pasted resume is sent to the AI, email addresses, phone numbers
// and web links (e.g. LinkedIn) are swapped for placeholders like [EMAIL_1].
// After the AI replies, the Worker puts the real values back. The AI never
// sees them. Pure functions, no I/O.

const PATTERNS = [
  ["EMAIL", /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ["LINK", /\b(?:https?:\/\/|www\.)[^\s<>"'|,;)]+|\b(?:linkedin\.com|github\.com|gitlab\.com|behance\.net|dribbble\.com)\/[^\s<>"'|,;)]+/gi],
  // Phones: "+65 9123 4567", "(02) 9876 5432", "012-345 6789"... A run of
  // digits/spaces/dots/dashes/parens with a leading "+" (7+ digits) or 9+
  // digits in total. Years like "2014 – 2018" (8 digits) are left alone.
  ["PHONE", /(?:\+\d[\d\s().-]{6,}\d|\(?\d[\d\s().-]{7,}\d)/g],
];

const digitCount = (s) => (s.match(/\d/g) || []).length;

/**
 * @returns {{ text: string, values: Map<string, string> }}
 *   text with placeholders; values maps each placeholder back to the original.
 */
export function redactContacts(input) {
  let text = String(input || "");
  const values = new Map();
  const byOriginal = new Map();
  const counts = {};
  for (const [label, re] of PATTERNS) {
    text = text.replace(re, (m) => {
      if (label === "PHONE") {
        const d = digitCount(m);
        if (!(m.startsWith("+") ? d >= 7 : d >= 9)) return m;
      }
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
