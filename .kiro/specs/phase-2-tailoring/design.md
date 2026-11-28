# Design: Phase 2 — Provenance-verified tailoring, match score, gap finder

**Status:** approved by the owner 2026-11-28. Requirements: `requirements.md`. Decisions for the owner: see "Decisions for the owner" at the end.

## Overview

Two AI calls (parse the job, write the resume) feed a deterministic checker that gives every line a status and its source facts. Job postings, resumes and lines are saved per user so lines can go stale when facts change, be fixed or overridden, be re-checked on export, and be reported. The match score and gap finder are computed in code from the parse and the user's confirmed facts. Export is built in the browser from what the server returns after a final re-check.

## Data Models

Migration `0007_tailoring.sql` (additive).

```sql
CREATE TABLE job_postings (
  id TEXT PRIMARY KEY,                 -- random, not guessable
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  raw_text TEXT NOT NULL,
  parsed TEXT NOT NULL DEFAULT '{}',   -- JSON parsed_requirements
  known_gaps TEXT NOT NULL DEFAULT '[]', -- JSON ["Google Analytics", ...]
  created_at TEXT NOT NULL
);
CREATE INDEX idx_postings_user ON job_postings(user_id, created_at);

CREATE TABLE tailored_resumes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_posting_id TEXT NOT NULL REFERENCES job_postings(id) ON DELETE CASCADE,
  template TEXT NOT NULL DEFAULT 'classic',
  match_score INTEGER,                 -- NULL = no requirements
  match_detail TEXT NOT NULL DEFAULT '{}', -- JSON: matched / missing per category
  sourced_pct INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_validated_at TEXT NOT NULL
);
CREATE INDEX idx_resumes_user ON tailored_resumes(user_id, created_at);

CREATE TABLE resume_lines (
  id TEXT PRIMARY KEY,
  resume_id TEXT NOT NULL REFERENCES tailored_resumes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,               -- denormalised for one-step ownership checks
  section TEXT NOT NULL,               -- summary | role:R1 | projects | certifications | skills
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('claim','heading','contact','boilerplate')),
  text TEXT NOT NULL,
  original_text TEXT,                  -- what the AI wrote (kept when the user edits)
  fact_ids TEXT NOT NULL DEFAULT '[]',
  fact_versions TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('valid','flagged','user_override','stale')),
  flag_reason TEXT,                    -- no source | mixed context | number not in source | date mismatch | unsupported term | unexpected content
  flag_detail TEXT                     -- the term, number or year at fault ("Python", "25", "2021")
);
CREATE INDEX idx_lines_resume ON resume_lines(resume_id, section, seq);

ALTER TABLE feedback ADD COLUMN resume_line_id TEXT;
ALTER TABLE feedback ADD COLUMN fact_ids TEXT;  -- JSON, for wrong_content reports
```

- Heading and contact lines are **not stored**: they're rebuilt from the profile, roles and education every time (one source of truth, so a name change shows up everywhere).
- Ids are random (`crypto.randomUUID()`), unlike fact ids (F1, F2…), because they appear in URLs (`#/resume/<id>`).
- No foreign keys (like the other tables): account delete, posting delete and resume delete remove lines, resumes and postings explicitly, each `WHERE user_id = ?`.

## Components and Interfaces

### Modules

