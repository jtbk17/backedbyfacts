---
title: Privacy Policy | Backed by Facts
description: What Backed by Facts stores, why, who helps us process it, how website analytics work, and how you can see or delete your data.
h1: Privacy policy
lead: Last updated: 30 November 2026
path: /privacy
---

<!-- DRAFT: have it checked against the privacy law where you and your users are. -->

Backed by Facts (backedbyfacts.com) is run by BackedByFacts ("we"). This page explains what we store, why, who helps us process it, and how you can see or delete it. Questions: **hello@backedbyfacts.com**.

There are two parts to the site, and they're treated differently:

- **The app** (backedbyfacts.com/app), where you sign in and keep your facts and resumes. Nothing you put in the app is ever shared with analytics or advertising services.
- **The website** (the home page, how it works, FAQ, guides and this page). We use Google Analytics here, only if you accept, to see which pages help people. See [Website analytics](#website-analytics).

## What we store in the app

- **Your account:** your email address, when you joined, and when you were last active. Whether you sign in with Google or an email link, the same email address leads to the same account.
- **Email sign-in links:** if you ask for one, we keep a scrambled (hashed) copy of the link, your email address, and a scrambled version of your IP address (used only to stop abuse). Deleted within a day.
- **Your fact bank:** the resume header (name and contact details), jobs, education, facts and skills you save or import, including each fact's numbers, skills, whether you've reviewed it, and how many times it was edited.
- **Jobs and tailored resumes:** each job description you paste (or the text we read from a job link you give us), what it asks for, and the tailored resumes you make for it, line by line, with the facts each line is based on and whether it passed our checks. Kept so you can come back to them, see when a fact you changed affects a resume, and download them.
- **Usage counts:** how many AI requests you made each day, so we can apply daily limits. Kept for 30 days.
- **Login sessions:** a scrambled (hashed) version of your login token, valid for 7 days.

## What we never store

- Your resume file. PDF and Word files are read inside your browser; the file itself is never sent to us, only its text. That text is processed once for import and discarded.
- Passwords. We don't use them. You sign in with Google or a one-time email link.
- Your Google password, profile photo, or contacts. We only ask Google for your email address.

## How the AI uses your data

- AI runs on **Claude** by **Anthropic**. If Claude is unavailable or our monthly AI budget is used up, **Cloudflare Workers AI** is used instead.
- Neither provider uses this data to train AI models. Anthropic deletes what it receives within 30 days, except where it must keep data longer by law or to look into misuse of its service. Cloudflare doesn't keep it.
- **Import:** before your resume is sent to the AI, email addresses, phone numbers and web links are replaced with placeholders, so the AI never sees them. They're put back afterwards on our server.
- **Tailoring:** the AI receives the job description, then your roles, the confirmed facts that best fit the job, and your skills. It does *not* receive your name or contact line. These are added from your saved profile afterwards. Every line it writes is then checked by our own code against your facts.
- **Job links:** if you give us a link instead of pasting the text, our server fetches that one page from the job site. The site sees a request from our server, not from you, and we send it nothing about you. We never fetch LinkedIn or JobStreet pages.
- **Mini interview:** the AI receives your note and answers.

## Website analytics

On the **website** pages (not the app), we use **Google Analytics 4** to understand how many people visit, which pages and searches bring them, and whether they go on to sign up.

- **You choose.** A banner asks before any analytics cookies are set. If you decline, no analytics cookies are stored, and Google receives only anonymous, cookie-free signals (for example "a page was viewed") that it uses to estimate visitor numbers. You can change your choice at any time with **Cookie settings** at the bottom of every website page.
- **What Google Analytics receives if you accept:** the pages you view, how you arrived (for example a search engine or a link), your approximate location (country or city), device and browser type, and a random ID stored in a cookie (`_ga`) so repeat visits can be counted. We don't send your name, email or anything you type.
- **In the app**, no Google code runs. If you accepted analytics on the website, our server tells Google Analytics only that one of these things happened: *signed up*, *signed in*, *imported a resume*, *created a tailored resume*, *downloaded a resume*. It sends the event name and the random `_ga` ID, and nothing else: no facts, resumes, job ads, names or email addresses.
- Google Signals and advertising features are turned off. Analytics data is kept for 14 months.
- Your choice is remembered in a cookie called `bbf_consent` for a year.

## Who processes your data

- **Cloudflare**: hosting, database and backup AI.
- **Anthropic**: AI (Claude). It receives only what's described under "How the AI uses your data", and may process it outside Singapore.
- **Google**: sign-in, if you choose "Sign in with Google"; and Google Analytics on the website, if you accept analytics cookies.
- **Resend**: sends sign-in link emails, if you choose "Email me a sign-in link". It receives your email address and the link.

We don't sell your data or show ads.

## Cookies

- **App:** one essential cookie to keep you signed in (7 days), and a short-lived one (10 minutes) during Google sign-in.
- **Website:** `bbf_consent` remembers your analytics choice (1 year). If you accept analytics, Google Analytics sets `_ga` cookies (up to 2 years) to count repeat visits.
- No advertising cookies.

## How long we keep it

- Your account and fact bank: until you delete them.
- Jobs and tailored resumes: until you delete them (each one can be deleted on its own).
- A fact you delete is hidden straight away and erased for good 90 days later. It stays in "Download my data" until then. Deleting your account erases everything immediately.
- Accounts with no activity for 12 months are **deleted automatically**, with all their data.
- Usage counts: 30 days. Expired logins: removed daily. Sign-in links: removed within a day.
- Website analytics: 14 months, in Google Analytics.

## Your choices and rights

On the [Account page](/app#/account) you can, at any time:

- **Download my data:** get everything we store about you as a file.
- **Delete my account:** permanently erase your account and all your data, immediately.
- **Sign out everywhere:** end your login on every device.

You can edit or delete any item in your fact bank whenever you like. To change your analytics choice, use **Cookie settings** at the bottom of any website page. For anything else, email hello@backedbyfacts.com.

## Security

Each person's data is kept separate, and every request is checked against your login. Connections are encrypted (HTTPS), and Cloudflare encrypts stored data. No system is perfectly secure, so please don't put information in your facts that you wouldn't put on a resume.

## Changes

If we change this policy, we'll update the date at the top of this page.
