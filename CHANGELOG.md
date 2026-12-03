# Changelog

## 2026-12-03 — Clearer measurement, blog trust signals, structured data

- **GA4 events:** `import_completed` is now `resume_started` (sent once per person: first import or first fact added by hand), `resume_created` is now `tailor_completed` (with how long it took and a match-score range), `ats_check_run` is now `ats_check_completed`. New: `jd_added`, `login`, app screen views, `cta_click` on the website, and the download format. Only fixed values and ranges are sent; nothing is sent without consent. Privacy policy updated (last updated 3 December 2026). Staff can check events in GA4 DebugView with `?bbf_debug=on`.
- **ATS template page:** /ats-resume-template is now the full guide to the template (what's in it, what makes it ATS-friendly, do and don't, filling it in for Singapore jobs, questions); the blog guide links to it.
- **Blog:** each post shows "By the Backed by Facts team", when it was first published and last updated, a "How we checked this" note on posts that cite official sources, and its own call to action after the first section.
- **Structured data:** Organization on every page; posts marked up as Article with breadcrumbs; FAQ markup on /faq, /ats-resume-template and /ats-resume-checker, using the questions as written on the page.
- **Home page title:** "Free AI Resume Builder for Singapore Jobs | Backed by Facts".

## 2026-12-02 — Better product measurement in GA4

- New app event: *started tailoring a resume* (`tailor_started`), so GA4 can show tailor started → completed → downloaded.
- App events now carry Google's session number, so they count as part of the visit (and its source, such as a Google search) in GA4 reports.
- Staff devices are marked (`bbf_internal` cookie, set by the admin page or the staff link) and sent as internal traffic, for GA4's internal-traffic filter. Privacy policy updated.

## 2026-12-02 — Phase 4: cover letters

- **Write a cover letter** from a tailored resume's page or a tracker card: choose a tone (concise, warm, formal) and a length (about 150 or 250 words).
- Written only from your confirmed facts plus the job's company and title. Every sentence is checked like a resume line; a general sentence that slips in a claim ("I have 5 years of SEO experience") is flagged, and so is any other company's name.
- The greeting uses a contact name only if it appears word for word in the job ad; otherwise "Dear Hiring Manager,". You can edit it.
- Same tools as resume lines: see the facts behind a sentence, edit, link a fact, use your wording, remove, keep anyway. Regenerate with another tone or length.
- Download PDF or Word, or copy the text; all blocked until every flagged sentence is handled. Downloading links the letter to the job's tracker card.
- 5 cover letters a day, separate from tailoring. Included in "Download my data" and deleted with your account. Privacy policy updated.
- Admin: a "Cover letter check" with real AI and made-up people, and cover letters in the Users card.

## 2026-12-01 — Google Analytics loads after the page

- Google's analytics script now loads once the page has finished loading, so it doesn't slow the page's text and pictures. Consent settings and events are kept until it arrives. Visitors who leave within about a second may not be counted.

## 2026-12-01 — Phone-sized images

- Every page image now comes in 480 px and 960 px versions as well as full size, and each browser picks the one that fits its screen (the home screenshot on a phone: 93 KB → about 18–53 KB).
- The ATS checker reserves its space while loading, so the page no longer jumps.

## 2026-11-30 — Faster pages (PageSpeed)

- Images now load as WebP (about 90% smaller for blog covers, 40% for screenshots), with small thumbnails on the blog list; PNGs kept for link previews.
- The first blog picture loads straight away; the site script no longer delays the first paint; browsers keep images for a day.
- Cloudflare Web Analytics (cookie-free visitor counts) allowed on website pages, not the app; privacy policy updated.
- Home comparison table has a heading for screen readers.

## 2026-11-30 — Free ATS resume checker

- New page /ats-resume-checker: upload or paste a resume (and optionally a job ad) to see whether software can read it: text, contact details, headings, dates, layout, length, and NRIC / date of birth. Shows which of the job's tools and skills the resume includes.
- Runs entirely in your browser: the resume isn't uploaded, saved or sent to any AI. No score, just what was checked and how to fix it.
- Linked from the footer, home page, templates and the ATS guide.

## 2026-11-29 — Admin: user metrics

- New **Users** card on the admin page: sign-ups and active users (today, 7 and 30 days), a funnel from sign-up to download and tracker, how many people came back within a week of signing up, and feature use. Totals only: no names or emails, and admin accounts aren't counted.
- Privacy policy now describes the activity log the app keeps (what was done and when, never the content; about 13 months; unlinked from you if you delete your account).

## 2026-11-29 — Content Wave 4: hobbies and skills posts

- New post: hobbies and interests on a resume (when to include them, which help, what to leave out, vague vs specific examples). Linked from the fresh graduate guide.
- New post: skills to put on a resume (hard vs soft skills, examples by field, showing soft skills, formatting, what to leave out), based on the owner's Keyword Planner data.
- Role pages from the Wave 4 backlog skipped (owner decision).

## 2026-11-29 — Tidier footer, sticky sign-up button, latest posts on the home page

- New footer: links grouped under Product, Resources and Company, with a short description and a Get started button.
- A "Get started free" button stays in the corner once you scroll past the top of the page (hidden over the footer and while the cookie banner is open).
- The home page shows the 3 newest blog posts, updated automatically whenever a post is added.

## 2026-11-29 — Blog topics and more pictures

