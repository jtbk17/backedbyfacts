# Requirements: Phase 1 — Fact Bank import and quality

**Goal:** a new user goes from sign-up to a populated, reviewed Fact Bank in under 2 minutes.

**Status:** draft for owner review (2026-11-28). Nothing is built yet.

Split into two shippable parts (plan §8.5):

- **1a — Import you can trust:** structured facts, versioning and soft delete, import that *adds* facts as "needs review", the import validator, LinkedIn PDFs, and "only confirmed facts are used for tailoring".
- **1b — Review and quality:** the review screen (confirm, edit, merge, split, delete, "Confirm all" per group), the full manual add form, "Add a number" nudges, and the strength meter.

## What exists today (and what changes)

| Today | Phase 1 |
|---|---|
| Upload PDF/DOCX/text → AI extracts → review in the browser → **Save replaces the whole bank** | Import **adds** facts to the bank as `needs_review`, saved on the server straight away (nothing is lost if the tab closes). Re-importing (e.g. LinkedIn after a resume) adds to what's there and skips duplicates. |
| A fact is `kind` (role id / P / C / G) + text | Plus: `type`, `metrics[]`, `skills[]`, `source`, `confidence`, `version`, `deleted_at`, timestamps, optional `evidence_url` and (for non-role facts) `context_org`. |
| A role is one "Title, Company" string + free-text dates | Role gets separate `org` and `title`, plus `start_date`/`end_date` parsed from the dates text. The free text stays for display. |
| Numbers not in the resume are **flagged** in review | Facts with a number or organisation that isn't in the file are **not saved**; they're listed as "left out" so the user can add them by hand. |
| Edits overwrite, delete is permanent | Edits bump `version`; delete is a soft delete (hidden, kept 90 days, then erased). |
| "No numbers" nudge on any number-less fact | Nudge only for vague facts (see 1b.3); the answer is stored as a structured metric. |

## 1a — Import you can trust

### R1. Structured facts
1. Each fact SHALL store: `type` (achievement · responsibility · education · certification · award · project · volunteer · other), `text`, `metrics[]` (`{value, unit, label}`), `skills[]`, `source` (manual · resume_import · linkedin_import · gap_prompt · interview), `confidence` (confirmed · needs_review), `version`, `deleted_at`, `created_at`, `updated_at`, optional `evidence_url`.
2. A fact under a role SHALL get its org, role title and dates **from that role** (one source of truth, no copies that can drift). A fact not under a role MAY have its own `context_org`.
3. Existing facts SHALL migrate as `confidence = confirmed`, `source = manual`, `version = 1`, and a `type` derived from their kind (role → achievement, P → project, C → certification, G → other). Existing roles SHALL be split into `org` + `title` where the text has the "Title, Company" form; otherwise `title` keeps the whole text.

### R2. Versioning and soft delete — AT-1.10
1. WHEN a fact's text, metrics, skills, type, role or evidence changes THEN `version` SHALL increase by 1 and `updated_at` SHALL be set. Confirming a fact SHALL NOT change its version.
2. WHEN a fact is deleted THEN `deleted_at` SHALL be set and the fact SHALL disappear from the Fact Bank, the review screen and tailoring. Its id SHALL never be reused.
3. Soft-deleted facts SHALL be erased permanently 90 days after deletion (daily cleanup), and immediately on account deletion. They SHALL be included in "Export my data" (marked deleted) while they exist.
- **AT-1.10 [U]** Given a fact at version 1, when it is edited, then the version becomes 2. When it is deleted, `deleted_at` is set and it disappears from the Fact Bank list.

### R3. Import adds facts for review — AT-1.1
1. Import (PDF/DOCX/text, read in the browser as today) SHALL send the text to the AI, validate the result (R4) and **save** the surviving roles, education, facts and skills, every fact with `confidence = needs_review` and `source = resume_import` (or `linkedin_import`, R5).
2. Roles SHALL be matched to existing roles by org + title (ignoring case and spacing); unmatched roles are created. Facts whose text already exists in the bank (same normalised text) SHALL be skipped.
3. The profile header SHALL be filled only where the user's field is empty. Email, phone and links found in the file SHALL go to the matching header fields (we already know which is which from the privacy redaction).
4. Skills SHALL be added to the user's skills list (no duplicates).
5. The response SHALL report counts: facts added, duplicates skipped, facts left out (with their text and the reason).
6. The import SHALL finish in under 30 s for a 2-page resume (p90), with a progress state shown.
- **AT-1.1 [E] [E2E]** Given fixture `sg_fresh_grad.pdf` (2 pages), when imported, then ≥ 10 facts are created within 30 seconds, all with `confidence = needs_review`, `source = resume_import`, and correct org/role for ≥ 90% of facts (compared with a hand-labelled answer key).

### R4. Import validator — AT-1.2, AT-1.3
Pure function, no I/O, runs on every AI extraction before anything is saved.
1. Every number in a fact's text SHALL appear in the source text (same digit matching as the tailoring validator: "20%" = "20 per cent", "1,000" = "1000"; number words and "1k" come with Phase 2 number normalisation, so until then a reworded number is left out). Otherwise the fact SHALL be left out with reason `number_not_in_source`.
2. Every role's org SHALL appear in the source text (case- and space-insensitive). Otherwise the org SHALL be cleared and the role marked "check the company name". A fact's own `context_org` not in the source SHALL leave the fact out (`org_not_in_source`).
3. A metric SHALL be kept only if its value appears in the fact's text. A skill tag SHALL be kept only if it appears in the fact's text or in the source's skills.
4. Role dates and education SHALL be kept only if every number in them is in the source.
5. A fact left out SHALL never be saved, confirmed or sent to tailoring.
- **AT-1.2 [E]** Given any fixture resume, when imported, then **0** facts contain a number or org that doesn't appear in the source document text.
- **AT-1.3 [U]** Given the import validator and a hand-written AI output that adds "increased sales by 40%" not in the source, then that fact is left out — never saved, never confirmed.

