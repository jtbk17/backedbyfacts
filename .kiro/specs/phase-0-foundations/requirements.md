# Requirements: Phase 0 — Foundations and guardrails

## Introduction

The site is free and every AI call draws on a shared daily allowance (Workers AI free plan: 10,000 Neurons/day for the whole account, about 25 tailors). Phase 0 adds the guardrails needed before more users arrive: an admin role and area, verified-email gating, per-minute rate limits, AI usage and cost logging, a kill switch, a daily quota alert, an event log for later phases, structured profile header fields, a minimal feedback button, and file-upload safety checks.

Phase 0 adds no new AI features. It changes only how existing AI calls are gated and logged. Per plan §8, it will be split into two specs if it exceeds 10 tasks (see design.md).

## Glossary

- **AI endpoint:** any route that calls the AI: `/api/onboarding/extract`, `/api/interview/questions`, `/api/interview/fact`, `/api/tailor` (plus Phase 2+ generation and cover-letter routes).
- **Neuron:** Workers AI's billing unit. Llama 3.3 70B fp8-fast: 26,668 per M input tokens, 204,805 per M output tokens.
- **Daily quota:** `ai_daily_quota_neurons` in AppConfig (default 10,000), reset at 00:00 UTC (the provider's reset time).
- **AppConfig:** admin-editable settings stored in D1; changes take effect without a deploy.
- **Event:** a row in the analytics/event log (`name`, `properties` JSON, optional `user_id`).

## Requirements

### Requirement 1: Admin role and area

**User story:** As the owner, I want a protected admin area, so that I can see usage and change settings without redeploying.

1. WHEN a user signs in AND their email is listed in the `ADMIN_EMAILS` var THEN the system SHALL set `users.is_admin = 1`; when it isn't listed, `is_admin` SHALL be set to 0 (so removing someone from the var removes admin on their next sign-in).
2. WHEN a non-admin user opens `#/admin` or calls any `/api/admin/*` route THEN the API SHALL return HTTP **403** and no data. **(AT-0.7)**
3. WHEN a signed-out visitor calls `/api/admin/*` THEN the API SHALL return 401.
4. The admin area SHALL show: today's AI usage (calls, input/output tokens, Neurons, % of daily quota, estimated cost in SGD), per-endpoint breakdown, rate-limit hits, the kill-switch state, editable AppConfig values, and the latest feedback.
5. Every admin change to AppConfig SHALL be logged as an `admin_config_changed` event with the old and new value.

### Requirement 2: Verified email before any AI call

**User story:** As the owner, I want AI features restricted to verified accounts, so that throwaway sign-ups can't spend the shared allowance.

1. WHEN an account is created or signed into via Google (with `email_verified: true`) or via an email sign-in link THEN the system SHALL set `users.email_verified = 1`.
2. WHEN a user with `email_verified = 0` calls any AI endpoint THEN the system SHALL return HTTP 403 with the message "Please verify your email first", AND SHALL make no AI call AND log no `llm_call` event. **(AT-0.1)**
3. Non-AI features (fact bank editing, account page) SHALL remain available to unverified accounts.

### Requirement 3: Rate limits on AI endpoints

**User story:** As the owner, I want per-user and per-IP limits on AI endpoints, so that one person or script can't drain the allowance in a burst.

1. The system SHALL allow at most `rate_limit_user_per_min` (default **10**) AI-endpoint requests per user per rolling 60 seconds; the next request SHALL return HTTP 429 with a friendly message, AND SHALL log a `rate_limited` event (`scope: "user"`). **(AT-0.2)**
2. The system SHALL allow at most `rate_limit_ip_per_min` (default **20**) AI-endpoint requests per client IP per 60 seconds, counted across all accounts from that IP; further requests SHALL return 429 and log `rate_limited` (`scope: "ip"`). **(AT-0.3)**
3. IP addresses SHALL be stored only as salted SHA-256 hashes.
4. Rate-limited requests SHALL NOT call the AI and SHALL NOT use up the user's daily quota.
5. The existing per-user daily caps (tailors and other AI calls) SHALL keep working, now read from AppConfig (`plan_limits.free`).

### Requirement 4: AI usage and cost logging

**User story:** As the owner, I want every AI call logged with its size and cost, so that I know what the free allowance buys and what paid would cost.

1. WHEN an AI call completes (success or failure, including retries) THEN the system SHALL log one `llm_call` event per attempt with: `endpoint`, `model`, `input_tokens`, `output_tokens`, `neurons`, `est_cost_sgd`, `billed_cost_sgd`, `attempt`, `outcome` (`ok | invalid_json | provider_error | quota`), and `user_id`. **(AT-0.4)**
2. Token counts SHALL come from the provider's `usage` field when present; otherwise they SHALL be estimated as ⌈characters ÷ 4⌉ and the event marked `tokens_estimated: true`.
3. `neurons` SHALL be computed from the per-model rates in AppConfig. `est_cost_sgd` SHALL be the list-price equivalent (> 0 for any non-empty call). `billed_cost_sgd` SHALL be 0 while `provider_plan = "free"`.
4. Logging failures SHALL never break or slow the user's request beyond the call itself (best-effort, `waitUntil`).
5. All AI calls SHALL go through `src/ai.js`; a test SHALL fail if any other file references `env.AI`. **(AT-9.1)**

### Requirement 5: Kill switch

**User story:** As the owner, I want to switch off all AI features instantly, so that I can stop spending or stop a bad model without a deploy.

1. WHEN `generation_enabled = false` in AppConfig THEN every AI endpoint SHALL return HTTP 503 with "AI features are paused for maintenance. Your facts are safe — please try again later." AND SHALL make no AI call. **(AT-0.5)**
2. The change SHALL take effect within 60 seconds of being saved (config cache TTL ≤ 30 s).
3. Switching it back on SHALL restore service with no other action.
4. The frontend SHALL show the maintenance message in place of the AI buttons' results, and keep all non-AI features working.

### Requirement 6: Daily quota / cost alert

**User story:** As the owner, I want one email when the day's AI usage gets close to the limit, so that I can act before users hit errors.

1. WHEN the day's logged Neurons reach `quota_alert_pct` (default **80%**) of `ai_daily_quota_neurons` THEN the system SHALL email `ADMIN_ALERT_EMAIL` (via Resend) **once per UTC day**, including usage so far and the top endpoints. **(AT-9.4)**
2. WHEN `provider_plan = "paid"` AND the day's `billed_cost_sgd` passes `daily_cost_alert_sgd` THEN the system SHALL send one alert that day. **(AT-0.6)**
3. Alerts SHALL be de-duplicated with a database uniqueness guard, so concurrent requests can't send two.
4. WHEN the day's Neurons reach `ai_daily_quota_neurons` (site-wide guard) THEN AI endpoints SHALL return the friendly "busy today, try again tomorrow" message without calling the provider, and log `provider_quota_hit`.

### Requirement 7: Event logging helper

**User story:** As a developer, I want one helper to record product events, so that later phases can measure activation, retention and outcomes.

1. The system SHALL provide `logEvent(env, ctx, userId, name, properties)` that writes to an `events` table without blocking the response.
2. Event properties SHALL never contain resume text, fact text, job ad text, email addresses or tokens; only ids, counts, durations and enums. A unit test SHALL enforce this for every event the code emits.
3. Phase 0 SHALL emit at least: `signed_in`, `llm_call`, `rate_limited`, `provider_quota_hit`, `kill_switch_blocked`, `admin_config_changed`, `feedback_submitted`, `import_completed`, `tailor_completed`.
4. WHEN a user deletes their account THEN their events SHALL be anonymised (`user_id = NULL`), not deleted (plan §5).
5. Events older than 13 months SHALL be deleted by the daily cleanup job.

### Requirement 8: Profile header fields

**User story:** As a job seeker, I want my name, phone, location, LinkedIn and portfolio as separate fields, so that my resume header is formatted correctly.

1. The profile SHALL store `full_name` (required) plus `phone`, `location`, `linkedin_url` and `portfolio_url` (optional).
2. URLs SHALL be validated as `http(s)` URLs, or bare `linkedin.com/...` paths normalised to `https://`. The phone SHALL be free text up to 40 characters.
3. The resume header SHALL be built from these fields, in the order: location · phone · email · LinkedIn · portfolio. For existing users, the legacy `contact` line SHALL be shown until any new field is filled.
4. The fields SHALL be editable on "My facts → Profile" and included in "Download my data".

### Requirement 9: Minimal feedback button

**User story:** As a user, I want to report a problem or idea from any page, so that the owner hears about it.

1. Every page (signed in or not) SHALL show a "Feedback" button that opens a form with **type** (Bug / Feature request / Wrong or made-up content / Other) and **message** (1–2,000 characters).
2. WHEN submitted THEN a `feedback` row SHALL be saved with type, message, `page_url`, `user_agent` and `user_id` (null if signed out), status `new`. **(AT-0.9)**
3. Signed-out submissions SHALL be limited to 3 per hour per IP, and a filled honeypot field SHALL be silently discarded.
4. Feedback SHALL appear in the admin area. (The full hub is Phase 5.)
5. On account deletion, the user's feedback SHALL be deleted, including copies of reported resume lines (owner decision 2026-12-12; was: anonymised).

### Requirement 10: File upload safety

**User story:** As the owner, I want resume uploads checked, so that only real PDF/Word files are processed.

1. Binary resume uploads SHALL be at most **5 MB**; larger files SHALL be rejected with a clear message.
2. A file SHALL be accepted as PDF only if its first bytes are `%PDF-`, and as DOCX only if it is a ZIP (`PK\x03\x04`) containing `word/document.xml`, **regardless of extension**. A `.exe` renamed to `.pdf`, or a `.png`, SHALL be rejected with a clear error. **(AT-0.8)**
3. Text uploads (`.txt`, `.csv`, including the CSV template) SHALL remain allowed, at most 1 MB, and SHALL be decoded as text only.
4. Files SHALL be read in the browser and SHALL never be sent to or stored on the server; only extracted text is sent (≤ 30,000 characters). The privacy policy already states this.
