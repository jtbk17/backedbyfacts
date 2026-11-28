# Tasks: Phase 1 — Fact Bank import and quality

Requirements and design approved by the owner 2026-11-28 ("yes to all" on the 4 decisions in design.md §8). Tests first; a task is done when its tests and all earlier tests pass.

## 1a — Import you can trust

- [x] 1. Migration `0006_fact_bank.sql` (additive) + `splitTitle`/`parseDates` + fact versioning and soft delete in CRUD — _AT-1.10, AT-X.1_
- [x] 2. `src/import-validate.js` with hand-written bad AI outputs — _AT-1.3_
- [x] 3. Extraction prompt/schema v2 (org, type, metrics, skills, context_org) + LinkedIn detection and prompt variant — _R5_
- [x] 4. `POST /api/import` + `importIntoBank` (role matching, duplicate skip, header fill from redaction placeholders, left-out list); `POST /api/import/csv`; old replace-all onboarding endpoints removed
- [x] 5. Tailoring uses confirmed facts only; metrics count as evidence; Tailor page notice — _AT-1.6_
- [x] 6. Fixtures (`src/eval-fixtures.js`, PDFs via `scripts/make-fixtures.mjs`) + answer keys + admin **Run import check** — _AT-1.1, AT-1.2, AT-1.4 (real-AI run pending, see 13)_
- [x] 7. Export includes deleted facts while stored; account delete erases them; daily cleanup erases after 90 days; privacy policy updated

## 1b — Review and quality

- [x] 8. Review API: `/api/review`, confirm, merge, split, metrics, dismiss-nudge — _AT-X.1_
- [x] 9. Review page + import summary (added / skipped / left out) + nav badge — _AT-1.5, AT-X.4_
- [x] 10. `quality.js`: vague detection + strength meter, meter card on My facts — _AT-1.7, AT-1.9_
- [x] 11. Nudge UI + full manual add/edit fact form (type, organisation, numbers, skills); separate job title / company — _AT-1.8, R8_
- [x] 12. Activation browser test — _AT-1.11 (1.9 s with fake AI)_

## Rollout and checks

- [x] 13. **Owner:** `npx wrangler d1 migrations apply resume-tailor --remote` (0006), then `npm run deploy`. Then admin page → **Run import check** (≈ US$0.01) and send me the results; that's the [E] eval for AT-1.1, 1.2 and 1.4. **Result 2026-11-28: 4 of 4 passed** (15 / 9 / 5 / 2 facts; all jobs found; 100% right job; 0 left out; injection line ignored).
- [ ] 14. **Manual:** import your own resume on the live site and walk through the review page on your phone.

## Found while building

- **Fixed:** an invented "$2 million" passed the number check because "2" appeared elsewhere in the resume ("2 semesters"). Number comparison is now scale-aware ("2 million" = 2,000,000, "5k" = 5,000, "$3M"), for import and tailoring alike. Number words ("twenty") are still not recognised (Phase 2 number normalisation); until then a reworded number is left out, never let through.

Tests: `test/phase1a.test.js` (27), `test/phase1b.test.js` (10), `test/quality.test.js` (8), `test/fixtures.test.js` (6), `test/e2e/phase1.e2e.js` (3). Mutation checks (number check off, unreviewed facts used for tailoring, no version bump, "Confirm all" confirming every group) each fail the matching test.
