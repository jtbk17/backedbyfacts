# Tasks: Phase 0 — Foundations and guardrails

Split per plan §8 step 5: **0a Guardrails** and **0b Profile, feedback, uploads**. Tests are written first; a task is done only when its tests pass, along with all earlier tests.

## 0a — Guardrails

- [x] 1. Migration `0004_foundations.sql` + `src/config.js` (AppConfig defaults, 30 s cache, validated `setConfig`)
  - _Requirements: 1, 5_
- [x] 2. `src/events.js`: `logEvent` with a property allow-list, `aiUsageToday`; anonymise on account delete; 13-month retention in the daily cleanup
  - _Requirements: 7_
- [x] 3. `src/gate.js`: verified email → kill switch → per-user/per-IP rolling 60 s limits → site-wide daily Neurons → per-user daily cap (refund on AI failure); wired into all 4 AI endpoints
  - _Requirements: 2, 3, 5, 6.4 · AT-0.1, AT-0.2, AT-0.3, AT-0.5_
- [x] 4. `src/ai.js`: per-attempt `llm_call` usage logging (provider usage or ⌈chars/4⌉), Neurons + SGD estimates, billed cost by plan; provider 429 → one retry → `ai_busy`; daily allowance → `ai_busy_today`; model from `AI_MODEL`
  - _Requirements: 4 · AT-0.4, AT-9.1, AT-9.2, AT-9.3_
- [x] 5. `src/alerts.js`: once-per-UTC-day quota (80%) and paid-plan SGD alerts via Resend, race-safe through `alerts_sent`
  - _Requirements: 6 · AT-0.6, AT-9.4_
- [x] 6. Admin: `is_admin` from the `ADMIN_EMAILS` secret at sign-in; `/api/admin/summary|config|feedback` (403 for non-admins); `#/admin` page with usage meter, kill switch, settings editor, feedback list
  - _Requirements: 1 · AT-0.7_
- [x] 7. **Claude Haiku 5.5 provider** in `src/ai.js` (official `@anthropic-ai/sdk`, structured JSON output via `SCHEMAS` in `src/prompts.js`), Workers AI as automatic fallback (Claude error, refusal, no key, or budget used up). **Monthly Claude budget** `monthly_budget_usd` = US$5 (UTC month) with 80% and 100% emails, plus a daily "Claude needs attention" email on key/billing errors. Admin "Claude this month" meter. Data-use terms recorded in tech.md; privacy policy lists Anthropic. Tests: `test/claude.test.js` (23).
  - _Requirements: 4 (usd rates per model) · AT-9.2_
- [ ] 7b. **Production rollout of 7 (owner):** set a monthly spend limit in the Anthropic console (Settings → Limits, US$5); `npm run deploy`; check `/#/admin` shows "Claude this month".
- [x] 8. **Production rollout (owner, done 2026-11-28):** `npx wrangler secret put ADMIN_EMAILS`; `npx wrangler d1 migrations apply resume-tailor --remote` (0004); `npm run deploy`; sign out and in again to get admin; check `/#/admin`.

Test files: `test/phase0.test.js` (25 tests), `test/phase0b.test.js` (20 tests). A mutation check (disabling the verified-email gate, disabling the kill switch, or an off-by-one in the rate limit) fails the matching test each time.

## 0b — Profile, feedback, uploads

- [x] 9. Profile header fields (`email` for the resume [added: can differ from sign-in email; migration 0005], `phone`, `location`, `linkedin_url`, `portfolio_url`): API + "My facts → Profile" editor + resume header order + export; legacy contact line kept until a field is filled
  - _Requirements: 8_
- [x] 10. `POST /api/feedback` (signed in or out, honeypot, 3/hour/IP signed-out) + Feedback button and dialog on every page
  - _Requirements: 9 · AT-0.9_
- [x] 11. Upload safety in `public/files.js`: 5 MB binary / 1 MB text limits, `%PDF-` and ZIP + `word/document.xml` signature checks
  - _Requirements: 10 · AT-0.8_
- [x] 12. Export includes profile fields + the user's feedback; delete anonymises feedback (already done in task 2)
  - _Requirements: 7.4, 8.4, 9.5_
- [x] 13. E2E harness: `npm run test:e2e`. The real Worker on a local Node server (in-memory D1, built `dist/`, fake AI; no mock mode in production code), driven through the UI in the installed headless Chrome or Edge via `playwright-core`, at 360px width. `test/e2e/phase0.e2e.js` (5 tests): AT-0.5 kill switch end to end (pause in admin → maintenance message, no AI call, other pages fine → resume works) and AT-0.9 feedback (signed out, signed in, query strings stripped, honeypot, button on every page). Mutation checks: disabling the kill switch or the honeypot fails the matching test. Note: Playwright `waitForFunction` is blocked by our CSP (it uses eval), so use `waitForURL` or `expect.poll`.
- [ ] 14. **Production rollout of 0b (owner):** `npx wrangler d1 migrations apply resume-tailor --remote` (0005), then `npm run deploy`.
