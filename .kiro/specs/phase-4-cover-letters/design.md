# Design: Phase 4, cover letters

**Status:** approved by the owner 2026-12-02 and built. One change while building: cover letters got their own small storage functions in `src/resumes.js` (and the service in `src/cover-letters.js`) instead of reworking the resume storage to take table descriptors, so the working resume code wasn't touched; both call the same checker. Requirements approved 2026-12-02 (D1 resume page + tracker card, D2 5 a day, D3 PDF + Word + copy, D4 contact name from the job ad when verified).

## Overview

```
Resume page / tracker card ── "Write a cover letter" (tone, length) ──► POST /api/cover-letters
                                                                          │ aiGate("cover_letter")  (5/day, kill switch, budget)
                                                                          │ coverLetterPrompt(bank, posting, tone, length)  → AI (contact details hidden)
                                                                          │ checkCoverLetterOutput (shape)
                                                                          │ toLetterLines → checkLine (same Phase 2 checker, with the job's company/title allowed)
                                                                          ▼
                                                            cover_letters + cover_letter_lines (D1 tables)
#/cover-letter/<id> ── line tools (edit, link fact, original, remove, keep anyway), greeting edit, regenerate
                    └─ Download PDF / Word, Copy text ── POST /export (refuses if flagged/stale) ── links tracker card
```

## Data (migration 0009)
```sql
CREATE TABLE cover_letters (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, job_posting_id TEXT NOT NULL,
  resume_id TEXT,                              -- the resume it was started from, if any
  tone TEXT NOT NULL CHECK (tone IN ('concise','warm','formal')),
  length TEXT NOT NULL CHECK (length IN ('short','standard')),
  greeting TEXT NOT NULL,                      -- "Dear Hiring Manager," or a verified name; user-editable
  sourced_pct INTEGER, created_at TEXT NOT NULL, last_validated_at TEXT NOT NULL
);
CREATE TABLE cover_letter_lines (               -- same columns as resume_lines
  id TEXT PRIMARY KEY, letter_id TEXT NOT NULL, user_id TEXT NOT NULL,
  section TEXT NOT NULL,                       -- para:1 … para:4
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('claim','boilerplate')),
  text TEXT NOT NULL, original_text TEXT,
  fact_ids TEXT NOT NULL DEFAULT '[]', fact_versions TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('valid','flagged','user_override','stale')),
  flag_reason TEXT, flag_detail TEXT
);
CREATE INDEX idx_cover_letters_user ON cover_letters(user_id, created_at);
CREATE INDEX idx_cover_letter_lines_letter ON cover_letter_lines(letter_id, seq);
```
`applications.cover_letter_id` (already exists) is set on export. Deleting a posting or the account deletes its cover letters; both tables join `USER_TABLES` and "Download my data".

Separate tables (not reusing `resume_lines`) keep ownership checks and deletes simple. The line operations are shared: the existing resume line helpers in `src/resumes.js` take a small descriptor `{ doc: "cover_letters", lines: "cover_letter_lines", key: "letter_id" }` instead of hard-coded table names, so edit / override / remove / recheck / stale code is one implementation for both.

## Checking (`src/provenance.js`)
- **Section:** `para:N` sections allow any fact kind (like the summary); a single line still can't mix two jobs (mixed-context check unchanged).
- **Job company and title allowed (R2.4):** `makeContext(bank, { allow: [posting.company, posting.title] })`. Before the boilerplate "claim-y" test and the term check, exact (case-insensitive, whole-phrase) occurrences of those strings are masked. Anything else that looks like a name still needs a fact, so a wrong company name ("Changi Freight" when the job is at "Peranakan Home") is flagged (AT-4.6).
- **Boilerplate (R2.3):** unchanged rule: numbers, tools, skills, employers, titles or other names make a line a claim. "I have 5 years of SEO experience" → claim → no fact → flagged (AT-4.3).
- Stale detection and recheck: the existing `markStale` / `recheckLines`, with the same `allow` list.

