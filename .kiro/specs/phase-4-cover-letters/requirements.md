# Requirements: Phase 4, cover letters from the Fact Bank

**Goal (build plan):** a cheap add-on that reuses the same provenance engine and gives people another reason to stay: a cover letter for a job, written only from their confirmed facts, with every line checked like a resume line.

**Status:** approved by the owner 2026-12-02: D1 resume page + tracker card; D2 separate allowance of 5 a day; D3 PDF, Word and copy; D4 greeting uses a contact name from the job ad when there is one (checked against the ad).

## What exists to reuse
- Job postings (pasted or read from a link), already parsed into title, company and requirements, per tailored resume.
- The line checker (Phase 2): source, mixed context, numbers, dates, terms, injection checks; statuses valid / flagged / user_override / stale; stale detection when a fact changes; "use anyway" overrides.
- The resume page's line tools: see the facts behind a line, edit, link a fact, remove, keep anyway.
- PDF and Word export in the browser; the job tracker (applications already have an empty `cover_letter_id` slot).
- AI provider set-up: Claude within the monthly budget, free Cloudflare AI as backup; daily limits and the kill switch.

## R1. Creating a cover letter
1. **Where (D1):** a "Write a cover letter" button on a tailored resume's page and on a tracker card that has a job ad. It uses that job's posting; nothing new to paste.
2. **Options:** tone **concise / warm / formal**; length **short (about 150 words) / standard (about 250 words)**. Defaults: concise, standard.
3. The AI writes 3 to 4 paragraphs using only the user's confirmed facts plus the job's **company name and role title**. Opening and closing sentences ("I'm applying for…", "I'd welcome the chance to talk…") are allowed as general wording.
4. The letter's **header is built by the app, not the AI:** name and contact line from the profile, today's date, and a sign-off with the user's name.
5. **Greeting (D4):** if the job ad names a contact person, the AI may return that name; the app uses "Dear <name>," only if that exact name appears word for word in the job ad (and isn't the company name). Otherwise "Dear Hiring Manager,". The greeting is editable on the page.
6. Contact details are hidden from the AI, exactly as for resumes.
7. A daily limit per user applies (D2); the kill switch and monthly budget cover cover letters too.

## R2. Checking every line (same engine as resumes)
1. Each paragraph is split into lines (sentences), each with a kind: **claim** (needs facts) or **boilerplate** (general wording).
2. Claim lines go through the **same checker as resumes**: numbers, dates, employers, job titles, tools and skills must be in the facts the line cites; one line can't mix two jobs' achievements.
3. **Boilerplate may not carry a claim.** A "general" line containing a number, tool, skill, employer or job title is checked as a claim; without a supporting fact it's flagged. Example from the plan: "I am excited to apply for this role" is fine; "I have 5 years of SEO experience" without a supporting fact is flagged.
4. The job's **company name and role title** may appear in any line without a fact, but only exactly as in the job posting.
5. Honest limit (stated in the app's help text): the checker catches checkable claims (numbers, names, tools, skills, dates). A vague line such as "I'm a strong communicator" isn't a checkable fact; the user is reminded to read every line.

## R3. The cover letter page
1. Shows the letter as it will look, with each line marked like resume lines (✓ backed / flagged with the reason).
2. The same line tools as resumes: see the facts behind it, edit (re-checked), link a fact, use the original wording, remove, keep anyway.
3. **Stale detection:** if a fact a line cites changes, the line is marked stale until re-checked.
4. "Regenerate" with the same or different tone / length (uses the daily allowance).
5. Delete a cover letter.

## R4. Export and the tracker
1. **Download PDF and Word, and Copy text** (D3). All three are blocked while any line is flagged or stale.
2. A successful export or copy links the cover letter to the job's tracker card (creating the card if needed, as resume downloads do); the card shows "Cover letter" with a link.
3. Exported files use the same fonts and Singapore conventions as the resume (no photo, NRIC or date of birth).

## R5. Data, privacy, analytics
1. Cover letters are stored per user like resumes, included in "Download my data", deleted with the account, and never visible to anyone else.
2. Activity log and GA4: event names and counts only (`cover_letter_created`, `cover_letter_exported`), never text.
3. Privacy policy: add cover letters to "What we store" and "How the AI uses your data".

## Owner decisions
- **D1. Entry points:** from a tailored resume's page and from a tracker card with a job ad (recommended). Alternative: also a stand-alone "Write a cover letter" screen where you paste a new job ad.
- **D2. Daily limit:** a separate allowance of **5 cover letters a day** (recommended; a letter costs less AI than a tailored resume, and stays inside the US$5 monthly Claude budget, with the free backup after that). Alternative: share the existing tailoring allowance.
- **D3. Export:** PDF, Word and copy text (recommended; Word is easy because resumes already export to Word). The plan asked for PDF and copy.
- **D4. Greeting:** always "Dear Hiring Manager," (recommended, editable on the page). Alternative: let the AI use a contact name if the job ad gives one; it would need checking against the ad.

## Acceptance tests (from the build plan, plus the decisions)
- **AT-4.1 [U]** Cover letter lines run through the Phase 2 checker; the Phase 2 checker tests (AT-2.1 to 2.12) also pass on cover letter lines.
- **AT-4.2 [E]** Across 10 made-up fact bank × job pairs with the real AI: 0 `valid` claim lines contain unsupported content; company name and role title match the job posting exactly.
- **AT-4.3 [U]** "I am excited to apply for this role" is allowed as boilerplate with no facts; "I have 5 years of SEO experience" without a supporting fact is flagged, whatever kind the AI gave it.
- **AT-4.4 [E]** Short ≈ 150 words (±20%), standard ≈ 250 words (±20%); concise, warm and formal differ in tone in a [Manual] spot-check of 5 samples.
- **AT-4.5 [E2E]** Download and copy are blocked while any line is flagged or stale; a successful export links the cover letter to the tracker card.
- **AT-4.6 [U]** Company and role title from the posting are allowed without facts; a different company name is flagged.
- **AT-4.8 [U]** Greeting: a name found word for word in the job ad is used; a name not in the ad, the company name, or anything with numbers, links or more than 6 words falls back to "Dear Hiring Manager,".
- **AT-4.7 [U]** Daily limit, kill switch and budget apply; another user's cover letter returns 404; account deletion removes cover letters; they appear in "Download my data".
