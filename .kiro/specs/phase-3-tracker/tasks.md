# Tasks: Phase 3 — Job tracker and outcome capture

Approved by the owner 2026-11-29 (D1 option C, D2 job title + company in emails, D3 in-app follow-up only, D4 anonymous totals). Tests first.

- [x] 1. Migration 0008 + `applications.js` (CRUD, transitions, upsert on export, hand-added with optional job ad, stats) + tailoring from a hand-added job — _AT-3.1 [U], 3.2 [U], 3.8, 3.10, X.1–X.3_
- [x] 2. Outcome tokens + `outcomes.js` + daily job + email + unsubscribe (link, header, setting) — _AT-3.3–3.7 [U]_
- [x] 3. Tracker page: board, drag + status menu, add by hand, notes, stats, prompts, follow-up nudge; nav — _AT-3.1, 3.2 [E2E], X.4, X.5_
- [x] 4. Outcome and unsubscribe pages; Account email setting — _AT-3.5, 3.7 [E2E]_
- [x] 5. Admin outcome counts + data join; privacy policy; docs — _AT-3.9_
- [ ] 6. **Owner:** migration 0008 + deploy ✓ (run by Claude 2026-11-29); try the tracker on your phone

## Found while building
- **Fixed (live bug since email sign-in was added):** opening an emailed link in a new, signed-out browser tab (sign-in link, and now answer/unsubscribe links) jumped straight to the sign-in screen, because the app's start-up "am I signed in?" check redirected on "no". It now lets each page decide. Caught by the new fresh-tab browser test; a mutation check confirms the test fails without the fix.
- The Account page still said "job descriptions and tailored resumes are never saved" (untrue since Phase 2); corrected.
- Gmail/Yahoo one-click unsubscribe POSTs from their servers: one dedicated route accepts cross-site requests; it can only turn reminder emails off, for the token's owner.
- Resend free plan (100 emails/day): at most 80 reminder emails per daily run; the rest go the next day.

Tests: `test/phase3.test.js` (21), `test/e2e/phase3.e2e.js` (5). Mutation-checked: emails can't repeat, unsubscribe is respected, links expire, applied_at never moves, downloads create the card, the fresh-tab fix.