## Greeting (`verifyGreeting`, R1.5 / AT-4.8)
The AI returns `contact_name` (or null). The app uses `Dear <name>,` only if: the name appears word for word in the job description; it's 2 to 6 words of letters (plus `.`, `'`, `-`, and titles like Ms / Mr / Dr); it has no digits or links; and it isn't the company name. Otherwise `Dear Hiring Manager,`. The user can edit the greeting (plain text, 60 characters max, no links).

## AI prompt (`src/cover-letter-prompts.js`)
- Input: the same numbered fact lines the tailoring prompt uses (contact details masked), the parsed job (title, company, must-haves, responsibilities), the job description text (for the contact name only, inside the existing untrusted-data fence), tone, length.
- Output JSON: `{ contact_name: string|null, paragraphs: [{ lines: [{ text, kind: "claim"|"boilerplate", facts: ["F3", …] }] }] }`. 3–4 paragraphs, up to 6 lines each.
- Instructions: only facts given; claims cite their facts; boilerplate never states experience, numbers, tools or employers; tone guide (concise = plain and direct; warm = friendly, personal; formal = traditional business letter); target words (short 130–170, standard 220–280).
- `checkCoverLetterOutput`: shape and size checks; one retry on a bad shape, same as tailoring.
- Uses `aiGate(c, "cover_letter", "cover_letter", …)`; `plan_limits.free.cover_letter_per_day` (default 5, editable in admin settings).

## API
| Method | Path | |
|---|---|---|
| POST | `/api/cover-letters` | `{ posting_id, resume_id?, tone, length }` → generate, check, save |
| GET | `/api/cover-letters/:id` | letter + lines + posting title/company |
| PUT | `/api/cover-letters/:id` | `{ greeting }` |
| POST | `/api/cover-letters/:id/regenerate` | `{ tone?, length? }` → new letter (counts toward the limit) |
| PUT / POST / DELETE | `/api/cover-letters/:id/lines/:lineId` (+ `/override`) | same as resume lines |
| POST | `/api/cover-letters/:id/recheck` | |
| POST | `/api/cover-letters/:id/export` | `{ format: pdf|docx|copy }` → 409 if any line flagged/stale; links tracker; logs event |
| DELETE | `/api/cover-letters/:id` | |
Every route checks ownership (404 for anyone else's).

## UI (`public/app.js`)
- **Start:** "Write a cover letter" on the resume page (next to the download bar) and on tracker cards that have a job ad. A small panel: tone (3 buttons), length (2 buttons), "Write it". Shows "N of 5 cover letters left today".
- **Page `#/cover-letter/<id>`:** header like the resume page (job title at company, "% of lines backed by your facts"), the letter laid out as a letter (header, date, greeting, paragraphs, sign-off), each sentence a tappable line with the same panel as resume lines (facts behind it, edit, link a fact, original wording, remove, keep anyway). Greeting has an edit button. Regenerate (with tone/length), Delete.
- **Export bar:** Download PDF, Download Word, Copy text; blocked with "N lines need attention" while any line is flagged or stale. Copy uses the clipboard and confirms "Copied".
- The line component is shared with the resume page (extracted from the current resume code), so both behave the same.

## Export (`public/export.js`)
`buildCoverLetterPdf(letter)` and `buildCoverLetterDocx(letter)`: same fonts and margins as the Classic resume; header (name, contact line), date, greeting, paragraphs, "Yours sincerely," (formal) or "Best regards," (concise / warm), name. File name `Cover letter - <Company> - <Name>.pdf`. `coverLetterText(letter)` for copy.

## Tracker
On export: find or create the application for the posting (as resume downloads do) and set `cover_letter_id`. Tracker cards show "Cover letter ✓" linking to it; card menu gets "Write a cover letter" when there's a job ad and no letter yet.

## Events, privacy
- Activity log: `cover_letter_created` (tone, length, lines, valid, flagged), `cover_letter_exported` (format). Admin Users card: "Made a cover letter" in feature use.
- GA4 server events: add `cover_letter_created` to the allowed list (name only), and list it in the privacy policy.
- Privacy policy: cover letters under "What we store" and "How the AI uses your data"; "Download my data" includes them.

## Testing
- **Unit:** greeting verification (AT-4.8); company/title masking and wrong-company flagging (AT-4.6); boilerplate rules (AT-4.3); all Phase 2 checker tests re-run on `para:` lines (AT-4.1); prompt/output shape; limits, kill switch, ownership, deletion, data export (AT-4.7); export refuses flagged/stale and links the tracker (API level).
- **E2E (fake AI):** resume page → write letter → flagged line blocks download and copy → fix it → download PDF and Word, copy → tracker card shows the cover letter (AT-4.5); tracker card entry point; 360 px.
- **Eval [E] (real AI, admin "Cover letter check" button like the tailoring check):** 10 fact bank × job pairs × tones: 0 valid claim lines with unsupported content; company and title exact (AT-4.2); word counts within ±20% (AT-4.4). Owner spot-checks 5 samples for tone.

## Out of scope
Stand-alone cover letter screen (D1), multiple letters per tracker card shown at once (the latest exported one is linked), cover letter templates beyond the one letter layout.
