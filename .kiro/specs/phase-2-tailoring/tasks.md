# Tasks: Phase 2 — Provenance-verified tailoring, match score, gap finder

Requirements and design approved by the owner 2026-11-28 (D1 save resumes: yes · D2 link box for supported sites · D3 in-app PDF: yes · D4 real-AI check before each release). Tests first; a task is done when its tests and all earlier tests pass.

## 2a — The checker (no AI, unit tests only)

- [x] 1. Shared test setup that fails on any real network call — _AT-X.6_
- [x] 2. `numbers.js`: number words, "per cent", approximation words — _AT-2.4, AT-2.5_
- [x] 3. `aliases.js` + `terms.js` (skill aliases, term finder, ordinary words) — _AT-2.6, 2.7, 2.8_
- [x] 4. `provenance.js`: source, boilerplate, mixed context, numbers, dates, terms, unexpected content — _AT-2.1–2.3, 2.9–2.11_
- [x] 5. `sourcedPct`, `markStale`, `match.js` — _AT-2.12, AT-2.18 [U], AT-2.20_

## 2b — Saved, checked generation

- [x] 6. Migration 0007 + db CRUD for postings / resumes / lines; export + account delete — _AT-X.1, X.2, X.3_
- [x] 7. Job parse prompt + check, `select.js`, tailor prompt v2, `tailoring.js`, new routes
- [x] 8. `joblink.js` + `POST /api/job-link` (link box on the page: task 10) — _AT-2.25, 2.26_
- [x] 9. Eval fixtures (10 banks × 10 JDs, injection JD) + admin "Run tailoring check"; privacy policy — _AT-2.13–2.15 (real run: owner)_

## 2c — The resume screen

- [ ] 10. Resume page: flags + actions, override, stale + Re-check, export bar, My resumes; edit any line, reorder, add a line from a fact, edit skills (API done: AT-2.28) — _AT-2.16, 2.17, 2.18 [E2E]_
- [ ] 11. Provenance panel + "Report this line" — _AT-2.19, 2.23_

## 2d — Score, gaps, export

- [ ] 12. Match panel + gap finder — _AT-2.21_
- [ ] 13. `export.js`: PDF (pdf-lib) + Word, Classic and Compact — _AT-2.22_
- [ ] 14. Activation, keyboard-only, 375 px browser tests — _AT-2.24, X.4, X.5_

## Rollout and checks

- [ ] 15. **Owner:** migration 0007 + deploy; admin → **Run tailoring check** (≈ US$0.25); one real link per supported site — _AT-2.13–2.15, 2.27_
- [ ] 16. **Manual:** tailor a real job on your phone; check an exported PDF — _AT-2.22_
