# Design: Phase 0 — Foundations and guardrails

## Overview

All guardrails sit in one place: a **gate** that runs before every AI call, and an **instrumented adapter** (`src/ai.js`) that every AI call goes through. Settings move from `wrangler.toml` into a D1 `app_config` table, so the owner can change them from `/admin` without a deploy.

```
request → index.js (session, CSRF) → AI endpoint handler
                                        │
                                        ▼
                         gate.js: aiGate(env, req, user, kind)
                           1. email_verified?          → 403
                           2. generation_enabled?      → 503 (kill switch)
                           3. per-user / per-IP / min  → 429 (rate limit)
                           4. site-wide daily neurons  → 429 (busy today)
                           5. per-user daily cap       → 429 (existing quota)
                                        │ ok
                                        ▼
                         ai.js: generateJson(...)  ── each attempt ──► logEvent("llm_call", usage)
                                        │                                  │
                                        ▼                                  ▼
                                   response                  alerts.js: maybeSendQuotaAlert()
```

## Data model (migration `0004_foundations.sql`)

```sql
ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'free';
UPDATE users SET email_verified = 1;          -- every existing account signed in via Google or an email link

ALTER TABLE profiles ADD COLUMN phone TEXT;
ALTER TABLE profiles ADD COLUMN location TEXT;
ALTER TABLE profiles ADD COLUMN linkedin_url TEXT;
ALTER TABLE profiles ADD COLUMN portfolio_url TEXT;
-- profiles.name is used as full_name; profiles.contact stays as the legacy fallback

CREATE TABLE app_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,                 -- NULL when anonymised or signed out
  name TEXT NOT NULL,
  properties TEXT NOT NULL,     -- JSON; ids, counts, enums only
  created_at TEXT NOT NULL
);
CREATE INDEX idx_events_name_time ON events(name, created_at);
CREATE INDEX idx_events_user ON events(user_id);

CREATE TABLE ai_requests (      -- exact rolling 60-second window: one row per AI request
  key TEXT NOT NULL,            -- "u:<userId>" or "ip:<sha256(salt+ip)>"
  at INTEGER NOT NULL           -- epoch ms
);
-- (Changed during build from per-minute buckets: buckets let 11 requests
--  through if they straddle a minute boundary, failing AT-0.2.)

CREATE TABLE alerts_sent (kind TEXT NOT NULL, day TEXT NOT NULL, sent_at TEXT NOT NULL, PRIMARY KEY (kind, day));

CREATE TABLE feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('bug','feature_request','wrong_content','other')),
  message TEXT NOT NULL,
  page_url TEXT, user_agent TEXT, ip_hash TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TEXT NOT NULL
);
```

`ai_requests` rows older than 1 hour, and `events` older than 13 months, are removed by the existing daily cron.

### AppConfig keys and defaults

| Key | Default | Notes |
|---|---|---|
| `generation_enabled` | `true` | Kill switch. |
| `provider_plan` | `"free"` | `free` → billed cost 0. |
| `ai_daily_quota_neurons` | `10000` | Site-wide guard + alert base. |
| `quota_alert_pct` | `80` | |
| `daily_cost_alert_sgd` | `5` | Used only when `provider_plan = "paid"`. |
| `usd_to_sgd` | `1.35` | For `est_cost_sgd`. |
| `model_rates` | `{"@cf/meta/llama-3.3-70b-instruct-fp8-fast": {"in": 26668, "out": 204805}}` | Neurons per M tokens. |
| `usd_per_1000_neurons` | `0.011` | |
| `rate_limit_user_per_min` | `10` | |
| `rate_limit_ip_per_min` | `20` | |
| `plan_limits` | `{"free": {"tailor_per_day": 5, "ai_per_day": 20}}` | Replaces `TAILOR_DAILY_LIMIT` / `AI_DAILY_LIMIT` vars (those stay as fallbacks). |

`src/config.js` exports `getConfig(env)`: it reads all rows, merges them over the defaults, and caches the result in isolate memory for **30 seconds** (meeting the 60-second kill-switch requirement). Invalid stored values fall back to defaults and are reported in `/admin`.

## Components

