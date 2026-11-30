// Free ATS resume checker (spec: .kiro/specs/ats-checker). Pure functions that
// run in the visitor's browser: nothing here sends anything anywhere.
//   readabilityChecks(text, hints) → { checks, passed, total }
//   detectColumns(pages)            → { twoColumn, pages }
//   jobMatch(adText, resumeText)    → { found, missing }

import { makeAliasIndex } from "./aliases.js";

const words = (t) => String(t || "").split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w));
const alphaWords = (t) => String(t || "").split(/\s+/).filter((w) => /^[A-Za-z][A-Za-z'’.-]*[A-Za-z]$/.test(w.replace(/[,;:()]+/g, "")));
const lines = (t) => String(t || "").split(/\n/).map((l) => l.trim()).filter(Boolean);

// ---------------------------------------------------------------- headings

export const HEADINGS = {
  experience: ["experience", "work experience", "professional experience", "relevant experience", "employment", "employment history",
    "work history", "career history", "internships", "internship experience"],
  education: ["education", "qualifications", "academic background", "academic qualifications", "education and qualifications"],
  skills: ["skills", "technical skills", "key skills", "core skills", "skills and tools", "skills & tools", "tools", "skills and interests",
    "skills, languages and interests", "competencies", "core competencies"],
  summary: ["summary", "professional summary", "profile", "career summary", "about me", "objective", "career objective"],
};
const headingKey = (l) => l.toLowerCase().replace(/[:：]\s*$/, "").replace(/\s+/g, " ").trim();
/** Which standard section headings appear on a line of their own (or as "Skills: ..." / "Skills." run-in). */
export function findHeadings(text) {
  const found = new Set();
  for (const l of lines(text)) {
    const k = headingKey(l);
    const runIn = k.match(/^([a-z ,&]+?)[.:]\s/); // "Skills. Excel, SQL" or "Education: NUS"
    for (const [section, names] of Object.entries(HEADINGS)) {
      if (names.includes(k) || (runIn && names.includes(runIn[1].trim()))) found.add(section);
    }
  }
  return found;
}

// ---------------------------------------------------------------- dates, contact, personal data

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const POINT = `(?:${MONTH}\\.?\\s+\\d{4}|\\d{1,2}\\/\\d{4}|\\d{4})`;
const END = `(?:${POINT}|present|current|now|today)`;
const RANGE_RE = new RegExp(`\\b${POINT}\\s*(?:–|—|-|to)\\s*${END}\\b`, "gi");
export const dateRanges = (text) => (String(text || "").match(RANGE_RE) || []).length;

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
// Singapore numbers (+65 optional, 8 digits starting 3/6/8/9) or international (+cc and 7+ digits).
const PHONE_RE = /(?:\+?65[\s-]?)?\b[3689]\d{3}[\s-]?\d{4}\b|\+\d{1,3}[\s-]?(?:\d[\s-]?){7,12}\d|\b[3689]XXX\s?XXXX\b/i;
const NRIC_RE = /\b[STFGM]\d{7}[A-Z]\b/;
const DOB_RE = /\b(?:date\s+of\s+birth|d\.?o\.?b\.?|born\s+on)\b/i;

// ---------------------------------------------------------------- readability

/**
 * @param {string} text  resume text (already extracted)
 * @param {{kind?: "pdf"|"docx"|"paste", twoColumn?: boolean}} hints
 */
export function readabilityChecks(text, hints = {}) {
  const t = String(text || "");
  const n = words(t).length;
  const checks = [];
  const add = (id, status, title, detail, fix = "") => checks.push({ id, status, title, detail, fix });

  // 1. Text can be read
  if (n >= 150) add("text", "pass", "Text can be read", `We read ${n.toLocaleString("en-SG")} words from your resume.`);
  else if (n >= 50) add("text", "warn", "Only a little text could be read", `We read just ${n} words. If your resume is longer, some of it may be in images, text boxes or graphics that software skips.`,
    "Keep all your text as normal text: no text inside images, icons or text boxes.");
  else add("text", "fail", "Almost no text could be read", `We read only ${n} words. Your file may be a scanned image or photo, which most tracking systems can't read.`,
    "Export your resume from Word or Google Docs as a PDF (File → Download → PDF), rather than scanning or photographing it.");

  // 2. Contact details
  const email = EMAIL_RE.test(t), phone = PHONE_RE.test(t);
  if (email && phone) add("contact", "pass", "Contact details found", "We found an email address and a phone number.");
  else add("contact", email || phone ? "warn" : "fail", "Contact details missing",
    `We didn't find ${!email && !phone ? "an email address or a phone number" : !email ? "an email address" : "a phone number"}.`,
    "Put your email and phone number as plain text near the top, not in the page header, an image or an icon.");

  // 3. Standard headings
  const h = findHeadings(t);
  const core = ["experience", "education", "skills"];
  const label = { experience: "Experience", education: "Education", skills: "Skills" };
  const have = core.filter((s) => h.has(s)), lacking = core.filter((s) => !h.has(s));
  if (lacking.length === 0) add("headings", "pass", "Standard section headings found", "We found Experience, Education and Skills headings.");
  else add("headings", have.length >= 2 ? "warn" : "fail", "Some standard headings not found",
    `${have.length ? `We found ${have.map((s) => label[s]).join(" and ")}. ` : ""}We didn't find ${lacking.map((s) => label[s]).join(" or ")}.`,
    `Use plain headings such as ${lacking.map((s) => `"${label[s]}"`).join(", ")} on their own line. Creative headings ("My journey", "What I bring") can confuse software.`);

  // 4. Dates
  const ranges = dateRanges(t);
  if (ranges >= 1) add("dates", "pass", "Dates are readable", `We found ${ranges} date range${ranges === 1 ? "" : "s"} like "Jan 2023 – Present".`);
  else add("dates", "fail", "No readable date ranges found", "We couldn't find dates in a common format next to your jobs or studies.",
    'Write dates as "Jan 2023 – Present" or "2021 – 2023", on the same line as the job or course.');

  // 5. Layout (PDF only)
  if (hints.kind === "pdf") {
    if (hints.twoColumn) add("columns", "fail", "Two-column layout", "Your PDF seems to have two columns of text side by side. Many tracking systems read straight across the page, mixing the columns together.",
      "Use a single-column layout. Our free templates are all single column.");
    else add("columns", "pass", "Single-column layout", "Your text reads top to bottom in one column.");
  }

  // 6. Length
  if (n >= 200 && n <= 1000) add("length", "pass", "Sensible length", `${n.toLocaleString("en-SG")} words: a good length for most roles.`);
  else if (n >= 50) add("length", "warn", n < 200 ? "Quite short" : "Quite long",
    n < 200 ? `${n} words. Most resumes have at least 200, so you may be leaving out useful detail.` : `${n.toLocaleString("en-SG")} words. Most roles need one or two pages (roughly 400 to 1,000 words).`,
    n < 200 ? "Add specific results to your bullets: what you did, the tools you used and what came of it." : "Cut older or less relevant roles down to one line each.");

  // 7. Singapore: personal data that shouldn't be on a resume
  const nric = NRIC_RE.test(t), dob = DOB_RE.test(t);
  if (!nric && !dob) add("personal", "pass", "No NRIC or date of birth", "Good: Singapore resumes don't need them.");
  else add("personal", "fail", `Remove your ${nric && dob ? "NRIC number and date of birth" : nric ? "NRIC number" : "date of birth"}`,
    `We found ${nric && dob ? "what looks like an NRIC number and a date of birth" : nric ? "what looks like an NRIC number" : "a date of birth"}. Employers don't need ${nric && dob ? "these" : "this"} to assess your application.`,
    "Delete it. If an employer needs your NRIC later (for example for your contract), they'll ask. See our guide to the best resume format for Singapore.");

  const passed = checks.filter((c) => c.status === "pass").length;
  return { checks, passed, total: checks.length };
}

// ---------------------------------------------------------------- two-column layout (PDF)

/**
 * @param {{width:number, items:{x:number,y:number,w:number,str:string}[]}[]} pages  PDF text items per page
 * A page counts as two-column when, on at least 30% of its lines, the text splits into two runs
 * separated by a gap wider than 15% of the page, both runs have 3+ real words (so right-aligned
 * dates don't count), and the second run starts at about the same place on those lines.
 */
export function detectColumns(pages = []) {
  let twoColumnPages = 0;
  for (const p of pages) {
    const width = p.width || 600;
    const rows = new Map();
    for (const it of p.items || []) {
      if (!it.str || !it.str.trim()) continue;
      const key = Math.round(it.y / 3);
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push(it);
    }
    const textLines = [...rows.values()];
    if (textLines.length < 8) continue;
    const splits = [];
    for (const row of textLines) {
      row.sort((a, b) => a.x - b.x);
      const runs = [[row[0]]];
      for (let i = 1; i < row.length; i++) {
        const prev = row[i - 1];
        if (row[i].x - (prev.x + (prev.w || 0)) > 0.15 * width) runs.push([]);
        runs[runs.length - 1].push(row[i]);
      }
      if (runs.length < 2) continue;
      const text = (r) => r.map((x) => x.str).join(" ");
      if (alphaWords(text(runs[0])).length >= 3 && alphaWords(text(runs[1])).length >= 3) splits.push(runs[1][0].x);
    }
    if (splits.length < 0.3 * textLines.length) continue;
    const sorted = [...splits].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const aligned = splits.filter((x) => Math.abs(x - median) <= 0.05 * width).length;
    if (aligned >= 0.3 * textLines.length) twoColumnPages++;
  }
  return { twoColumn: twoColumnPages > 0, pages: twoColumnPages };
}

// ---------------------------------------------------------------- job match

let index = null;
/** Recognised tools and skills in the job ad, split into found / missing in the resume. Ad order, ad wording. */
export function jobMatch(adText, resumeText) {
  index ||= makeAliasIndex();
  const ad = String(adText || ""), cv = String(resumeText || "");
  const hits = [];
  for (const [canon, names] of index.groups) {
    let first = null;
    for (const n of names) {
      n.re.lastIndex = 0;
      const m = n.re.exec(ad);
      if (m && (!first || m.index < first.index)) first = { index: m.index, text: m[0] };
    }
    if (!first) continue;
    const inResume = names.some((n) => { n.re.lastIndex = 0; return n.re.test(cv); });
    hits.push({ canon, label: first.text, index: first.index, inResume });
  }
  // A shorter name inside a longer one ("Google" in "Google Analytics") isn't a separate skill.
  const kept = hits.filter((h) => !hits.some((o) => o !== h && o.index <= h.index && o.index + o.label.length >= h.index + h.label.length && o.label.length > h.label.length));
  kept.sort((a, b) => a.index - b.index);
  return {
    found: kept.filter((h) => h.inResume).map((h) => h.label),
    missing: kept.filter((h) => !h.inResume).map((h) => h.label),
  };
}
