# Requirements: Phase 3 — Job tracker and outcome capture

**Goal:** give users a reason to come back while they job hunt, and learn which applications lead to interviews (data no competitor in this niche has).

**Status:** approved by the owner 2026-11-29 (decisions at the end of `design.md`).

## What exists today (and what changes)

| Today | Phase 3 |
|---|---|
| Saved tailored resumes listed on the Tailor page | A **Tracker** page: a board with Saved → Applied → Interviewing → Offer / Rejected / Withdrawn |
| Downloading a resume only logs an event | Downloading creates (or updates) an **application** for that job, status Saved |
| No way to record what happened | Move a card to Applied; 14 days later the app asks "Did you hear back from {company}?" by email and in the app |
| No email preferences | Account page setting + one-click unsubscribe link in every reminder email |
| No personal stats | Applications this month, response rate, interview rate, match score of applications that got interviews vs ones that didn't |

## R1. Applications
1. An application belongs to one user and has: job title, company, status (`saved` · `applied` · `interviewing` · `offer` · `rejected` · `withdrawn`), `applied_at` (set the first time it becomes applied, never changed after), `status_updated_at`, notes (optional, ≤ 2,000 characters), `outcome` (null · `interview` · `no_response` · `rejected`), `outcome_prompt_sent_at`, and links to its job posting, the tailored resume used, and (Phase 4) a cover letter.
2. **One application per job posting.** Downloading a resume for a posting creates the application (status `saved`) if none exists; downloading again for the same posting updates `resume_id` only (AT-3.1).
3. Users can also **add an application by hand** (job title + company, optional link, notes and pasted job ad) for jobs they applied to without tailoring (owner decision D1, option C). With a job ad, the card offers **"Tailor a resume for this job"**; the resume made from it is linked to the same card, never a second one.
   - **AT-3.10 [U]** A hand-added job with a job ad, tailored from its card, then downloaded → still one application, now with `resume_id` set.
4. Users can edit title, company, notes and status, and delete an application. Deleting a job posting keeps its application but unlinks it (the history stays).
5. Every status change logs `status_changed` (from → to), counts only (AT-3.2).

## R2. The board
1. Columns: Saved, Applied, Interviewing, Offer, Rejected, Withdrawn (the last three can be collapsed into a "Closed" group on phones).
2. **Desktop:** drag a card between columns. **Everywhere** (phone, keyboard): each card has a status menu, so nothing depends on dragging.
3. Each card shows job title, company, date applied (or saved), match score of the linked resume, and links to the resume and the job posting.
4. Works at 375 px with no sideways scrolling (AT-X.4) and with the keyboard only (AT-X.5).

## R3. Outcome prompt
1. **14 days after `applied_at`**, if the status is still `applied` and no prompt was sent, the daily job sends **one** email: "Did you hear back from {company}?" with three answers: Interview · No response yet · Rejected (AT-3.3). It sets `outcome_prompt_sent_at`.
2. If the status changed before day 14 (e.g. to interviewing on day 10), no email is sent (AT-3.4).
3. The same question shows **in the app** (Tracker page banner) from day 14 until answered or dismissed, whether or not emails are on.
4. **Answer links** are single-use, unguessable, stored only as a hash, and expire after 30 days. Answering sets `outcome` and the status (interview → `interviewing`, rejected → `rejected`, no response → stays `applied`) and logs `outcome_reported` with `days_since_applied` (AT-3.5). A used, expired, tampered or made-up link shows "This link has expired" and changes nothing (AT-3.5, AT-3.6).
5. Email scanners that open links automatically must not answer for the user (the answer is in the link's `#` part and is sent by the page, as with sign-in links).
6. At most 80 outcome emails per daily run (Resend free plan: 100/day); the rest go the next day.

## R4. Email preferences
1. Account page: "Email me about my applications" (on by default for new and existing users; owner decision D2 sets the wording of what's included).
2. Every reminder email has a one-click unsubscribe link (and the standard `List-Unsubscribe` header, which Gmail and Yahoo show as an "Unsubscribe" button). Unsubscribing never needs a sign-in (AT-3.7).
3. Unsubscribed users get no outcome or reminder emails; in-app prompts still show.

## R5. Personal stats
1. On the Tracker page: applications this month; **response rate** = applications with any response (interview, offer or rejected, by status or outcome) ÷ applications that reached `applied`; **interview rate** = applications that reached interviewing or offer ÷ applied; average match score of applications that got an interview vs those that didn't (only when each group has ≥ 3, otherwise "not enough data yet").
- **AT-3.8 [U]** 10 applied, 4 with any response, 2 interviews → response rate 40%, interview rate 20%.

## R6. Follow-up reminder (owner decision D3)
Recommended: in-app only. 7 days after applying, the card shows "Consider a follow-up" with a dismiss button. No extra email.

## R7. Data for learning what works
1. **AT-3.9 [U]** Every application with an outcome can be joined to its resume's `match_score`, `sourced_pct` and the job's seniority (admin data query returns no nulls for applications created through tailoring; hand-added ones are counted separately).
2. Admin page: counts only (applications, outcomes, interview rate by match-score band). Never individual users' jobs or companies.
3. Privacy policy updated (owner decision D4).

## Cross-cutting
- **AT-X.1 [U]** Another user's applications and answer links → 404 / expired, no data.
- **AT-X.2** "Download my data" includes applications. **AT-X.3** Account delete erases them and any outcome/unsubscribe tokens.
- **AT-X.4, X.5** Tracker usable at 375 px and by keyboard.
- No new public, indexable pages. The answer and unsubscribe pages are `noindex`.

## Acceptance tests (from the build plan, adapted)
- **AT-3.1 [E2E]** Download a resume for job X → one application, status `saved`. Download again → same application, `resume_id` updated, no duplicate.
- **AT-3.2 [E2E]** Moving a card Saved → Applied sets `applied_at` once and logs `status_changed` (saved → applied).
- **AT-3.3 [U]** `applied_at` 14 days ago, status `applied` → exactly one email, `outcome_prompt_sent_at` set; running the job again sends nothing.
- **AT-3.4 [U]** Status changed to interviewing on day 10 → no email on day 14.
- **AT-3.5 [E2E]** Clicking "Interview" in the email → outcome `interview`, status `interviewing`, `outcome_reported` logged with days_since_applied. Second click, or after 30 days → "This link has expired", nothing changes.
- **AT-3.6 [U]** Tampered or made-up link → rejected.
- **AT-3.7 [E2E]** Unsubscribed (link or setting) → no outcome or reminder emails.
- **AT-3.8 [U]** Stats as in R5.
- **AT-3.9 [U]** Outcome data joins to match score, sourced % and seniority with no nulls.
