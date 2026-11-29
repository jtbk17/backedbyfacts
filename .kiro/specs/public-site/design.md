# Design: Public website, SEO and analytics

**Status:** approved by the owner 2026-11-30 (D1 `/app`, D2 owner writes the guides, D3 advanced consent mode, D4 server-side app events). Requirements: `requirements.md`. Decisions: end of this file.

## Overview

Public pages are static HTML generated at build time from Markdown in `content/`, served by the existing Worker from `dist/`. The app (today's `index.html`) moves to `dist/app/index.html`, served at `/app`. GA4 runs only on public pages, behind a consent banner (Consent Mode v2, denied by default). The app itself loads no third-party scripts; its few analytics events are sent by the Worker to GA4's Measurement Protocol, only for visitors who consented.

## Architecture

```
content/
  pages/home.md, how-it-works.md, faq.md        (front matter: title, description, updated)
  guides/<slug>.md                              (+ date, author)
templates/ layout.html                          (header, footer, consent banner, GA snippet)
scripts/build.mjs  → dist/index.html, dist/how-it-works/index.html, dist/faq/index.html,
                     dist/guides/index.html, dist/guides/<slug>/index.html,
                     dist/app/index.html (the app), dist/sitemap.xml, dist/robots.txt, dist/404.html
public/site.js      → consent banner + GA loader (public pages only, ~2 KB)
```

- **Markdown → HTML:** `marked` (MIT) at build time only; output is static, so nothing runs in the visitor's browser to show text. Front matter parsed by a few lines of code.
- **Worker routing** (`src/index.js`): `/api/*` as today; `/app` and `/app/` → the app with the strict `PAGE_CSP`; public pages → `PUBLIC_CSP` (allows `www.googletagmanager.com` scripts and `*.google-analytics.com` / `*.analytics.google.com` connections, nothing else new); unknown path → `404.html` with status 404; `/foo/` → 301 to `/foo`.
- **Old links:** `/` serves the home page; a 6-line inline-free script (`site.js`) checks `location.hash` and, if it starts with `#/`, replaces the location with `/app` + hash. (Hashes never reach the server, so this must happen in the browser.)
- **Sign-in:** email links → `/app#/email-login?token=…`; Google callback redirects to `/app`. Sign-out → `/app#/signin`.

## Components and Interfaces

| File | Change |
|---|---|
| `scripts/build.mjs` | Build public pages from `content/` + `templates/layout.html`; app → `dist/app/index.html`; sitemap, robots, 404. |
| `content/**` (new) | Page and guide text (Markdown). |
| `templates/layout.html` (new) | Shared shell: `<title>`, meta description, canonical, OG/Twitter tags, JSON-LD, header/footer, banner markup. |
| `public/site.js` (new) | Old-link redirect; consent banner; Consent Mode default `denied`; loads gtag only via the official snippet; "Cookie settings" reopens the banner; tracks "Get started" clicks. |
| `public/og.png` (new) | 1200×630 link-preview image (made with the build, no design tool). |
| `src/index.js` | Routing above; `PUBLIC_CSP`. |
| `src/auth.js` | Redirect targets → `/app`. |
| `src/analytics.js` (new) | `sendAppEvent(env, request, name)`: allow-listed names; reads the `_ga` cookie (first-party, same domain) and the consent cookie; POSTs to `https://www.google-analytics.com/mp/collect?measurement_id=…&api_secret=…` with `{client_id, events:[{name}]}`; in `ctx.waitUntil`, errors swallowed. Called after sign-up/login, import, resume created, export. |
| `wrangler.toml` | `GA_MEASUREMENT_ID = "G-…"` (public, owner provides). Secret `GA_API_SECRET` set by the owner with `wrangler secret put`. |
| `public/privacy.html` → `content/pages/privacy.md` | Rewritten analytics section. |

## Data Models

No database changes. Consent is a first-party cookie `bbf_consent=granted|denied` (1 year), read by `site.js` and by the Worker (for server-side events).

## Correctness Properties

- **P1** The app page never loads a third-party script (its CSP forbids it and the build never injects one). App analytics events carry only an event name and the anonymous `_ga` client id.
- **P2** No analytics cookie and no gtag network call before consent (Consent Mode default denied; gtag still loads, but in denied mode Google receives cookieless pings only, per Consent Mode v2 "advanced"; see D3).
- **P3** Every old `/#/…` link reaches the same screen under `/app`.
- **P4** Every public page has exactly one canonical URL, listed once in the sitemap.

## Error Handling

- GA not configured (no ID): no banner, no script, no events.
- Measurement Protocol fails: ignored after the user's request is answered; never affects the app.
- Visitor blocks Google with an ad blocker: pages and app work the same.

## Testing Strategy

Unit: build output (titles, canonicals, sitemap, robots, JSON-LD), routing/CSP per path, 404, `sendAppEvent` allow-list and consent gate (fake fetch). Browser: redirects, no-JS rendering, 360 px, banner/consent states (checked via `dataLayer`), sign-in lands in `/app`. All existing tests must still pass with the app at `/app`.

## Tasks (to be confirmed after review)

1. Build pipeline: Markdown → pages, layout, sitemap, robots, 404, app → `/app` — AT-P.1, P.7
2. Routing + CSPs + old-link redirect + sign-in targets — AT-P.2, P.5
3. Page text: Home, How it works, FAQ, Guides index, 2 guides (owner reviews the text) — AT-P.3
4. Consent banner + GA4 (public) + server-side app events + privacy policy — AT-P.4, P.6
5. Update existing browser tests for `/app`; Lighthouse check — AT-P.8 (owner: GSC, GA4 Realtime)

## Decisions for the owner

- **D1 — approved: `/app`** (also slightly better for SEO: one domain, no cross-domain GA setup). Short and clear. Alternative: `app.backedbyfacts.com` (a subdomain): cleaner separation, but GA4 cross-domain setup, a second address for sign-in, and more moving parts.
- **D2 — owner writes the guides.** Build ships the guides system and a template (`content/guides/_template.md`, not published). Claude drafts Home / How it works / FAQ for owner review. Original suggestions: Suggested: (a) "How to tailor your resume to a MyCareersFuture job ad (without making things up)", (b) "Fresh graduate resume in Singapore: what to include and what to leave out (no photo, NRIC, age)". Alternatives: "Resume for career switchers in Singapore", "How ATS reads your resume". Pick two, or name your own.
- **D3 — approved: "advanced"** — Google's script loads but sets no cookies until Accept; declined visitors still send anonymous, cookieless pings that GA4 uses to estimate totals. *Alternative "basic":* nothing is sent at all until Accept (stricter, but GA4 sees only those who accept, typically 40–70% of visitors).
- **D4 — approved: server-side app events** so the app page stays free of Google scripts. Needs one extra secret (`GA_API_SECRET`, created in GA4 → Admin → Data streams → Measurement Protocol). *Alternative:* load Google's script in the app too: no secret, but third-party code would run on the pages that show people's facts and resumes.
