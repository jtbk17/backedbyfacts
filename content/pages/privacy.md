---
title: Privacy Policy | Backed by Facts
description: What Backed by Facts stores, why, who helps us process it, how website analytics work, and how you can see or delete your data.
h1: Privacy policy
lead: "Last updated: 12 December 2026"
path: /privacy
---

<!-- DRAFT: have it checked against the privacy law where you and your users are. -->

Backed by Facts (backedbyfacts.com) is run by BackedByFacts ("we"). This page explains what we store, why, who helps us process it, and how you can see or delete it. Questions: hello@backedbyfacts.com.

There are two parts to the site, and they're treated differently:

- The app (backedbyfacts.com/app), where you sign in and keep your facts and resumes. Nothing you put in the app is ever shared with analytics or advertising services.
- The website (the home page, how it works, FAQ, guides and this page). We use Google Analytics here to see which pages help people. It's on unless you decline; in the EU, UK and Switzerland it's off unless you accept. See [Website analytics](#website-analytics).

## What we store in the app

- Your account: your email address, when you joined, and when you were last active. Whether you sign in with Google or an email link, the same email address leads to the same account.
- Email sign-in links: if you ask for one, we keep a scrambled (hashed) copy of the link, your email address, and a scrambled version of your IP address (used only to stop abuse). Deleted within two days.
- Your fact bank: the resume header (name and contact details), jobs, education, facts and skills you save or import, including each fact's numbers, skills, whether you've reviewed it, and how many times it was edited.
- Jobs and tailored resumes: each job description you paste (or the text we read from a job link you give us), what it asks for, and the tailored resumes you make for it, line by line, with the facts each line is based on and whether it passed our checks. Kept so you can come back to them, see when a fact you changed affects a resume, and download them.
- Cover letters: the cover letters you make for a job, line by line, with the facts each line is based on, whether it passed our checks, the tone and length you chose, and the greeting. Kept so you can come back to them and download them.
- Your job tracker: the jobs on your tracker (job title, company, link, status, the dates you saved and applied, your notes, and whether you heard back), linked to the job description and tailored resume you used, if any.
- Email settings: whether you want reminder emails, and single-use links for answering them (stored only in scrambled, hashed form).
- Usage counts: how many AI requests you made each day, so we can apply daily limits. Kept for 30 days.
- AI request records: for each AI request, your account ID and a scrambled version of your IP address, to stop abuse. Deleted after about a day.
- Feedback: the message you send us, the page you were on, your browser type and a scrambled version of your IP address. If you report a resume line, we also keep a copy of that line and which facts it was based on, and we read it to fix the problem.
- Login sessions: a scrambled (hashed) version of your login token, valid for 7 days.
- Activity log: a record of what you did in the app and when, such as *imported a resume*, *tailored a resume* or *downloaded a resume*, with counts (for example how many facts were imported) but never the content itself. We use it to fix problems, keep AI costs under control, and look at anonymous totals, such as how many people who tailor a resume go on to download it. Kept for about 13 months. If you delete your account, your entries are unlinked from you straight away, so they can no longer be connected to you.

## What we never store

- Your resume file. PDF and Word files are read inside your browser; the file itself is never sent to us, only its text. That text is processed once for import and discarded.
- Passwords. We don't use them. You sign in with Google or a one-time email link.
- Your Google password, profile photo, or contacts. We only ask Google for your email address.

## How the AI uses your data

- AI runs on Claude by Anthropic. If Claude is unavailable or our monthly AI budget is used up, Cloudflare Workers AI is used instead.
- Neither provider uses this data to train AI models. Anthropic deletes what it receives within 30 days, except where it must keep data longer by law or to look into misuse of its service. Cloudflare doesn't keep it.
- Import: before your resume is sent to the AI, we replace email addresses, phone numbers and web links with placeholders, and put them back afterwards on our server. This covers Singapore numbers with or without +65, and links that start with http or www or go to sites such as LinkedIn and GitHub. It's done by pattern matching, so a contact detail written in an unusual way, such as a short web address like jane.dev, may still be sent.
- Tailoring: the AI receives the job description, then your roles, the confirmed facts that best fit the job, and your skills. It does *not* receive your name or contact line. These are added from your saved profile afterwards. Every line it writes is then checked by our own code against your facts.
- Cover letters: the AI receives the job description, the job's title and company, your roles, your skills, and the confirmed facts that best fit the job, plus the tone and length you chose. It does *not* receive your name or contact line; the letter's header, date and sign-off are added from your saved profile. If the job ad names a person to write to, the AI may suggest that name, and we only use it if it appears word for word in the ad. Every line is then checked by our own code against your facts.
- Job links: if you give us a link instead of pasting the text, our server fetches that one page from the job site. The site sees a request from our server, not from you, and we send it nothing about you. We never fetch LinkedIn or JobStreet pages.
- Mini interview: the AI receives your note and answers.

## Website analytics

On the website pages (not the app), we use Google Analytics 4 to understand how many people visit, which pages and searches bring them, and whether they go on to sign up.

- On unless you decline. When you first visit, a banner tells you about analytics, with a **Decline** button. Analytics cookies are used unless you decline.
- In Europe, off unless you accept. If you visit from the European Economic Area, the UK or Switzerland, no analytics cookies are set unless you click **Accept**. Google works out the region from your connection.
- If you decline (or, in Europe, until you accept), no analytics cookies are stored, and Google receives only limited, cookie-free signals (for example that a page was viewed, your browser type and the page you came from) that it uses to estimate visitor numbers. You can change your choice at any time with **Cookie settings** at the bottom of every website page.
- You can also block analytics with your browser's settings or an ad blocker; the site works the same.
- What Google Analytics receives when analytics cookies are on: the pages you view, how you arrived (for example a search engine or a link), your approximate location (country or city), device and browser type, and a random ID stored in a cookie (`_ga`) so repeat visits can be counted. On the website it can also receive which buttons, links and downloads you click and how far you scroll. If you use the ATS checker, it receives whether you pasted or uploaded, whether you added a job ad, and a range for how many checks passed, never your resume or the job ad. We don't send your name, email or anything you type.
- In the app, no Google code runs. Instead, our server tells Google Analytics which app screens you open (by the screen's name only, such as "tailor" or "tracker") and when one of these things happens: signing up or in (and whether by email link or Google), starting a resume (upload, paste or from scratch), adding a job ad (pasted or from a link), starting and finishing a tailored resume (how long it took and a match-score range such as "40–69"), downloading a resume (PDF or Word), creating a cover letter. It sends these, the random `_ga` ID, Google's session number from its own `_ga_` cookie (so it counts as part of the same visit) and a fixed technical value Google needs to count the visit as active, and nothing else: no facts, resumes, job ads, names, email addresses or account IDs.
- This follows your choice on the website: analytics is on by default, with a **Decline** option, and off until you accept if you're in Europe, the UK or Switzerland. If you decline, our server sends nothing from then on. You can change your choice at any time with **Cookie settings** at the bottom of every website page.
- Google Signals and advertising features are turned off. Analytics data is kept for 14 months.
- Your choice is remembered in a cookie called `bbf_consent` for a year.
- Our own team's devices carry a cookie called `bbf_internal`, so our own visits can be left out of the statistics. Visitors never get it unless they use the staff link.

We also use Cloudflare Web Analytics on the website pages (not the app). It counts page views and measures how fast pages load. It uses no cookies and doesn't identify you: Cloudflare receives the page address, where you came from (for example a search engine), your browser and device type, and page-load timings. It runs whether or not you accept Google Analytics, because it doesn't store anything on your device. Your browser's settings or an ad blocker can block it; the site works the same.

## Job tracker reminders and what we learn from them

- Reminder emails: 14 days after you mark a job as applied, we email you once to ask whether you heard back. You can turn these off on your Account page or with the unsubscribe link in any reminder. Sign-in emails are always sent when you ask for one.
- What we learn: we look at anonymous totals across all users, for example how often applications with a higher match score led to an interview, to improve the product. We may publish such totals (for example "applications with a match score above 70 got interviews more often"). We never publish or share anyone's individual jobs, companies, resumes or answers, and the totals never include names or contact details.
- Your answers stay part of your account: you can change them on your tracker, they're in "Download my data", and deleting your account erases them.

## Who processes your data

- Cloudflare: hosting, database, backup AI, and cookie-free visitor counts on the website (Cloudflare Web Analytics).
- Anthropic: AI (Claude). It receives only what's described under "How the AI uses your data", and may process it outside Singapore.
- Google: sign-in, if you choose "Sign in with Google"; and Google Analytics on the website (see "Website analytics" above for when it's on).
- Resend: sends emails: sign-in links, if you choose "Email me a sign-in link", and job tracker reminders, if they're on. For sign-in it receives your email address and the link. For a reminder it receives your email address, the job title and company you're tracking, and the answer and unsubscribe links. Nothing else from your account.

We don't sell your data or show ads.

## Cookies

- App: one essential cookie to keep you signed in (7 days), and a short-lived one (10 minutes) during Google sign-in.
- Website: `bbf_consent` remembers your analytics choice (1 year). Unless you decline (in Europe: only if you accept), Google Analytics sets `_ga` cookies (up to 2 years) to count repeat visits.
- No advertising cookies.

## How long we keep it

- Your account and fact bank: until you delete them.
- Jobs, tailored resumes, cover letters and your job tracker: until you delete them (each one can be deleted on its own).
- Used or expired reminder answer links: removed within about 60 days.
- A fact you delete is hidden straight away and erased for good 90 days later. It stays in "Download my data" until then. Deleting your account erases it straight away.
- Accounts with no activity for 12 months are deleted automatically, with all their data.
- Usage counts: 30 days. Expired logins: removed daily. Sign-in links: removed within two days. AI request records: removed after about a day.
- Activity log: about 13 months.
- Feedback: until you delete your account, which also deletes any resume line you reported. Feedback sent while signed out isn't linked to an account, so it has no fixed end date; email us if you want it removed.
- Unsubscribe links: until you delete your account, so old emails still work.
- Website analytics: 14 months, in Google Analytics.

## Your choices and rights

On the [Account page](/app#/account) you can, at any time:

- Download my data: get your account details, facts, jobs, resumes, cover letters, tracker and feedback as a file. The activity log isn't included; email us if you want it.
- Delete my account: permanently erase your account, facts, jobs, resumes, cover letters, tracker and feedback from our live database straight away. Activity log entries are kept but unlinked from you. Database backups are overwritten within 30 days.
- Sign out everywhere: end your login on every device.

You can edit or delete any item in your fact bank whenever you like. To change your analytics choice, use **Cookie settings** at the bottom of any website page. For anything else, email hello@backedbyfacts.com.

## Security

Each person's data is kept separate, and every request is checked against your login. Connections are encrypted (HTTPS), and Cloudflare encrypts stored data. No system is perfectly secure, so please don't put information in your facts that you wouldn't put on a resume.

## Changes

If we change this policy, we'll update the date at the top of this page.
