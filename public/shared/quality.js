// Fact Bank helpers shared by the browser and the Worker. Pure functions.

import { extractNumbers, hasNumber } from "./numbers.js";

export const FACT_TYPES = ["achievement", "responsibility", "education", "certification", "award", "project", "volunteer", "other"];
export const FACT_SOURCES = ["manual", "interview", "resume_import", "linkedin_import", "csv_import", "gap_prompt"];

/** Lowercase, single spaces, no trailing punctuation: for duplicate and org matching. */
export function normText(s) {
  return String(s || "").toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().replace(/[.;,!]+$/, "");
}

/**
 * "Senior Engineer, Acme Pte Ltd" → { title: "Senior Engineer", org: "Acme Pte Ltd" }.
 * Also "Engineer at Acme", "Engineer @ Acme", "Engineer — Acme". Splits at the
 * LAST separator so "Head, Data Science, Acme" keeps "Head, Data Science".
 * Anything else → { title: whole text, org: "" }.
 */
export function splitTitle(text) {
  const t = String(text || "").trim();
  let m = t.match(/^(.+?)\s+(?:at|@)\s+(.+)$/i);
  if (m) return { title: m[1].trim(), org: m[2].trim() };
  m = t.match(/^(.+)\s[–—-]\s(.+)$/);
  if (m) return { title: m[1].trim(), org: m[2].trim() };
  const i = t.lastIndexOf(",");
  if (i > 0 && i < t.length - 1) return { title: t.slice(0, i).trim(), org: t.slice(i + 1).trim() };
  return { title: t, org: "" };
}

/** Display label used on resumes: "Title, Org" (or just the title). */
export const roleLabel = (title, org) => (org ? `${title}, ${org}` : title);

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const PRESENT = /\b(present|current|now|today|ongoing)\b/i;

function onePoint(s) {
  const str = String(s || "").trim().toLowerCase();
  let m = str.match(/\b([a-z]{3,9})\.?\s+(\d{4})\b/);
  const mon = m && (MONTHS[m[1].slice(0, 4)] || MONTHS[m[1].slice(0, 3)]);
  if (mon) return `${m[2]}-${String(mon).padStart(2, "0")}`;
  m = str.match(/\b(\d{1,2})[/.-](\d{4})\b/);
  if (m && +m[1] >= 1 && +m[1] <= 12) return `${m[2]}-${m[1].padStart(2, "0")}`;
  m = str.match(/\b(\d{4})-(\d{2})\b/);
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${m[2]}`;
  m = str.match(/\b(19|20)\d{2}\b/);
  return m ? m[0] : null;
}

/**
 * "Jan 2020 – Present" → { start: "2020-01", end: null }
 * "2016 - 2018" → { start: "2016", end: "2018" }; "March 2021" → { start: "2021-03", end: "2021-03" }
 * Unparseable → { start: null, end: null }.
 */
export function parseDates(text) {
  const t = String(text || "").replace(/\(.*?\)/g, " "); // LinkedIn adds "(2 years 3 months)"
  const parts = t.split(/\s*(?:–|—|-|\bto\b|\buntil\b)\s*(?=[a-z]*\.?\s*\d|present|current|now|today|ongoing)/i).filter((p) => p.trim());
  const start = onePoint(parts[0]);
  if (!start) return { start: null, end: null };
  if (parts.length < 2) return { start, end: start };
  return { start, end: PRESENT.test(parts[1]) ? null : onePoint(parts[1]) };
}

/** A fact has a quantity: a number in its text or at least one metric. */
export function isQuantified(fact) {
  return hasNumber(fact && fact.text) || (Array.isArray(fact && fact.metrics) && fact.metrics.length > 0);
}

/** Numbers that count as evidence for a fact: its text plus its metric values. */
export function factNumbers(fact) {
  const metricText = (Array.isArray(fact && fact.metrics) ? fact.metrics : []).map((m) => String(m && m.value)).join(" ");
  return [...extractNumbers(fact && fact.text), ...extractNumbers(metricText)];
}

/** Text the tailoring prompt and validator treat as the fact's evidence. */
export function evidenceText(fact) {
  const ms = (Array.isArray(fact && fact.metrics) ? fact.metrics : [])
    .map((m) => [m.value, m.unit, m.label].filter((x) => x !== undefined && x !== null && String(x).trim()).join(" "))
    .filter(Boolean);
  return ms.length ? `${fact.text} [metrics: ${ms.join("; ")}]` : String(fact && fact.text || "");
}