### R5. LinkedIn PDF import — AT-1.4
1. A LinkedIn "Save to PDF" export SHALL be detected from its text (e.g. `linkedin.com/in/`, "Page 1 of", an "Experience" section) and imported through the same pipeline with `source = linkedin_import`.
2. The prompt SHALL tell the AI about LinkedIn's layout (sidebar with Contact/Top Skills, "Company / Title / Month Year - Month Year (n years)" blocks, page footers to ignore).
3. Every listed position SHALL become a role with org, title and dates.
- **AT-1.4 [E]** Given fixture `linkedin_export.pdf`, when imported, then the facts include each listed position with org, title and dates.

### R6. Only confirmed facts are used — AT-1.6
1. Tailoring and the tailoring validator SHALL use only facts with `confidence = confirmed` and no `deleted_at`.
2. The Tailor page SHALL say when facts are waiting for review ("6 facts still need review — they won't be used until you confirm them").
- **AT-1.6 [U]** Given facts with `needs_review`, when generation runs, then those facts are never sent to the generator or accepted by the validator.

## 1b — Review and quality

### R7. Review screen — AT-1.5
1. The review screen SHALL list `needs_review` facts grouped by role (org + title), then projects, certifications and other.
2. Each fact SHALL offer **Confirm**, **Edit**, **Merge** (with another fact in the same group, producing one fact the user writes), **Split** (into two or more facts the user writes) and **Delete**.
3. Each group SHALL have **Confirm all**, which confirms only that group's facts.
4. Merge and split SHALL soft-delete the originals and create the new facts as `confirmed`, `source` copied from the originals.
5. The screen SHALL work at 375px width and with the keyboard only.
- **AT-1.5 [E2E]** Given 12 imported facts under review, when the user opens the review screen, then facts are grouped by org/role, and each can be confirmed, edited, merged, split and deleted. "Confirm all" on a group confirms only that group.

### R8. Manual add fact
1. A quick form: text (required), where (a role, or project/certification/other), type, and optional org (non-role facts), metrics and skills. Dates come from the chosen role.
2. Manually added facts SHALL be `confirmed` and `source = manual`.

### R9. "Add a number" nudges — AT-1.7, AT-1.8
1. A fact is **vague** when it has no number in its text, no metrics, and contains a vague verb (improved, increased, reduced, decreased, grew, boosted, enhanced, optimised/optimized, streamlined, helped, supported, managed, cut, saved, sped up, lowered, raised, expanded).
2. Vague facts SHALL show an inline prompt: "By how much? Roughly how many? Over what period?" with value, unit and label fields.
3. The answer SHALL be saved to `metrics[]` exactly as typed (never generated) and logged as `metric_added_via_nudge`. Dismissing SHALL add nothing and log `nudge_dismissed`; a dismissed nudge stays hidden for that fact.
4. A metric counts as evidence for that fact: tailoring may use its value as if it were in the fact's text.
- **AT-1.7 [U]** Given the fact "Improved website traffic", then the nudge appears. Given "Improved website traffic by 35% in 6 months", it does not.
- **AT-1.8 [E2E]** Given a nudge, when the user enters "35" and "%" then saves, then `metrics[]` contains {35, "%"} and a `metric_added_via_nudge` event is logged. If the user dismisses the nudge, no metric is added.

### R10. Strength meter — AT-1.9
1. Shown on the Fact Bank page: confirmed facts count, % quantified (facts with a number in the text or ≥ 1 metric, rounded), coverage by type, and the next level.
2. Levels: **Getting started** (< 10 facts), **Good** (10–29), **Strong** (30+).
3. Facts waiting for review SHALL be shown separately ("+6 waiting for review") and not counted.
- **AT-1.9 [U]** Given 24 facts of which 10 have metrics, then the meter shows "24 facts · 42% quantified" and "Add 6 more to reach Strong (30+)".

### R11. Activation — AT-1.11
- **AT-1.11 [E2E]** Given a new user with a fixture resume, when they sign in, import and confirm all, then the elapsed time is < 2 minutes (fake AI, timed from page events).

## Cross-cutting (apply to this phase)
- **AT-X.1 [U]** Every new fact endpoint (confirm, merge, split, metrics, review list) returns 404 for another user's fact ids and changes nothing.
- **AT-X.2 / X.3** Export includes the new fact fields and soft-deleted facts; account deletion erases them.
- **AT-X.4 [E2E]** The review screen works at 375px with no horizontal scrolling.
- Events (allow-listed, counts only, never text): `import_started`, `import_completed` {facts, skipped, dropped, source, duration_ms}, `fact_confirmed` {count}, `fact_merged`, `fact_split`, `fact_added` {source}, `metric_added_via_nudge`, `nudge_dismissed`.

## Not in Phase 1
Skill aliases (Phase 2), stale resume lines (Phase 2), cross-context merge rule in tailoring (Phase 2), gap prompts (Phase 2), job tracker (Phase 3).
