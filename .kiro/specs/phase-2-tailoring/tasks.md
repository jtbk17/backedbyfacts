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

- [x] 10. Resume page: flags + actions, override, stale + Re-check, export bar, My resumes; edit any line, reorder, add a line from a fact, edit skills (API done: AT-2.28) — _AT-2.16, 2.17, 2.18 [E2E]_
- [x] 11. Provenance panel + "Report this line" — _AT-2.19, 2.23_

## 2d — Score, gaps, export

- [x] 12. Match panel + gap finder — _AT-2.21_
- [x] 13. `export.js`: PDF (pdf-lib) + Word, Classic and Compact — _AT-2.22_
- [x] 14. Activation, keyboard-only, 375 px browser tests — _AT-2.24, X.4, X.5_

## Found while building 2c/2d

- **Fixed:** the AI's instructions quoted an example plain line ("Keen to bring a careful, data-driven approach"); the checker flags lines that copy the instructions, so an AI that reused the example would have been flagged. The prompt now describes the kind of line instead of quoting one. Caught by the browser tests.
- **Known limit (documented, measured by the real-AI check):** an unknown name that *starts* a sentence isn't treated as a name. The property test (1,000 random lines per run) confirms names mid-sentence are always caught.
- Saved resumes are listed on the Tailor page (no 6th tab on phones).

## Rollout and checks

- [x] 15. **Owner:** (tailoring check done 2026-11-29: 110/110 passed, 0 unsupported valid lines, flag rate 3.6%; still to do: one real link per site, spot-check) migration 0007 + deploy; admin → **Run tailoring check** (≈ US$0.25); one real link per supported site — _AT-2.13–2.15, 2.27_
- [x] 16. **Manual:** (owner: "its good", 2026-11-29) tailor a real job on your phone; check an exported PDF — _AT-2.22_
