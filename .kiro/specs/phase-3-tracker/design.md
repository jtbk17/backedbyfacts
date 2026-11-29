# Design: Phase 3 — Job tracker and outcome capture

**Status:** approved by the owner 2026-11-29 (D1 option C, D2 job title + company in emails, D3 in-app follow-up only, D4 anonymous totals). Requirements: `requirements.md`.

## Overview

A new `applications` table, filled automatically when a resume is downloaded (or by hand), shown as a board on a new **Tracker** page in the app. The existing daily scheduled job also sends the 14-day "did you hear back?" email through Resend. Answer and unsubscribe links work like today's email sign-in links: a random token stored only as a hash, with the secret part in the link's `#` fragment so email scanners can't trigger it.

## Architecture

```
download resume ──► POST /api/resumes/:id/export ──► upsert application (status saved)
Tracker page ──► GET/POST/PUT/DELETE /api/applications ──► applications table
daily cron (03:00 UTC) ──► runOutcomePrompts(): due applications → email (≤ 80/run) + token
email link  /app#/outcome?t=…&a=interview ──► page POSTs /api/outcome {token, answer} (no sign-in needed)
unsubscribe /app#/unsubscribe?t=…  ──► page POSTs /api/unsubscribe {token}
           + List-Unsubscribe-Post (one-click, POST /api/unsubscribe?t=…) for Gmail/Yahoo
```

## Data Models — migration `0008_tracker.sql` (additive)

```sql
CREATE TABLE applications (
  id TEXT PRIMARY KEY,                     -- random
  user_id TEXT NOT NULL,
  job_posting_id TEXT,                     -- NULL for hand-added, or after the posting is deleted
  resume_id TEXT,                          -- latest resume downloaded for this job
  cover_letter_id TEXT,                    -- Phase 4
  title TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  url TEXT,
  status TEXT NOT NULL DEFAULT 'saved' CHECK (status IN ('saved','applied','interviewing','offer','rejected','withdrawn')),
  applied_at TEXT,
  status_updated_at TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  outcome TEXT CHECK (outcome IN ('interview','no_response','rejected')),
  outcome_prompt_sent_at TEXT,
  prompt_dismissed_at TEXT,                -- in-app prompt dismissed
  followup_dismissed_at TEXT,              -- in-app 7-day nudge dismissed (D3)
  source TEXT NOT NULL DEFAULT 'export',   -- export | manual
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_app_posting ON applications(user_id, job_posting_id) WHERE job_posting_id IS NOT NULL;
CREATE INDEX idx_app_user ON applications(user_id, status);
CREATE INDEX idx_app_due ON applications(status, applied_at, outcome_prompt_sent_at);

CREATE TABLE email_tokens (                -- outcome answers + unsubscribe
  token_hash TEXT PRIMARY KEY,             -- sha256 of the token; the token itself is never stored
  user_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('outcome','unsubscribe')),
  application_id TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX idx_email_tokens_user ON email_tokens(user_id);

ALTER TABLE users ADD COLUMN email_reminders INTEGER NOT NULL DEFAULT 1;
```

- **Unique index** enforces "one application per job posting" in the database itself, not just in code.
- Unsubscribe tokens don't expire (an old email's link must keep working) but are single-purpose and per user.
- Account deletion and `exportUserData` include both tables; the daily cleanup removes used/expired outcome tokens after 60 days.

## Components and Interfaces