| File | Responsibility |
|---|---|
| `src/config.js` (new) | Defaults, `getConfig`, `setConfig` (admin, with validation + `admin_config_changed` event). |
| `src/events.js` (new) | `logEvent(env, ctx, userId, name, props)`: allow-listed property keys (no free text); `ctx.waitUntil` so it never blocks. |
| `src/gate.js` (new) | `aiGate(env, request, user, kind)`: the 5 checks in order; returns a ready-made error Response or `null`. Rate counting: `COUNT(*)` of `ai_requests` rows in the last 60 s per key; blocked requests aren't recorded. |
| `src/ai.js` (changed) | Per attempt: read `usage` (or estimate), compute Neurons and costs from config, `logEvent("llm_call")`, then `maybeSendQuotaAlert`. Provider/model from config/env. New `AI_PROVIDER=mock` for E2E: only honoured when the request host is localhost, and returns fixture JSON from `test/fixtures/ai/`. |
| `src/alerts.js` (new) | Sums today's Neurons from `events` (indexed by name + time); on crossing a threshold, `INSERT OR IGNORE INTO alerts_sent` and send via Resend only if a row was inserted (exactly once per day, race-safe). |
| `src/admin.js` (new) | `/api/admin/summary`, `/api/admin/config` (GET/PUT), `/api/admin/feedback`. `requireAdmin` → 403. |
| `src/feedback.js` (new) | `POST /api/feedback` (signed in or not; honeypot; 3/hour/IP for signed-out). |
| `src/auth.js` (changed) | `signIn` sets `email_verified = 1` and `is_admin` from `ADMIN_EMAILS`; logs `signed_in`. |
| `src/db.js` (changed) | Profile fields; export includes them and the user's feedback; delete anonymises events + feedback. |
| `public/files.js` (changed) | Magic-byte checks; 5 MB binary / 1 MB text limits. |
| `public/app.js` (changed) | `#/admin` view; Feedback button + dialog on every page; profile editor fields; maintenance/busy messages. |

## Error responses

| Situation | HTTP | `code` | Message |
|---|---|---|---|
| Unverified email | 403 | `email_unverified` | Please verify your email first |
| Kill switch | 503 | `ai_paused` | AI features are paused for maintenance… |
| Rate limit | 429 | `rate_limited` | You're going a bit fast — wait a minute and try again. |
| Site-wide quota | 429 | `ai_busy_today` | We've hit today's AI limit. Please try again tomorrow. |
| Provider 429 (after 1 retry with backoff) | 429 | `ai_busy` | We're busy right now — try again in a minute. **(AT-9.3)** |
| Non-admin | 403 | `forbidden` | Not allowed |

Raw provider errors are never shown (they're logged as `outcome: provider_error`).

## Testing (tests first)

| Test | Layer | How |
|---|---|---|
| AT-0.1 unverified → blocked, no `llm_call` | U (API) | Insert a user with `email_verified = 0`; call each AI endpoint; assert 403, fake AI not called, no event. |
| AT-0.2 user 11/min → 429 + event | U | Fake clock; 11 tailor calls. |
| AT-0.3 3 accounts on one IP → 429 | U | Same `cf-connecting-ip`, 3 sessions. |
| AT-0.4 `llm_call` has model/tokens/cost > 0 | U | Fake AI returns `usage`; also a no-`usage` case (estimated). |
| AT-0.5 kill switch < 60 s, restore | U + E2E | Toggle via admin API; advance the cache clock 31 s. |
| AT-0.6 / AT-9.4 exactly one alert/day | U | Seed events at 79%, then calls crossing 80%, run twice concurrently; Resend stub called once. |
| AT-0.7 non-admin 403 | U | Every `/api/admin/*` route. |
| AT-0.8 upload checks | U | 6 MB PDF, `.exe` renamed to `.pdf`, `.png`, valid 1 MB PDF, valid DOCX, CSV template. |
| AT-0.9 feedback saved with page_url + user_id | U + E2E | Signed in and signed out; honeypot; 4th anonymous/hour → 429. |
| AT-9.1 only `src/ai.js` touches `env.AI` | U | Scan `src/` for `env.AI.` / `.AI.run`. |
| AT-9.2 model from config | U | Change `AI_MODEL` → the fake receives that model name. |
| AT-9.3 provider 429 → one retry → busy | U | Fake throws 429 twice. |
| Event privacy (no free text) | U | Every emitted event's keys are on the allow-list. |
| Delete account anonymises events/feedback | U | Extends the privacy tests. |

E2E (Playwright with the installed Chrome + mock AI provider) is introduced in this phase for AT-0.5 and AT-0.9; the [U] versions cover the same logic.

## Task plan (preview; written after this design is approved)

Over 10 tasks, so Phase 0 is split per §8 step 5:

- **0a: Guardrails** (7 tasks): migration + config; events helper; gate (verified / kill switch / rate limits / site quota); instrumented `ai.js` + mock provider; alerts; admin API + view; tests for AT-0.1–0.7 and AT-9.x.
- **0b: Profile, feedback, uploads** (5 tasks): profile header fields; feedback API + button; upload magic-byte checks; export/delete updates; E2E harness + AT-0.8, AT-0.9.

## Out of scope for Phase 0

Structured fact fields, versioning and import review (Phase 1); stored resumes and the new validator rules (Phase 2); the full feedback hub (Phase 5).
