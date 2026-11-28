# Testing

Three layers (plan §6). AI output varies between runs, so only the eval layer uses the real model.

## 1. Deterministic unit + API tests (every change)

- `npm test` (Vitest, plain Node, **no network**).
- API tests call the real Worker `fetch` handler with the real migrations, applied to Node's built-in SQLite via `test/d1-shim.js`. `env.AI` is a scripted fake; `fetch` (Resend, Google) is stubbed.
- The validator is fed **hand-written bad AI outputs** (invented numbers, wrong orgs, missing fact_ids, mixed contexts, prompt-injected content).
- These tests must never call a real model. Guard (AT-X.6): `test/phase0.test.js`, `test/claude.test.js` and the email/sign-in tests replace `globalThis.fetch` with a stub that throws on any unexpected request; the other API tests use the fake `env.AI` and the Anthropic path is off (`AI_PROVIDER` unset). A global guard for every test file is still to do.

## 2. AI eval suite (before each phase ships; nightly later)

- Runs real Workers AI calls against fixture Fact Banks × fixture job ads, then checks: 0 `valid` lines containing unsupported content, plus the flag rate (target < 5%).
- **Budget warning:** each tailor is ~400 Neurons against a free quota of 10,000/day **shared with production**. The full 10 × 10 matrix (~40,000 Neurons) doesn't fit on the free plan. Run a reduced matrix (e.g. 4 × 5 = 20 runs ≈ 8,000 Neurons) when the site is quiet, or on Workers Paid (≈ US$0.45 for the full matrix). See tech.md.
- Fixtures: `test/fixtures/` (at least one Singapore-style resume and one prompt-injection job ad).
- **Import check (Phase 1, built):** admin page → "Run import check". Runs the 4 fictional resumes in `src/eval-fixtures.js` (fresh grad, mid-career, LinkedIn export, prompt-injection line) through the live import pipeline with the real AI, saves nothing, and scores each against its answer key (all positions found, ≥ 90% of facts under the right job, minimum fact count, nothing from the trap line). About US$0.01 per run on Claude. Uses the site's own key, so no key is needed on a developer machine. Regenerate the fixture PDFs with `node scripts/make-fixtures.mjs`.

## 3. End-to-end (main journeys in a real browser)

- `npm run test:e2e` (builds `dist/` first). `test/e2e/server.mjs` runs the **real Worker** on a local Node server with the in-memory D1 and a fake AI (`srv.ai.reply` returns recorded fixture output). There is **no mock mode in production code**. `playwright-core` drives the installed Chrome (or Edge) headless, at 360–375 px.
- Don't use Playwright's `waitForFunction`: its polling uses `eval`, which our CSP blocks. Use `waitForURL` or `expect.poll` instead.
- Phase 0: `test/e2e/phase0.e2e.js` (kill switch, feedback). Phase 1: `test/e2e/phase1.e2e.js` (activation timing, review actions, nudge, phone width).

## Rules

- Write the failing test first for every rule in product.md.
- A phase is done only when its [U] and [E2E] tests pass, its [E] targets are met, all earlier phases still pass, and [Manual] checks are noted in `PROGRESS.md`.
