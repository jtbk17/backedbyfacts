# Requirements: Free ATS resume checker

**Goal:** a free, no-sign-up page that tells job seekers whether applicant tracking software can read their resume, and which of the job ad's tools and skills their resume shows. It should bring search traffic, help people honestly, and lead naturally into the app.

**Status:** requirements approved by the owner 2026-11-30 (D1 browser-only, no AI; D3 checks passed, no score; D2 and D4 at the recommended defaults).

## Principles
- **Honest results only.** No made-up "ATS score" that claims to predict what a real employer's system will do. There are many ATS products and they differ. Every result says exactly what was checked and why it matters.
- **Private by design (D1).** The resume is read and checked inside the visitor's browser. It is never uploaded, stored or sent to any AI.
- **Useful without signing up.** The full result is shown on the page. Signing up is offered, never required.

## R1. The page
1. Public page at `/ats-resume-checker` (D2), SEO-friendly like the rest of the site: unique title and description, structured data, linked from the header or footer, home page, templates page and the ATS blog post.
2. The visitor can **upload a PDF or Word file** (same reader as the app's import) or **paste the resume text**.
3. Optionally, they can **paste a job ad** to see the job match (R3).
4. A "Check my resume" button shows results on the same page. Nothing leaves the browser; the page says so next to the upload box.
5. Plain explanation on the page (indexable text, written for search): what an ATS is, what this checker does and doesn't do, and a short FAQ.
6. Works at 360 px wide, light and dark mode, keyboard and screen reader friendly.

## R2. Readability checks (can software read it?)
Each check shows ✓ / ⚠ / ✗, a one-line reason, and how to fix it. Checks:
1. **Text can be extracted.** A PDF that's a scanned image (little or no text) fails, with advice to export a text PDF from Word or Google Docs.
2. **Contact details found:** an email address and a phone number in the text. (We don't show or keep them.)
3. **Standard section headings found:** Experience (or Work experience / Employment), Education, Skills. Summary is reported as optional.
4. **Dates readable:** job dates in common formats (e.g. "Jan 2023 – Present", "2021 – 2023").
5. **Reading order looks right** (PDF only): flags text that seems to come from two columns side by side, a common reason software jumbles a resume.
6. **Length:** word count, with a note if it's very short (under about 200 words) or long (over about 1,000 for most roles).
7. **Singapore-specific:** warns if it finds an NRIC-like number or a date of birth, with the reason to remove them (links to our format guide's sources).
8. Each check is described in plain words, e.g. "We found these headings: Experience, Education. We didn't find a Skills heading."

**Summary line** (no score): e.g. "6 of 8 checks passed. Fix the 2 marked below." (D3)

## R3. Job match (does it show what the job asks for?)
1. If a job ad is pasted, find the **tools and skills in the ad that the app recognises** (the app's list of about 190, with alternative names, e.g. "MS Excel" = "Excel").
2. Show two lists: **in your resume** and **not found in your resume**, using the ad's wording.
3. State the limit clearly: "We check the tools and skills we recognise. We don't judge soft skills, years of experience or duties."
4. For missing skills: "Only add a skill if you really have it. If you do, mention it in a bullet that shows how you used it."
5. No AI is used for the match, so results are instant and consistent.

## R4. From checker to app
1. After the results: "Want a version tailored to this job, with every line checked against your real experience? Build it free" → `/app`.
2. No resume text is carried into the app automatically (the visitor imports it there if they want). (D4)

## R5. Measurement
1. GA4 events on the public page, under the site's existing consent rules: `ats_check_run` (with which mode: file / paste, job ad yes / no), `ats_check_signup_click`. **No resume or job text, no check details** sent.
2. Nothing is stored on our server.

## Owner decisions
- **D1. Run in the browser, no AI, no upload** (recommended): free to run, instant, very private ("your resume never leaves your device"). Alternative: use AI for a deeper job match (understands duties and soft skills), but resumes would be sent to the AI and it costs money for every anonymous visitor.
- **D2. Page address:** `/ats-resume-checker` (recommended; matches the search phrase). Pull "ats resume checker" / "resume checker" volume in Keyword Planner if you want to confirm.
- **D3. No score** (recommended): a count of checks passed, not a 0–100 "ATS score". Many competitors show scores, which may get more clicks, but a score would imply a precision we can't back up.
- **D4. No hand-off of the resume into the app** (recommended for the first version): simpler and keeps the "never leaves your device" promise clear. Could be added later.

## Acceptance tests
- **AT-C.1 [U]** Each readability check, on sample texts: passes on a good resume; fails with the right reason on missing headings, missing contact details, unreadable dates, NRIC-like numbers, very short text.
- **AT-C.2 [U]** Two-column detection on PDF text items: flags a side-by-side layout, doesn't flag a normal single-column resume (using the four template PDFs).
- **AT-C.3 [U]** Job match: finds recognised skills in an ad, alias-aware ("MS Excel" in the ad matches "Excel" in the resume), never matches across different skills (Excel doesn't match Python), lists missing ones in the ad's wording.
- **AT-C.4 [E2E]** Upload each template PDF and DOCX: results appear; no network request carries the resume (checked in the browser test); works at 360 px.
- **AT-C.5 [E2E]** Paste a scanned-style empty PDF: clear "we couldn't read text from this file" message.
- **AT-C.6 [U]** Page has title ≤ 60, description 50–160, appears in the sitemap, and all its links work (existing site tests).
- **AT-C.7 [Manual]** Owner tries it with their own resume and a real job ad.