| File | Change |
|---|---|
| `src/applications.js` (new) | CRUD, `upsertFromExport`, status transitions (sets `applied_at` once, logs `status_changed`), `stats()` (R5). |
| `src/outcomes.js` (new) | `runOutcomePrompts(env, now)`: finds due applications, respects `email_reminders`, caps at 80, creates tokens, sends email, sets `outcome_prompt_sent_at` before sending (so a crash can't double-send). `answerOutcome(token, answer)`, `unsubscribe(token)`. |
| `src/email.js` | `sendEmail` accepts optional `headers` (for `List-Unsubscribe`). |
| `src/tailoring.js` | `exportCheck` calls `upsertFromExport`; `createTailored` accepts `posting_id` to reuse a hand-added job's posting (reads the job ad with AI only then). |
| `src/index.js` | Routes below; cron runs cleanup **and** `runOutcomePrompts`. |
| `src/db.js` | Export + delete include `applications`, `email_tokens`. |
| `public/app.js` | **Tracker** page `#/tracker` (board, card menu, add-by-hand form, notes, stats, in-app prompt banner, follow-up nudge); `#/outcome` and `#/unsubscribe` pages (work signed out); Account page email toggle; nav link "Tracker" (phone tab bar gets 6 items → "Import" moves into the "My facts" page header to keep 5 tabs). |
| `src/admin.js` | Outcome counts + interview rate by match-score band (no individual data). |

### API (signed in unless noted; another user's ids → 404)

| Route | What |
|---|---|
| `GET /api/applications` | Board data + stats + due prompts |
| `POST /api/applications` | Add by hand `{title, company, url?, notes?, status?, jobDescription?}`; a job ad creates a job posting (no AI) linked to the card |
| `GET /api/postings/:id` | A saved job posting's title, company, link and text (to pre-fill the Tailor page) |
| `PUT /api/applications/:id` | `{status?, title?, company?, notes?, url?}` |
| `DELETE /api/applications/:id` | Delete |
| `POST /api/applications/:id/outcome` | In-app answer `{answer}` (same effect as the email link) |
| `POST /api/applications/:id/dismiss` | `{what: "prompt" \| "followup"}` |
| `PUT /api/account/email-prefs` | `{reminders: true \| false}` |
| `POST /api/outcome` (no sign-in) | `{token, answer}` → `{ok, company?}` or "expired" |
| `POST /api/unsubscribe` (no sign-in) | `{token}` or `?t=` (one-click) → `{ok}` |

### The email (draft)

> **Subject:** Did you hear back from {company}?
>
> Hi, two weeks ago you marked your application for **{job title}** at **{company}** as applied. Did you hear back?
>
> [Interview] · [No response yet] · [Rejected]
>
> Your answer updates your tracker. It also helps us learn which resumes lead to interviews; we only ever look at this as anonymous totals.
>
> Don't want these emails? [Unsubscribe]

Plain, short, sent from `noreply@backedbyfacts.com`. No resume text, facts or match details.

## Correctness Properties

- **P1** At most one outcome email per application, ever (`outcome_prompt_sent_at` set in the same statement that selects it, with `WHERE outcome_prompt_sent_at IS NULL`).
- **P2** Only applications still in `applied` 14+ days after `applied_at` are emailed, and only for users with `email_reminders = 1`.
- **P3** A token answers at most once, only before it expires, only for its own application; nothing else about a token is accepted.
- **P4** `applied_at` is set once and never moves.
- **P5** One application per (user, job posting), enforced by a unique index.

## Error Handling

- Resend down or the daily cap reached: the application keeps `outcome_prompt_sent_at` NULL (set back on failure) and is retried the next day.
- Email not configured: no emails; in-app prompts still work.
- Answering a prompt for a deleted application: "This link has expired".
- Drag and drop failing (old browser, touch): the status menu always works.

## Testing Strategy

Unit/API: transitions, upsert on export (no duplicates), stats formula (AT-3.8), cron due/not-due/once-only/cap/unsubscribed (AT-3.3, 3.4, 3.7), token single-use/expiry/tamper/other user (AT-3.5, 3.6, X.1), export/delete, data join (AT-3.9). Fake Resend (captured requests) and a fixed clock. Browser: download → card appears; drag and status menu; email link → answered; second click expired; unsubscribe link; 375 px; keyboard only. Mutation checks on the once-only email, the expiry and the unique-per-posting rule.

## Tasks (to be confirmed after review)

1. Migration 0008 + `applications.js` (CRUD, transitions, upsert on export, stats) — AT-3.1 [U], 3.2 [U], 3.8, X.1–X.3
2. Outcome tokens + `outcomes.js` + daily job + email + unsubscribe (link, header, setting) — AT-3.3–3.7 [U]
3. Tracker page: board, drag + status menu, add by hand, notes, stats, prompts, nudge; nav — AT-3.1, 3.2 [E2E], X.4, X.5
4. Outcome and unsubscribe pages; Account email setting — AT-3.5, 3.7 [E2E]
5. Admin outcome counts + data join; privacy policy; docs — AT-3.9

## Decisions for the owner

- **D1 — approved 2026-11-29: option C.** Add a job by hand (title + company, optional link, notes and **optional pasted job ad**). With a job ad, the card gets "Tailor a resume for this job": the Tailor page opens pre-filled and the new resume reuses the same job posting, so the card stays one card (no duplicate).
- **D2 — approved 2026-11-29: job title and company in the email.** "Did you hear back from Acme about the Data Analyst role?" is far more useful than "about a job you applied to". This means Resend (the email service) also sees that job title and company. The privacy policy would say so. *Alternative:* a generic email with no job details.
- **D3 — approved 2026-11-29: in the app only.** A small "Consider a follow-up" note on the card. *Alternative:* also email it, which doubles reminder emails and uses more of the free email allowance.
- **D4 — approved 2026-11-29: anonymous totals only.** For example "applications with a match score above 70 got interviews twice as often", used to improve the product and possibly shared publicly as aggregate statistics, never anyone's individual jobs. The privacy policy would say so, and outcomes stay deletable with the account. *Alternative:* use outcomes only for the user's own stats.
