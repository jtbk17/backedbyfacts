// Import validator (Phase 1, R4). Pure function, no I/O. Runs on every AI
// extraction before anything is saved, whatever the prompt said.
//
//  - A fact whose text has a number not in the source is LEFT OUT
//    (reason number_not_in_source). Same for a fact's own organisation
//    (org_not_in_source). Left-out facts are never saved.
//  - A role's organisation that isn't in the source is cleared and the role
//    is marked org_unverified. Role/education dates keep only if every number
//    in them is in the source; education text with an unknown number is left out.
//  - Metrics are kept only if their value is a number in the fact's text.
//  - Skill tags are kept only if they appear in the source text.
//  - The profile name is kept only if it appears in the source.
// Numbers use the same digit matching as tailoring ("20%" = "20 per cent", "1,000" = "1000").
// Number words ("twenty") and suffixes ("1k") are not recognised yet: that is
// Phase 2 number normalisation. A reformatted number is left out, never invented.

import { extractNumbers, sourceNumbers } from "../public/shared/numbers.js";
import { FACT_TYPES, splitTitle } from "../public/shared/quality.js";

/** Lowercase letters/digits only, single spaces: "Acme Pte. Ltd." → "acme pte ltd". */
export const loose = (s) => ` ${String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim()} `;

const TYPE_BY_KIND = { P: "project", C: "certification", G: "other" };

export function validateImport(ex, sourceText) {
  const src = String(sourceText || "");
  const srcNums = new Set(sourceNumbers(src));
  const srcLoose = loose(src);
  const inSource = (s) => { const l = loose(s); return l.trim() !== "" && srcLoose.includes(l); };
  const numbersOk = (s) => extractNumbers(s).every((n) => srcNums.has(n));
  const leftOut = [];

  const profile = {
    name: ex.profile && inSource(ex.profile.name) ? ex.profile.name.trim() : "",
    contact: ex.profile && numbersOk(ex.profile.contact) ? String(ex.profile.contact || "").trim() : "",
  };

  const roles = (ex.roles || []).map((raw) => {
    let r = raw;
    // "Engineer, Acme" with no org: split it, if that company is in the source.
    if (!String(r.org || "").trim()) {
      const sp = splitTitle(r.title);
      if (sp.org && inSource(sp.org)) r = { ...r, title: sp.title, org: sp.org };
    }
    const org = String(r.org || "").trim();
    const orgOk = !org || inSource(org);
    return {
      title: numbersOk(r.title) ? r.title.trim() : "",
      org: orgOk ? org : "",
      org_unverified: orgOk ? 0 : 1,
      dates: numbersOk(r.dates) ? String(r.dates || "").trim() : "",
    };
  });

  const education = [];
  for (const e of ex.education || []) {
    if (!numbersOk(e.text)) { leftOut.push({ what: "education", text: e.text, reason: "number_not_in_source" }); continue; }
    education.push({ text: e.text.trim(), dates: numbersOk(e.dates) ? String(e.dates || "").trim() : "" });
  }

  const facts = [];
  for (const f of ex.facts || []) {
    const text = String(f.text || "").trim();
    if (!text) continue;
    if (!numbersOk(text)) { leftOut.push({ what: "fact", text, reason: "number_not_in_source" }); continue; }
    const contextOrg = String(f.context_org || "").trim();
    if (contextOrg && !inSource(contextOrg)) { leftOut.push({ what: "fact", text, reason: "org_not_in_source" }); continue; }
    const textNums = new Set(extractNumbers(text));
    const metrics = (Array.isArray(f.metrics) ? f.metrics : []).filter((m) => {
      const v = extractNumbers(String(m && m.value));
      return v.length === 1 && textNums.has(v[0]);
    }).map((m) => ({ value: String(m.value).trim(), unit: String(m.unit || "").trim(), label: String(m.label || "").trim() }));
    const skills = [...new Set((Array.isArray(f.skills) ? f.skills : []).map((s) => String(s || "").trim()).filter((s) => s && inSource(s)))];
    const type = FACT_TYPES.includes(f.type) ? f.type : (TYPE_BY_KIND[f.kind] || "achievement");
    facts.push({ kind: f.kind, type, text, context_org: f.kind && /^R\d+$/.test(f.kind) ? "" : contextOrg, metrics, skills });
  }

  const skills = [...new Set((ex.skills || []).map((s) => String(s || "").trim()).filter((s) => s && inSource(s)))];
  return { profile, roles, education, facts, skills, leftOut };
}
