# Changelog

## Unreleased — Phase 2a/2b: checked tailoring, behind the scenes (built 2026-11-29, not yet live)

- New line checker: every resume line must be backed by the facts it cites: numbers ("twenty" = 20, "1k" = 1,000, "about 20 per cent" = "~20%"), employers, job titles, tools and skills ("JS" = "JavaScript"), years within the job's dates, and one employer per line.
- Job descriptions and tailored resumes can now be saved line by line, with each line's sources and status; lines go "stale" when a fact they use changes. (The new resume screen comes in 2c.)
- Read a job from a link: MyCareersFuture, Greenhouse, Lever and plain career pages. LinkedIn and JobStreet aren't read (paste the text instead).
- Admin: "Run tailoring check" tests the real AI on 110 made-up resume/job pairs.
- Privacy policy: job descriptions and tailored resumes are stored until you delete them; how job links are fetched.

## 2026-11-28 — Phase 1: Fact Bank import and quality (live)

- Imports **add** facts to your bank as "needs review" instead of replacing it; duplicates are skipped. Works for PDF, Word, pasted text, LinkedIn "Save to PDF" exports and the CSV template.
- Lines where the AI wrote a number or company that isn't in your file are **left out** and listed, never saved.
- New **Review** page: facts grouped by job; confirm, edit, merge, split or delete each one, or "Confirm all" per job. A badge on "My facts" shows how many are waiting.
- Only confirmed facts are used for tailoring.
- Facts now have a type, numbers, skills and an optional organisation; jobs have a separate title and company.
- "Add a number?" prompt on vague facts ("Improved website traffic"); the number you type is saved and counts as evidence.
- Fact bank strength meter ("24 facts · 42% quantified · Add 6 more to reach Strong").
- Edits are versioned; deleted facts are hidden at once and erased after 90 days.
- Number checks understand "2 million", "5k" and "$3M" (closes a gap where an invented "$2 million" could pass).
- Admin: "Run import check" tests the real AI import on 4 fictional resumes.

## 2026-11-28 — Phase 0: Foundations and guardrails (live)

- Claude Haiku 5.5 first, with a US$5/month budget and automatic fallback to the free Cloudflare AI.
- Verified-email gate, kill switch, per-user and per-IP rate limits, daily AI allowance guard, usage and cost logging, alert emails, admin page.
- Resume header fields, Feedback button, upload safety checks, browser tests.
