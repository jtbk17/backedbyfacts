# Design: Free ATS resume checker

**Status:** approved by the owner 2026-11-30 and built. Requirements decisions: D1 browser-only, no AI (owner, 2026-11-30); D3 checks-passed count, no score (owner, 2026-11-30); D2 `/ats-resume-checker` and D4 no hand-off kept at the recommended defaults.

## Overview

```
content/pages/ats-resume-checker.md   page text (SEO: what an ATS is, what we check, FAQ)
        │  front matter "widget: ats-checker"
        ▼
scripts/site-build.mjs                 adds the checker box + <script type="module" src="/checker.js">
                                       above the article; a <noscript> note says the checker needs JavaScript
public/checker.js  (bundled → dist/checker.js)
   ├─ public/files.js                  existing reader: PDF (PDF.js from /vendor), Word, text; now also
   │                                   returns layout hints from PDF text positions
   └─ public/shared/ats-checks.js      NEW, pure functions, unit-tested:
         readabilityChecks(text, hints) → [{ id, status: pass|warn|fail, title, detail, fix }]
         detectColumns(pageItems)        → { twoColumn: bool, pages: n }
         jobMatch(adText, resumeText)    → { found: [...], missing: [...] }  (uses shared/aliases.js)
```

Nothing runs on the server for a check. No new API route, no storage, no AI call.

## Readability checks (`readabilityChecks`)
Input: the extracted text (after the same tidy-up the app uses) and layout hints. Each check returns pass / warn / fail with plain-English title, detail and fix.

| id | Pass | Warn | Fail |
|---|---|---|---|
| `text` | ≥ 150 words | 50–149 words | < 50 words (likely a scanned image) |
| `contact` | email and phone found | one of the two | neither |
| `headings` | Experience + Education + Skills (with common variants, on their own line) | 2 of 3 | 0–1 |
| `dates` | ≥ 1 date range in a common format per job heading found | some found | none |
| `columns` (PDF only) | single column | — | two columns side by side |
| `length` | 200–1,000 words | outside that range | — |
| `personal` (Singapore) | no NRIC-like number, no date of birth | — | found one (we say which kind, never echo it) |

Summary: "N of M checks passed" (warn counts as not passed); the fixes listed in order of failures first.

Heading variants recognised, e.g. Experience: "Experience", "Work Experience", "Professional Experience", "Employment History", "Work History", "Career History"; Education: "Education", "Qualifications", "Academic Background"; Skills: "Skills", "Technical Skills", "Key Skills", "Core Skills", "Skills & Tools". Case-insensitive, whole line.

NRIC-like: `[STFGM]\d{7}[A-Z]`. Date of birth: "date of birth", "DOB", "born on". Phone: Singapore 8-digit numbers starting 3/6/8/9 with optional +65, or any international form. Email: standard pattern.

## Two-column detection (`detectColumns`)
From PDF.js text items (x position from `transform[4]`, y from `transform[5]`, width): group items into lines by y; a page is "two-column" if, on at least 30% of its text lines, there are two runs of text separated by a horizontal gap wider than 15% of the page width, with the gap at a consistent x position (within 5% of the page width) across those lines. Single-column resumes with right-aligned dates are **not** flagged, because a date run is short (we require both runs to have at least 3 words). Verified against our four template PDFs (single column, right-aligned dates) and a generated two-column sample.

## Job match (`jobMatch`)
- Find every canonical skill in the ad: for each entry in the alias index, `mentionsSkill(adText, canon)`; keep the ad's own wording for display (the first alias matched).
- For each, check `mentionsSkill(resumeText, canon)`. Aliases make names equal only; one skill never implies another (existing rule).
- Output `found` and `missing` in the order they appear in the ad. If the ad mentions no recognised skills: "We didn't recognise specific tools or skills in this ad."

## The page and UI
- Two inputs (tabs on phone, side by side on desktop): **Your resume** (Upload PDF/Word, or paste) and **Job ad (optional)** (paste).
- Under the upload box: "Checked on your device. Your resume isn't uploaded or saved."
- Results: summary line, the checks list (✓ / ⚠ / ✗ icons with text, not colour alone), then the job match lists, then the sign-up box (R4).
- Errors reuse the app's file messages (too big, password-protected, couldn't read).
- Styles in `styles.css` under `.checker`; reuses existing button, card and status chip styles.
- CSP: the public CSP already allows scripts and workers from our own domain; PDF.js is served from `/vendor`. No change.
- GA4 (R5): `gtag("event", "ats_check_run", { mode: "file"|"paste", job_ad: true|false })` and `ats_check_signup_click`, only if `gtag` exists; consent rules unchanged.

## Links
Footer Resources ("Free ATS resume checker"), home page (one line in the ATS section), `/ats-resume-template`, `/resume-templates`, and the ATS blog post. Header stays as it is (already five links).

## Testing
- Unit (`test/ats-checks.test.js`): every row of the checks table; columns on the four template PDFs (read with PDF.js in Node, as the e2e tests already do) and a generated two-column PDF; job match alias rules.
- E2E (`test/e2e/checker.e2e.js`): upload each template PDF and DOCX → results; record all network requests during a check and assert none is a POST and none contains resume text; paste mode; 360 px no sideways scroll; scanned-style PDF → clear message.
- Site tests: page in the page list and sitemap; title/description lengths; links.

## Out of scope (first version)
AI job match; carrying the resume into the app; saving results; a score.
