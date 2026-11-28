# Testing

Three layers (plan §6). AI output varies between runs, so only the eval layer uses the real model.

## 1. Deterministic unit + API tests (every change)

- `npm test` (Vitest, plain Node, **no network**).
- API tests call the real Worker `fetch` handler with the real migrations, applied to Node's built-in SQLite via `test/d1-shim.js`. `env.AI` is a scripted fake; `fetch` (Resend, Google) is stubbed.
- The validator is fed **hand-written bad AI outputs** (invented numbers, wrong orgs, missing fact_ids, mixed contexts, prompt-injected content).
- These tests must never call a real model. Planned guard (AT-X.6): the test setup replaces `globalThis.fetch` with one that throws on any un-stubbed request.

## 2. AI eval suite (before each phase ships; nightly later)

- Runs real Workers AI calls against fixture Fact Banks × fixture job ads, then checks: 0 `valid` lines containing unsupported content, plus the flag rate (target < 5%).
- **Budget warning:** each tailor is ~400 Neurons against a free quota of 10,000/day **shared with production**. The full 10 × 10 matrix (~40,000 Neurons) doesn't fit on the free plan. Run a reduced matrix (e.g. 4 × 5 = 20 runs ≈ 8,000 Neurons) when the site is quiet, or on Workers Paid (≈ US$0.45 for the full matrix). See tech.md.
- Fixtures: `test/fixtures/` (at least one Singapore-style resume and one prompt-injection job ad).

## 3. End-to-end (main journeys in a real browser)

- Planned: Playwright (`playwright-core`, driving the installed Chrome) against `wrangler dev` with the AI provider set to **mock** (recorded fixture responses), so runs are repeatable and cost nothing. The mock provider must refuse to run anywhere but localhost.
- Until then, E2E checks are scripted Chrome DevTools sessions (sign in, act, assert, screenshot at 360px and 1100px).

## Rules

- Write the failing test first for every rule in product.md.
- A phase is done only when its [U] and [E2E] tests pass, its [E] targets are met, all earlier phases still pass, and [Manual] checks are noted in `PROGRESS.md`.
