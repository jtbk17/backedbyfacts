# Changelog

## Unreleased — Phase 1: Fact Bank import and quality (built 2026-11-28, not yet live)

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