- Blog posts have topic tags (Resume writing, Resume format, Job applications, Career change, ATS, Fresh graduates), shown on each post and on the blog page, with a page per topic. Topic pages are for browsing only and kept out of Google (noindex, not in the sitemap).
- Every blog post has its own cover image (title only; the colour follows its main topic), also used as its picture when the link is shared.
- The template pages show a picture of each template, made from the actual download.
- Each resume example page shows a template that suits it.
- How it works has a real app screenshot for each step (made-up person and job).

## 2026-11-29 — Phase 3: job tracker (live)

- New **Tracker** tab: Saved → Applied → Interviewing → Offer / Rejected / Withdrawn. Drag cards on a computer, or use each card's status menu.
- Downloading a resume puts the job on your tracker automatically (one card per job).
- Add any job by hand, optionally with its job ad; then "Tailor a resume for this job" in one tap.
- 14 days after you apply: one email (and a note in the app) asking "Did you hear back?". One tap to answer. Turn emails off on the Account page or with the unsubscribe link.
- A week after applying: a gentle "consider a follow-up" note in the app.
- Your stats: jobs added this month, response rate, interview rate.
- **Fix:** email sign-in links opened in a new browser tab now sign you in (they used to land on the sign-in screen).
- "Import" moved from the bottom tab bar to a button on My facts.
- Privacy policy: job tracker data, reminder emails, and anonymous totals.
- Website analytics: on unless you decline (in the EU, UK and Switzerland, only if you accept). Cookie banner and privacy policy updated.

## 2026-11-29 — Blog, resume examples and free ATS template (live)

- Blog with 5 guides: Singapore resume format, fresh graduate resume, tailoring your resume honestly, ATS-friendly resumes, cover letters.
- Resume examples for six common Singapore roles.
- Free ATS-friendly resume template to download (Word and PDF), no sign-up.
- Home page: now "The free AI resume builder that never makes things up", with a product screenshot.

## 2026-11-29 — Public website (live)

- New public pages: home, How it works, FAQ, Guides (once the first guide is published), privacy policy.
- The app moves to backedbyfacts.com/app. Old links, including email sign-in links, still work.
- Search engines: sitemap, page titles and descriptions, link previews for WhatsApp/LinkedIn, structured data for FAQ and articles.
- Google Analytics on the website, with a cookie banner (Accept / Decline). The app loads no Google code; with your consent it records only "signed up", "signed in", "imported", "made a resume" and "downloaded".
- Privacy policy: new "Website analytics" section.
- One address: http and www always go to https://backedbyfacts.com.

## 2026-11-29 — Phase 2: tailoring you can trust (live)

- New resume page: tap any line to see the facts behind it ("Backed by"), edit it, link a fact, use your original wording, move it, remove it, or report it.
- Lines the checker can't back are highlighted with the reason in plain words; you fix them or tap "Keep it anyway". Downloads wait until every flagged line is handled.
- "100% sourced" badge when every line is backed by your facts.
- Match score (must-have skills 50%, duties 30%, nice-to-haves 20%) and a gap finder: "Do you have real experience with X?" Yes adds a fact; No marks it as a gap that is never added.
- Add a line from a fact the AI left out; reorder bullets; remove or reorder skills.
- Your tailored resumes are saved and listed on the Tailor page; facts you change mark affected lines for a re-check.
- Download PDF or Word, in Classic or Compact layout.

- New line checker: every resume line must be backed by the facts it cites: numbers ("twenty" = 20, "1k" = 1,000, "about 20 per cent" = "~20%"), employers, job titles, tools and skills ("JS" = "JavaScript"), years within the job's dates, and one employer per line.
- Read a job from a link: MyCareersFuture, Greenhouse, Lever and plain career pages. LinkedIn and JobStreet aren't read (paste the text instead).
- Admin: "Run tailoring check" tests the real AI on 110 made-up resume/job pairs.
- Privacy policy: job descriptions and tailored resumes are stored until you delete them; how job links are fetched.

## 2026-11-28 — Phase 1: Fact Bank import and quality (live)

- Imports **add** facts to your bank as "needs review" instead of replacing it; duplicates are skipped. Works for PDF, Word, pasted text, LinkedIn "Save to PDF" exports and the CSV template.
- Lines where the AI wrote a number or company that isn't in your file are **left out** and listed, never saved.
- New **Review** page: facts grouped by job; confirm, edit, merge, split or delete each one, or "Confirm all" per job. A badge on "My facts" shows how many are waiting.
- Only confirmed facts are used for tailoring.
- Facts now have a type, numbers, skills and an optional organisation; jobs have a separate title and company.
- "Add a number?" prompt on vague facts ("Improved website traffic"); the number you type is saved and counts as evidence.
- Fact bank strength meter ("24 facts · 42% quantified · Add 6 more to reach Strong").
- Edits are versioned; deleted facts are hidden at once and erased after 90 days.
- Number checks understand "2 million", "5k" and "$3M" (closes a gap where an invented "$2 million" could pass).
- Admin: "Run import check" tests the real AI import on 4 fictional resumes.

## 2026-11-28 — Phase 0: Foundations and guardrails (live)

- Claude Haiku 5.5 first, with a US$5/month budget and automatic fallback to the free Cloudflare AI.
- Verified-email gate, kill switch, per-user and per-IP rate limits, daily AI allowance guard, usage and cost logging, alert emails, admin page.
- Resume header fields, Feedback button, upload safety checks, browser tests.
