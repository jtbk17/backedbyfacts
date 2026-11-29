# Progress

## Status (2026-11-28)

- **Content strategy Wave 1 — built 2026-11-29 (local, not yet live)** (owner's sheet "BackedByFacts content architecture and keyword map"): home H2 "Build your resume online for free" + CV wording; format post retitled to "best resume format" with answer-first opening, format comparison table, fonts and sizes, and links to official sources (PDPC, TAFEP, MOM, each checked); new /blog/cv-vs-resume; new /resume-templates hub with 4 real templates (ATS, one-page, fresh graduate, career change; Word + PDF, built by the app's export code); ATS post retitled so it doesn't compete with the template page; header adds Templates and Examples; breadcrumbs follow hubs. Dates corrected to the real 2026-11-29 everywhere; the build now refuses future-dated posts and Markdown links in front matter.
- **Phase 3 (job tracker + outcome capture) — live 2026-11-29** (migration 0008 + deploy run by Claude at the owner's request). Spec approved (D1 option C, D2 job title + company in emails, D3 in-app follow-up, D4 anonymous totals). Tracker board (drag on desktop, status menu everywhere), cards created on download (one per job), hand-added jobs with optional job ad → "Tailor a resume for this job", 14-day "did you hear back?" email (single-use links, ≤ 80/day) + in-app prompt, 7-day in-app follow-up nudge, unsubscribe (link, Gmail/Yahoo one-click, Account setting), personal stats, admin anonymous totals, privacy policy updated. **Also fixed a live bug:** email sign-in links opened in a new signed-out tab bounced to the sign-in screen. 364 unit/API + 24 browser tests pass.
  - **Waiting on the owner:** try the tracker on your phone; try "Email me a sign-in link" from a new tab; GA check (gcs=G101 before any click, G100 after Decline).
  - GA4 consent changed 2026-11-29: on by default with opt-out, opt-in for EEA/UK/CH.
- **Public website + SEO + GA4 — live 2026-11-29** (deployed by Claude at the owner's request; live checks: pages 200, unknown 404, http/www/.html → https 301, /app noindex with strict CSP). Home, How it works, FAQ, privacy as static pages from Markdown (`content/`); guides system with a template (owner writes guides); app moved to `/app` (old links redirect); sitemap, robots, canonical, link previews, structured data, real 404; GA4 with consent banner (Consent Mode v2, advanced) on public pages only; app sends 5 event names from the server (only with consent). 342 unit/API + 19 browser tests pass. See `.kiro/specs/public-site/tasks.md`.
  - **SEO content (live 2026-11-29):** home retargeted to "free AI resume builder, ATS-friendly" (from the owner's Keyword Planner data: ATS terms ≈ 500/mo each in SG); blog at /blog with 5 posts (Singapore resume format + formatting, fresh graduate resume, tailoring honestly, ATS-friendly resume, cover letter); /resume-examples (6 made-up SG examples); /ats-resume-template with free Word/PDF downloads built by the app's own export code; product screenshot, WebApplication + breadcrumb data, PNG icons; broken-link test. 12 public pages in the sitemap.
  - **Search Console:** verified; sitemap read 2026-11-29, Success, 4 pages discovered.
  - **Waiting on the owner:** GA4 Realtime check; PageSpeed score; review page text; first guide; optional Cloudflare "Always Use HTTPS" toggle.
  - Next: Phase 3 (job tracker).
- **Phase 2 (provenance-verified tailoring) — live 2026-11-29; owner checked it on the live site ("its good").** Spec approved 2026-11-28 (D1 save resumes, D2 link box for supported sites, D3 in-app PDF, D4 real-AI check before each release). **2a done (local):** number words, skill aliases, term finder, the line checker, sourced %, stale lines, match score; AT-2.1–2.12, 2.18 [U], 2.20, X.6 pass; every rule mutation-checked. Known limit: a capitalised word that *starts* a sentence isn't treated as a name unless it's a known skill or one of the user's orgs/titles. **2b done (local):** saved job postings / resumes / lines (migration 0007), job-ad reading with a check that drops requirements the ad doesn't contain, fact selection, generation as checked lines (flagged, never silently rewritten), line edit / link a fact / original wording / override / remove, Re-check, export check (409 while lines need attention), known gaps + regenerate, job links (MyCareersFuture, Greenhouse, Lever, plain pages; never LinkedIn/JobStreet; strict safety checks), admin "Run tailoring check" (10 banks × 11 jobs), privacy policy updated. 342 unit/API tests + 8 browser tests pass; mutation-checked. **2c + 2d done (local, 2026-11-29):** new Tailor page (paste or link; saved resumes listed), resume page (tap a line → Backed by / edit / link a fact / original wording / keep anyway / move / remove / report), stale lines + Re-check, downloads blocked while lines need attention, match panel with gap finder (Yes → tagged fact form, No → known gap), regenerate, PDF (pdf-lib) and Word downloads in Classic / Compact. Old `/api/tailor` and the old result page removed. 324 unit/API tests + 13 browser tests pass (twice in a row); sign-up → exported resume 2.5 s with the fake AI.
  - **Owner checks done 2026-11-29:** deployed; live resume page, gap finder and PDF checked.
  - **Eval flag rate (Phase 2), real AI (Claude), 2026-11-29: 3.6%** of 985 claim lines (target < 5%). 110 of 110 pairs passed; 0 valid lines looked unsupported to the stricter re-check (AT-2.13); no-Python and injection checks passed (AT-2.14, 2.15). Flags: mixed context 20, number not in source 10, no source 3, unsupported term 2. Mixed context is the biggest share: candidate for prompt tuning later (one employer per summary line).
  Next: Phase 3 (job tracker): spec to be written and reviewed first (planned for 2026-11-29). See `.kiro/specs/phase-2-tailoring/tasks.md`.
- **Phase 1 (Fact Bank import and quality) — live 2026-11-28.** Spec approved ("yes to all"). Import adds facts for review, import validator, LinkedIn PDFs, review page (confirm / edit / merge / split / delete / confirm all), nudges, strength meter, versioning + soft delete, confirmed-only tailoring, admin "Run import check". 241 unit/API tests + 8 browser tests pass; mutation-checked. See `.kiro/specs/phase-1-fact-bank/tasks.md`.
  - **Real-AI import check (Claude, live): 4 of 4 passed** — fresh grad 15 facts, mid-career 9, LinkedIn PDF 5, prompt-injection 2; every job found, 100% under the right job, 0 left out, nothing from the trap line, 4.8–10.1 s each (AT-1.1/1.2/1.4).
  - **Still to do (owner):** import your own resume on your phone and walk through Review (task 14).
  - Known limit: number words ("twenty") aren't matched to digits until Phase 2; such lines are left out, not let through.
- **Phase 0 — complete** (0a + 0b live; Claude Haiku provider with US$5/month budget live; E2E harness built).

- **Deployed 2026-11-28:** UX redesign (Backed by Facts branding, grouped "My facts", phone tab bar, results with gap → "Add a fact") + Cloudflare `API_LIMITER` binding (120 req/60 s per user/IP).
  - Limiter check: locally it blocks exactly (120 × 200, then 429). **In production, 550 requests in ~1 minute from one IP were never blocked.** The binding is documented as approximate, per Cloudflare location and eventually consistent. Kept on (harmless), but **not relied on**: Phase 0 adds exact D1-counted per-minute limits on AI endpoints.
- **Git:** local repository created (branch `main`), nothing pushed anywhere.
- **Phase 0b built locally, not yet live** (2026-11-28): resume-header fields (separate resume email, phone, location, LinkedIn, portfolio), Feedback button on every page (signed in or out, honeypot, 3/hour/IP signed-out), uploads checked by file content (5 MB PDF/Word, 1 MB text; renamed .exe/.png rejected). 167 tests pass; mutation-checked. Needs: migration 0005 + deploy (owner). Not browser-checked: headless Chrome wouldn't start this session.
- **Phase 0a (guardrails) — LIVE** (deployed by owner 2026-11-28; admin page confirmed working). Built 2026-11-28: verified-email gate, kill switch, exact per-user (10/min) and per-IP (20/min) AI rate limits, site-wide daily Neuron guard, per-attempt AI usage/cost logging, once-a-day quota/spend alerts to hello@backedbyfacts.com, admin role + `#/admin` page, event log. 147 tests pass. Checked in a real browser (admin vs non-admin, kill switch from the UI → users see the maintenance message).
  - **Waiting on the owner:** the production steps were blocked for the assistant (correctly; they change the live site). See `.kiro/specs/phase-0-foundations/tasks.md` task 8.
  - Known local issue: a few headless Chrome test processes from scripted browser checks couldn't be terminated from the sandbox (they hold port 9333). Harmless; they go away on restart.

- **Tests:** 122 unit/API tests passing (`npm test`).
- **Plan:** "Build Prompt for Kiro" (Phases 0–5). Steering files written. Phase 0 requirements and design **approved 2026-11-28**.

## What already exists (codebase summary)

| Area | Today |
|---|---|
| Stack | One Cloudflare Worker (API + static site), D1, Workers AI (Llama 3.3 70B, free plan), Resend. Plain JS, no framework. See `.kiro/steering/tech.md`. |
| Users & auth | `users(id, email, created_at, last_seen_at)`, one account per verified email. Google OAuth + email sign-in links (Resend). Sessions are hashed tokens, 7 days. Invite list (`ALLOWED_EMAILS`), user cap (`MAX_USERS = 10`). No passwords, so **every account's email is verified by construction**. |
| Profile | `profiles(name, contact)`: a single free-text contact line. |
| Fact Bank | `roles(id R1…, title "Title, Company", dates)`, `education(text, dates)`, `facts(id F1…, kind = role id \| P \| C \| G, text)`, `skills(list)`. Hard delete, no versions, no confidence/source. |
| Import | PDF/DOCX/TXT/CSV read **in the browser**; text is sent to the AI for extraction, with emails/phones/links redacted first. Numbers not in the source are flagged on the review screen. CSV template imports without AI. |
| Mini interview | Note → 2–4 questions → one fact; numbers the user didn't type are flagged; one "no numbers" nudge. |
| Tailoring | One AI call returns JSON (requirements, summary, roles, projects, certifications, skills) citing fact ids. A **deterministic validator** (`src/validate.js`) then drops lines with no valid source, prunes off-role citations, **reverts** lines whose numbers/links aren't in the cited facts to the original fact text, removes unknown skills, forces evidence-less requirements to "gap", blocks prompt-leak text, and takes identity from the DB. Fit score = (match + ½ partial) / total. Integrity line. **Results are never stored.** |
| Export | `.docx` built in the browser + copy as text. No PDF export. |
| Limits | Per-user daily counters in `usage` (5 tailors, 20 other AI calls); refunded if the AI call fails. Optional per-minute limiter binding (off). |
| Privacy | Account page: download my data (JSON), sign out everywhere, delete account (hard-deletes everything). Daily cleanup cron. Privacy policy at `/privacy`. |
| Security | CSP, HSTS, X-Frame-Options, Permissions-Policy, Origin/Sec-Fetch-Site CSRF check, 100 KB body cap, `user_id` scoping, prompt-injection checks in the validator. |
| Missing entirely | Admin role/area, events/analytics, cost/quota logging, kill switch, alerts, feedback, job tracker, cover letters, PDF export, structured fact fields (org/role/dates/metrics/skills/type), fact versioning/soft delete, stored resumes, skill aliases, E2E framework, git. |

## How the plan maps onto it

| Plan item | Mapping |
|---|---|
| `User.email_verified` | Always true for Google and email-link accounts. Add the column anyway (true at sign-in) and gate AI endpoints on it (defence in depth; AT-0.1). |
| `User.is_admin`, `plan` | New columns. Admins are bootstrapped from a new `ADMIN_EMAILS` var at sign-in. |
| Profile header fields | Add `phone, location, linkedin_url, portfolio_url` to `profiles`; keep `contact` as a fallback until the user fills the new fields. |
| `Fact` (type, context_org/role, dates, metrics, skills, source, confidence, version, deleted_at) | Large change (Phase 1). Today org/role/dates live on `roles` ("Title, Company" in one string). Plan: migrate each role-linked fact to `context_org`/`context_role`/dates from its role, keeping `roles` as the grouping. |
| `AppConfig` (admin-editable, no deploy) | New `app_config` D1 table. Today, limits are `wrangler.toml` vars, which need a deploy to change (conflicts with AT-5.2). |
| `Event` | New `events` table + `logEvent()` helper (Phase 0). |
| Provider adapter (§9) | Already exists: `src/ai.js` `generateJson()` is the only `env.AI` caller. Phase 0 adds usage logging, the quota guard, the kill switch, a fake AI in the E2E test server (`test/e2e/server.mjs`, not a production mock mode), and model/provider from config. Claude Haiku 5.5 is the first-choice provider (task 7). |
| Validator (Phase 2) | Extend `src/validate.js`; don't rewrite it. Add per-line `validation_status` + `flag_reason`, number-format equivalence ("1k", "twenty", "per cent"), unsupported-term checks with `SkillAlias`, date and mixed-context checks. |
| PDF export, tracker, cover letters, feedback hub | New (Phases 2–5). |

## Conflicts and decisions needed

1. **Auto-fix vs flag-and-block (Phase 2).** Today the validator **auto-reverts** a bad line to the original fact text, or drops it, so output is always safe to copy. The plan **flags** lines and **blocks export** until the user fixes or overrides them. *Recommendation:* adopt the plan's flags, but keep auto-revert as a one-click "Use my original wording" fix on each flagged line.
2. **Storing tailored resumes (Phases 2–3). DECIDED 2026-11-28: store them.** Tailored resumes and job descriptions will be saved (needed for the tracker, stale detection, outcomes and analytics). The privacy policy must be updated **in the same change that starts storing them** (it currently promises they are never stored), and both must be included in "Download my data" and erased by "Delete my account".
3. **DONE 2026-11-28 (code; deploy pending): switched to Claude Haiku 5.5 (`claude-haiku-5-5`) into Phase 0**, through the existing provider adapter (`src/ai.js`), with Workers AI kept as a config fallback. Before switching: verify and record Anthropic's API data-use terms in tech.md (as was done for Cloudflare), add an `ANTHROPIC_API_KEY` Worker secret, and update the privacy policy (Anthropic becomes a processor). Budget estimate for 100 users × 10 tailors/day: ~SGD 45–55/month (see tech.md). Original note follows.
   **Free AI capacity vs the plan's fair-use numbers.** The plan suggests 20 generations/day per user. On the free plan the **whole site** gets ~25 tailors/day (10,000 Neurons). The nightly 10 × 10 eval (~40,000 Neurons) also can't run on the free plan without starving users. *Options:* (a) stay free: tight caps (e.g. 3–5 tailors/user/day) + a site-wide guard + a reduced eval matrix; (b) Workers Paid at US$5/month, where each extra tailor costs ≈ SGD 0.006. **Your call.**
4. **AT-0.4 "cost_sgd > 0" vs §9 "cost field is 0 on free".** *Proposal:* log `neurons` and `est_cost_sgd` (the list-price equivalent, always > 0), plus `billed_cost_sgd` (0 on Free).
5. **AT-0.8 file storage.** Files are never uploaded; they're parsed in the browser. "Deleted after parsing" is satisfied by design. The 5 MB / signature checks run in the browser. The server only ever accepts text (capped at 30,000 characters).
6. **"PDF/DOCX only" vs existing .txt/.csv import.** The CSV template (no-AI import) and .txt were added at your request. *Proposal:* keep them as text formats; apply the signature check to binary uploads only.
7. **Admin 403 vs our 404 convention.** Cross-user record access returns 404 (doesn't reveal existence). The plan wants 403 for admin routes. *Proposal:* admin routes return 403, per the plan.
8. **Version control. DONE 2026-11-28:** local git repository.
9. **Name.** The codebase calls itself "Resume Tailor"; the brand is "Backed by Facts". The UI rename is in the undeployed redesign.

## Next

1. You: review `.kiro/specs/phase-0-foundations/requirements.md` and `design.md`, and decide conflicts 2 and 3 (they shape Phases 2–5, not Phase 0).
2. You: `npx wrangler login` so the redesign (and later Phase 0) can be deployed.
3. Then: Phase 0 tasks (tests first).
