# Requirements: Public website, SEO and analytics

**Goal:** public pages that search engines can index and visitors can understand before signing in, plus Google Search Console and GA4 to measure what works.

**Status:** approved by the owner 2026-11-29. Agreed in principle 2026-11-29 (do this before Phase 3; GSC + GA4 wanted; the "no tracking" promise covers app data, not the website).

## What exists today (and what changes)

| Today | After |
|---|---|
| `/` is the app (sign-in screen for visitors); screens are `#/…` inside it | `/` is a public home page; the app moves to `/app` (`/app#/tailor`, `/app#/resume/…`) |
| Only public page besides the app: `/privacy` | `/`, `/how-it-works`, `/faq`, `/guides`, `/guides/<topic>`, `/privacy` |
| No analytics; privacy policy says "no analytics or tracking tools" | GA4 on public pages (after cookie consent); app sends only a few event names, never content; policy updated |
| No sitemap, robots, previews | `sitemap.xml`, `robots.txt`, page titles/descriptions, link previews (WhatsApp, LinkedIn, Telegram), structured data |

## R1. Public pages
1. Plain HTML pages with their text in the page (no JavaScript needed to read them), built at deploy time from Markdown files in `content/`.
2. Pages: **Home** (what it is, the "every line backed by your facts" promise, how it works in 3 steps, who it's for, "Get started free" → `/app`), **How it works**, **FAQ**, **Guides** index, guides written by the owner (a template is provided; D2), **Privacy**.
3. Shared header (logo, How it works, Guides, FAQ, "Sign in" / "Get started") and footer (privacy, contact).
4. Works at 360 px wide with no sideways scrolling; light and dark mode; fast (Lighthouse performance ≥ 90 on phone).
5. Singapore English (UK spelling), matching the app.

## R2. The app moves to `/app`
1. The app lives at `/app`. Every existing link keeps working: `/#/anything` → `/app#/anything` (this includes email sign-in links already sent, which use `/#/email-login?token=…`).
2. New email sign-in links point to `/app#/email-login?token=…`; Google sign-in returns to `/app`.
3. Signed-in visitors who open `/` see the home page with a "Go to your account" button (no automatic redirect, so the page stays indexable).

## R3. SEO
1. Each page has a unique `<title>`, meta description, canonical URL, and Open Graph / Twitter tags (title, description, a preview image).
2. `sitemap.xml` lists every public page with its last-changed date; `robots.txt` allows public pages, disallows `/app` and `/api/`, and points to the sitemap.
3. Structured data: `Organization` + `WebSite` on Home, `FAQPage` on FAQ, `Article` on each guide.
4. Clean URLs (`/how-it-works`, no `.html`), one canonical form (no trailing-slash duplicates), proper 404 page.
5. Google Search Console verification (DNS record in Cloudflare, owner step) and a way to add an HTML-tag verification if needed.

## R4. GA4 and consent
1. *(Changed by the owner 2026-11-29: analytics **on by default with opt-out**, except **opt-in in the EEA, UK and Switzerland** (Consent Mode region default); advertising storage always off; app events sent only when GA's `_ga` cookie exists and the visitor hasn't declined.)* Originally: GA4 (owner's Measurement ID) on public pages, with **Google Consent Mode v2**: analytics storage **denied by default** for everyone; a small banner ("Accept" / "Decline"); the choice is remembered; "Cookie settings" link in the footer to change it.
2. Tracked on public pages: page views, traffic sources, clicks on "Get started" / "Sign in", guide reading (scroll), outbound links (GA4 default enhanced measurement).
3. **In the app:** only these events, by name, with no content: `sign_up`, `login`, `import_completed`, `resume_created`, `resume_downloaded`. Never facts, resume text, job ads, names, emails, fact or resume ids. Sent from our server (GA4 Measurement Protocol), so the app page loads **no third-party scripts** and keeps its strict security policy. Sent only if that visitor accepted analytics on the website.
4. Privacy policy updated: what GA4 collects on the website, consent, how to opt out, that app data never goes to Google.

## R5. Admin, content workflow
1. Add or edit a guide = add/edit one Markdown file in `content/guides/` (title, description, date at the top), then deploy. The sitemap and guides index update automatically.
2. Owner can ask Claude to write or edit guides; owner approves the text before deploy.

## Acceptance tests
- **AT-P.1 [U]** Every Markdown file becomes a page with title, description, canonical, OG tags; the sitemap lists exactly the public pages; robots.txt disallows `/app` and `/api/`.
- **AT-P.2 [E2E]** `/#/tailor` → `/app#/tailor`; `/#/email-login?token=x` → `/app#/email-login?token=x`; signing in lands in `/app`.
- **AT-P.3 [E2E]** Home, How it works, FAQ, Guides and a guide render with no JavaScript, at 360 px with no sideways scroll; "Get started" goes to `/app`.
- **AT-P.4 [E2E]** Before consent, no GA cookie is set and Consent Mode is "denied"; after "Accept", `analytics_storage` is "granted"; the choice survives a reload; "Decline" keeps it denied.
- **AT-P.5 [U]** The `/app` page and API responses never include Google scripts; its CSP is unchanged.
- **AT-P.6 [U]** Server-side app events: only the 5 allowed names, no other parameters than an anonymous client id and the event name; not sent when the visitor hasn't consented or GA isn't configured; never blocks or fails the user's request.
- **AT-P.7 [U]** Unknown paths return a real 404 page (status 404), not the home page.
- **AT-P.8 [Manual]** Owner: Search Console verified and sitemap submitted; GA4 Realtime shows a visit after accepting the banner; Lighthouse ≥ 90 on phone for Home.