| File | Change |
|---|---|
| `public/shared/numbers.js` | Number words ("twenty-five", "one hundred and fifty", "one thousand"), "per cent", approximation words; `extractNumbers` keeps its signature, so import and nudges get the upgrade too. |
| `public/shared/aliases.js` (new) | Built-in skill aliases (~150 entries); `canon(term)`; `makeAliasIndex(extra)`. Shared so the browser can show "JS = JavaScript" hints. |
| `public/shared/terms.js` (new) | `findTerms(line, vocab)` → the org / title / tool / skill / name-like terms in a line (R4.2); `ORDINARY_WORDS`. |
| `src/provenance.js` (new) | **The checker.** `checkLine(line, ctx)` → `{status, flag_reason, kind, fact_versions}`; `checkResume(lines, ctx)`; `sourcedPct(lines)`; `markStale(lines, facts)`. Pure, no I/O. Replaces `validateTailor`'s line logic; `validate.js` keeps its link / leak helpers, which `provenance.js` imports. |
| `src/joblink.js` (new) | `checkJobUrl(url)` (refuses non-http(s), non-default ports, IP-address hosts, local/internal names, LinkedIn/JobStreet), `fetchJob(url, fetcher)` (manual redirects re-checked, 5 s, 2 MB), site readers: MyCareersFuture feed (`api.mycareersfuture.gov.sg/v2/jobs/<32-hex id>`), Greenhouse (`boards-api.greenhouse.io/v1/boards/<board>/jobs/<id>`), Lever (`api.lever.co/v0/postings/<co>/<id>`), else `JobPosting` JSON-LD, else page text (HTML → text). |
| `src/match.js` (new) | `matchScore(parsed, bank, lines, aiCoverage, knownGaps)` → `{score, matched, missing}` with the formula comment (R20). |
| `src/select.js` (new) | `selectFacts(bank, parsed, limit=60)` (R13). |
| `src/tailoring.js` (new) | Orchestration: parse → select → generate → check → score → save. Re-check, line actions, override. |
| `src/tailor-prompts.js` (new) | `parseJobPrompt` + `checkParsedJob`, `tailorPrompt` (v2), schemas. |
| `src/resumes.js` (new) | Postings / resumes / lines storage, export. |
| `src/db.js` | Postings / resumes / lines CRUD, all `WHERE user_id = ?`; export and account delete include the new tables. |
| `src/index.js` | New routes (see API below); old `POST /api/tailor` becomes a thin wrapper over the new flow until the frontend is switched, then is removed. |
| `public/app.js` | Tailor page (progress states), Resume page (`#/resume/:id`), My resumes list, provenance panel, gap finder, export. |
| `public/export.js` (new) | PDF (vendored pdf-lib) and .docx (existing docx library) from the same resume model; 2 templates. |
| `src/eval-fixtures.js` | + 10 Fact Banks × 10 job descriptions, `jd_prompt_injection`, answer keys; `scoreTailor`. |

### API (all need a session; all scoped to the user; other users' ids → 404)

