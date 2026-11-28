// Pure UI logic (no DOM, no network) — shared by app.js and the tests.

import { hasNumber } from "./shared/numbers.js";

/** "N verified · N reverted · N dropped" */
export function integrityLine(integrity) {
  const i = integrity || {};
  return `${i.verified || 0} verified · ${i.reverted || 0} reverted · ${i.dropped || 0} dropped`;
}

export function formatScore(score) {
  return score === null || score === undefined ? "N/A" : `${score}%`;
}

/**
 * "No numbers" nudge: shown at most once per save attempt, never blocks.
 *   const n = createNudge();
 *   n.check(text) → "save" | "nudge"
 *   after a nudge, the next check() always returns "save" (user chose to go ahead)
 *   n.reset() when the user edits the text into a new attempt
 */
export function createNudge() {
  let shown = false;
  return {
    check(text) {
      if (hasNumber(text) || shown) return "save";
      shown = true;
      return "nudge";
    },
    reset() { shown = false; },
    get shown() { return shown; },
  };
}

/** Comma/newline separated → distinct trimmed list. */
export function parseSkills(value) {
  const out = [];
  for (const raw of String(value || "").split(/[\n,]/)) {
    const s = raw.trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/** Plain-text resume for "Copy as text". */
export function resumeToText(r, showSources = false) {
  const L = [];
  const src = (l) => (showSources ? `  [${l.facts.join(", ")}]` : "");
  const id = r.identity || {};
  L.push(id.name || "", id.contact || "");
  const section = (title) => L.push("", title.toUpperCase());
  if (r.summary.length) { section("Summary"); r.summary.forEach((l) => L.push(l.text + src(l))); }
  if (r.roles.length) {
    section("Experience");
    r.roles.forEach((role, i) => {
      if (i) L.push("");
      L.push(`${role.title} | ${role.dates}`);
      role.bullets.forEach((b) => L.push(`- ${b.text}${src(b)}`));
    });
  }
  if (r.projects.length) { section("Projects"); r.projects.forEach((l) => L.push(`- ${l.text}${src(l)}`)); }
  if (r.certifications.length) { section("Certifications"); r.certifications.forEach((l) => L.push(`- ${l.text}${src(l)}`)); }
  if (id.education && id.education.length) { section("Education"); id.education.forEach((e) => L.push(`${e.text} | ${e.dates}`)); }
  if (r.skills.length) { section("Skills"); r.skills.forEach((g) => L.push(`${g.group ? `${g.group}: ` : ""}${g.items.join(", ")}`)); }
  return L.join("\n").trim() + "\n";
}

// ---------------------------------------------------------------- CSV import

/** Parse CSV text (RFC 4180: quoted fields, "" escapes, CRLF, BOM) → rows of cells. */
export function parseCsv(text) {
  const s = String(text || "").replace(/^﻿/, "");
  const rows = [];
  let row = [], cell = "", i = 0, quoted = false;
  while (i < s.length) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i += 2; continue; }
      if (c === '"') { quoted = false; i++; continue; }
      cell += c; i++; continue;
    }
    if (c === '"' && cell === "") { quoted = true; i++; continue; }
    if (c === ",") { row.push(cell); cell = ""; i++; continue; }
    if (c === "\r" || c === "\n") {
      row.push(cell); rows.push(row); row = []; cell = "";
      i += c === "\r" && s[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    cell += c; i++;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

const TEMPLATE_COLUMNS = ["type", "ref", "text", "dates"];
const FACT_TYPES = { fact: null, project: "P", certification: "C", background: "G" };

/** True when the header row matches our template (type, ref, text, dates). */
export function isTemplateCsv(rows) {
  const head = (rows[0] || []).map((h) => h.trim().toLowerCase());
  return TEMPLATE_COLUMNS.every((c) => head.includes(c));
}

/**
 * Template CSV → the same review payload the AI extraction returns, so it goes
 * through the same review screen. Role refs (any label, e.g. "acme") become
 * R1, R2... Returns { review, warnings }.
 */
export function templateCsvToReview(rows) {
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (r, name) => (r[head.indexOf(name)] || "").trim();
  const review = { profile: { name: "", contact: "" }, roles: [], education: [], facts: [], skills: [] };
  const warnings = [];
  const refMap = new Map();
  const body = rows.slice(1).map((r, i) => ({ r, line: i + 2, type: col(r, "type").toLowerCase() }));

  // Roles first, so facts can reference roles listed anywhere in the file.
  for (const { r, line, type } of body) {
    if (type !== "role") continue;
    const id = `R${review.roles.length + 1}`;
    const ref = col(r, "ref") || id;
    if (refMap.has(ref)) warnings.push(`Line ${line}: role ref "${ref}" is used twice`);
    refMap.set(ref, id);
    review.roles.push({ id, title: col(r, "text"), dates: col(r, "dates") });
  }
  for (const { r, line, type } of body) {
    const text = col(r, "text");
    if (type === "role") continue;
    if (type === "name") review.profile.name = text;
    else if (type === "contact") review.profile.contact = text;
    else if (type === "education") review.education.push({ text, dates: col(r, "dates") });
    else if (type === "skill" || type === "skills") {
      for (const s of text.split(/[;,]/)) if (s.trim() && !review.skills.includes(s.trim())) review.skills.push(s.trim());
    } else if (type in FACT_TYPES) {
      if (!text) { warnings.push(`Line ${line}: empty fact skipped`); continue; }
      let kind = FACT_TYPES[type];
      if (!kind) {
        const ref = col(r, "ref");
        kind = refMap.get(ref) || (["P", "C", "G"].includes(ref.toUpperCase()) ? ref.toUpperCase() : null);
        if (!kind) { warnings.push(`Line ${line}: fact ref "${ref}" doesn't match any role — set to G (background)`); kind = "G"; }
      }
      review.facts.push({ id: `F${review.facts.length + 1}`, kind, text, flags: [] });
    } else if (type) {
      warnings.push(`Line ${line}: unknown type "${col(r, "type")}" skipped`);
    }
  }
  if (review.skills.length > 100) { warnings.push(`Only the first 100 of ${review.skills.length} skills were kept`); review.skills.length = 100; }
  return { review, warnings };
}

/** Any other CSV → readable text for the AI ("Header: value" per row). */
export function csvToText(rows) {
  if (!rows.length) return "";
  const head = rows[0].map((h) => h.trim());
  return rows.slice(1)
    .map((r) => head.map((h, i) => ((r[i] || "").trim() ? `${h || `Column ${i + 1}`}: ${r[i].trim()}` : "")).filter(Boolean).join("\n"))
    .filter(Boolean)
    .join("\n\n");
}