| Route | What |
|---|---|
| `POST /api/job-link` | `{url}` → `{text, title, company, source}` or 422 "copy and paste" (`src/joblink.js`, R12.2). No AI; rate-limited 10/hour/user. |
| `POST /api/resumes` | `{jobDescription, title?, company?, url?, template?}` → parses, generates, checks, saves; returns the resume view. Counts 1 tailor use (refunded if the AI fails). The old `POST /api/tailor` stays for the current Tailor screen until 2c switches it over, then is removed. |
| `GET /api/resumes` | My resumes: id, job title, company, score, sourced %, created. |
| `GET /api/resumes/:id` | Resume view. **Marks stale lines first** (R11), so every view is honest. |
| `DELETE /api/postings/:id` | Deletes the posting and its resumes. `DELETE /api/resumes/:id` deletes one resume. |
| `POST /api/resumes/:id/recheck` | Re-checks all stale/flagged lines against current facts. No AI. |
| `PUT /api/resumes/:id/lines/:lineId` | `{text?, fact_ids?}` (edit / link a fact / use original wording) → re-checked. |
| `POST /api/resumes/:id/lines/:lineId/override` | → `user_override`, logs `line_override`. |
| `DELETE /api/resumes/:id/lines/:lineId` | Removes a line. |
| `POST /api/resumes/:id/export` | `{format, template}` → re-checks everything; 409 with the line list if anything is flagged/stale; else returns the export model and logs `resume_exported`. The file itself is built in the browser. |
| `PUT /api/resumes/:id/order` | `{section, line_ids}` → reorder one section (R17b). |
| `POST /api/resumes/:id/lines` | `{section, fact_id}` → add a line in the fact's wording, checked (R17b). |
| `PUT /api/resumes/:id/skills` | `{groups}` → remove/reorder skills; stored skills only (R17b). |
| `POST /api/postings/:id/gaps` | `{term, answer: "no"}` → adds a known gap. ("Yes" uses the normal add-fact route with `source: "gap_prompt"`.) |
| `POST /api/resumes/:id/regenerate` | New resume for the same posting, reusing the parse (one AI call, counts 1 tailor use). |
| `POST /api/feedback` | Accepts `resume_line_id`; the server looks the line up (must be the user's) and stores its `fact_ids` itself — the browser can't make them up. |
| `POST /api/admin/tailor-check` | `{bank, job}` index → runs one eval pair with the real AI, returns the score. The admin page loops over all 100 pairs with a progress bar (decision D4). |

## Architecture

Generation pipeline (`tailoring.js`):

1. **Parse** (AI call 1, small): `parseJobPrompt(jd)` → `checkParsedJob` keeps only skills / responsibilities whose words appear in the JD (loose match, same helper as import). Title/company from the user's input win over the parse.
2. **Select** facts (code, R13).
3. **Generate** (AI call 2): the prompt gets the selected facts (id, context, dates, text + metrics, skills tags), the user's skills list, the parsed requirements **minus known gaps**, and the JD wrapped in `<job>` tags as data. Output: `{summary:[line], roles:[{role, bullets:[line]}], projects:[line], certifications:[line], skills:[{group, items}], coverage:[{responsibility, fact_ids}]}`, line = `{text, kind, fact_ids}`.
4. **Check** every line (`provenance.checkResume`) — nothing is reverted or dropped silently any more; a bad line is saved as `flagged` with its reason.
5. **Skills section**: items must exactly match the user's skills list (alias-aware now); others are removed and listed, as today.
6. **Score** (`match.js`) and **save** posting + resume + lines in one batch.

Cost (Claude Haiku 5.5 rates in config): parse ≈ 2.5k in / 0.5k out, generate ≈ 6k in / 2.5k out → **about US$0.0025 per tailored resume**, so the US$5 budget covers roughly 2,000 a month. Regenerate skips the parse.

### The checker in detail (`provenance.checkLine`)

```
evidence(f) = f.text + metrics + skills tags + role org + role title + context_org + dates
1. no valid cited fact (missing / other user / deleted / needs_review)  → flagged "no source"
2. kind = boilerplate and findTerms or numbers present                  → kind = claim, continue
   kind = boilerplate otherwise                                          → valid (no facts needed)
3. cited facts have > 1 distinct non-empty context                       → flagged "mixed context"
4. a number in the line not in normalised numbers(evidence)             → flagged "number not in source"
   (years are handled by step 5, so "2021" isn't reported twice)
5. a year outside [min start, max end] of cited facts (or no dates)     → flagged "date mismatch"
6. a term from findTerms not in evidence (alias-aware, case-insensitive)→ flagged "unsupported term: X"
7. link/email not in evidence, 6-word copy of the prompt, > 400 chars   → flagged "unexpected content"
8. otherwise valid; fact_versions = cited facts' current versions
```
Order matters only for which reason is shown; a line gets the first reason found. Each check is a separate function with its own unit tests and a mutation check.

**Name-like terms (R4.2c)** are the part most likely to over-flag ("Led the Finance team" — "Finance" is capitalised). Mitigation: a word is only reported when it isn't in the evidence **and** isn't in `ORDINARY_WORDS` (~300 common business words that are often capitalised: Finance, Marketing, Sales, Operations, Team, Manager, Singapore, months…). The 2b eval measures the real over-flag rate; if it's above the 5% target, the word list is tuned first (never the rule itself).

### Frontend

- **Tailor page**: paste box, optional title/company, template choice, Generate. Progress states (R16 / AT-2.16) are driven by the server's single response plus timed steps; no streaming needed.
- **Resume page** `#/resume/:id`:
  - Header: job title @ company, match score ring, sourced %, "100% sourced" badge (only at 100).
  - Resume preview in the chosen template. Each claim is a button: tap/hover/focus → "Backed by:" panel with fact text(s), "Edit fact" link (`#/bank?fact=F3`), "Report this line".
  - Flagged lines: amber outline + reason in words + actions (Edit · Link a fact · Use my original wording · Remove · Keep anyway). Stale lines: grey + "Your fact changed — Re-check".
  - Sticky bottom bar: "N lines need attention" or Download PDF / Download Word.
  - Match panel: matched and missing, by category; each missing item has the gap finder (Yes / No).
- **My resumes** `#/resumes`: list with score, sourced %, date, delete. Nav link "Resumes".
- **Interview tie-in**: "Yes" on a gap opens the existing fact form with the skill tag pre-filled and a hint "Describe one time you used Google Analytics — numbers help".

### Export (`public/export.js`)

- **PDF**: pdf-lib (MIT), vendored into `public/vendor/` (the CSP allows only our own scripts). Standard Helvetica/Times fonts → real, selectable text in reading order, single column, ~25 KB files. Known limit: standard PDF fonts only cover Western European characters; others (e.g. Chinese characters in a name) are kept in the Word export but replaced with "?" in the PDF, and the user is told before download. Embedding a CJK font (~5 MB) is left for later if anyone needs it.
- **Word**: the existing in-browser docx builder, updated to the new model and templates.
- **Templates**: Classic and Compact (font sizes, spacing, heading style). Both: name, contact line, summary, experience (title · company · dates, bullets), projects, education, certifications, skills.
- The server's export route re-checks first; the browser builds the file only from what the server returns.

## Correctness Properties

- **P1 — No unchecked claim is shown or exported.** Every claim returned by any route has a status set by `checkLine` against the user's current facts; export re-checks first and refuses if any line is flagged or stale.
- **P2 — `valid` implies supported.** For a valid claim, every number, year, org, title, tool, skill and link in it is in the evidence of its cited facts, which are all the user's own, confirmed and live.
- **P3 — The job description is never evidence.** No check reads the job text; adding any text to it cannot turn a flagged line valid (property test: random injected strings).
- **P4 — Staleness is monotonic.** A line checked against fact versions V stays valid only while every cited fact is still at V, confirmed and live.
- **P5 — Score is computed, not generated.** The match score depends only on the parsed requirements, the user's facts and skills, the known gaps and the lines' statuses; the AI's own claims of coverage count only through cited, confirmed facts used by valid lines.
- **P6 — Isolation.** Every query on postings, resumes and lines filters by `user_id`; another user's id behaves exactly like a missing id.

## Error Handling

- **AI fails, refuses or returns unusable JSON** (either call): existing `generateJson` behaviour — Claude falls back to Workers AI; if both fail, "Tailoring failed — please try again", nothing saved, the tailor use not counted (as today). The pasted job text stays in the box.
- **Parse returns nothing usable**: generation still runs with no requirements; the score shows "—" and the gap finder is hidden.
- **Generated line references an unknown role id**: the line is saved as flagged "no source" (shown, not dropped), so the user sees what happened.
- **Export while lines need attention**: 409 with the list; the page scrolls to the first one.
- **Fact deleted while the resume is open**: the next action re-loads the resume; affected lines turn stale.
- **PDF can't draw a character**: replaced with "?" and the user is warned before download, with Word offered instead.
- **Budget or daily limit reached**: existing Phase 0 messages; Re-check, line edits and export never use AI and always work.

## Testing Strategy

- **2a unit tests** (`test/provenance.test.js`, `test/numbers.test.js`, `test/terms.test.js`): AT-2.1 to 2.12, 2.18 [U], 2.20; hand-written bad AI outputs; every check mutation-tested. No network (AT-X.6): a new shared test setup file replaces `fetch` with one that fails the test on any real network call (today only some test files stub it).
- **2b API tests** (`test/phase2b.test.js`, fake AI): save/load, AT-X.1 for every new route, injection fixture with a canned "bad" AI answer → lines flagged, export/delete include new tables.
- **2b real-AI eval** (admin "Run tailoring check", D4): 10 × 10 matrix; per run: flag rate, valid lines re-checked by a stricter offline check (`strictCheck`: every non-stop word of a valid line must be in its evidence or a small connector-word list), AT-2.14 and 2.15 checks. Results shown on the admin page and copied to PROGRESS.md.
- **E2E** (`test/e2e/phase2.e2e.js`, recorded AI): AT-2.16, 2.17, 2.18, 2.19, 2.21, 2.23, 2.24, X.4, X.5; PDF text extracted with the vendored pdf.js (already used for imports) for AT-2.22's reading-order check.

## Tasks (to be confirmed after review)

**2a — The checker**
1. Number words, "per cent", approximations in `numbers.js` (AT-2.4, 2.5); import checks still pass.
2. `aliases.js` + `terms.js` with the ordinary-words list (AT-2.6, 2.7, 2.8).
3. `provenance.js`: source, mixed context, numbers, dates, terms, boilerplate, injection leftovers (AT-2.1–2.3, 2.9–2.11).
4. `sourcedPct`, `markStale`, `match.js` (AT-2.12, 2.18 [U], 2.20).

**2b — Saved, checked generation**
5. Migration 0007, db CRUD, export + account delete (AT-X.1, X.2, X.3).
6. Job parse prompt + check, `select.js`, tailor prompt v2, `tailoring.js`, new routes.
7. Eval fixtures (10 banks × 10 JDs + injection JD) + admin "Run tailoring check"; privacy policy update.
7b. `joblink.js` + `POST /api/job-link` + link box on the Tailor page (AT-2.25, 2.26).

**2c — The resume screen**
8. Resume page: lines, flags + actions, override, stale + Re-check, export bar, My resumes (AT-2.17, 2.18 E2E).
9. Provenance panel + "Report this line" (AT-2.19, 2.23).

**2d — Score, gaps, export**
10. Match panel + gap finder (AT-2.21).
11. `export.js`: PDF + Word, 2 templates (AT-2.22); activation E2E (AT-2.24); keyboard + 375 px (X.4, X.5).

Rollout: one migration (0007) + deploy at the end of 2b (the old tailor screen keeps working on the new API), then a deploy after 2d. Owner runs the tailoring check after 2b.

## Decisions for the owner

- **D1 — approved 2026-11-28.** Save job descriptions and tailored resumes on the server? (recommended: yes)** Needed for stale detection across visits, re-checking on export, "Report this line", and Phase 3's job tracker. They're private to the user, listed under My resumes with delete, in Download my data, erased with the account. The privacy policy changes from "never stored" to "stored until you delete them". *Alternative:* keep them in the browser only — then stale lines are only caught while the page is open, reports can't point at a line, and Phase 3 would need this change anyway.
- **D2 — approved 2026-11-28: link box for supported sites** (MyCareersFuture, Greenhouse, Lever, plain career pages; never LinkedIn or JobStreet). Investigation: Tested with plain requests: MyCareersFuture works through its public data feed (job id from the link; the page itself is JavaScript-only); Greenhouse and Lever career sites work (public job feeds / structured job data in the page); other company career pages vary; JobStreet refuses automated requests (403); LinkedIn's terms forbid automated reading of its pages. Tests ran from a home connection, not Cloudflare's network. Original note: LinkedIn, MyCareersFuture and JobStreet block automated fetches or need JavaScript to show the job, so it would mostly fail, and fetching links for users is a security risk that needs careful guarding. Can be added later.
- **D3 — approved 2026-11-28.** PDF built in the browser with a bundled library (recommended)**, giving a real "Download PDF" button that works the same on phones. *Alternative:* the browser's Print → Save as PDF, which needs no library but is clumsy on phones and looks different per browser.
- **D4 — approved 2026-11-28: option (a), before each release.** Real-AI tailoring check on demand from the admin page: 100 resumes, about US$0.25 and ~10 minutes per run, before each release. *The plan asks for nightly* — that would be ~US$7.50 a month, more than the whole US$5 budget.
