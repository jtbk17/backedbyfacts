# Tasks: Public website, SEO and analytics

Approved by the owner 2026-11-29 (D1 `/app`, D2 owner writes the guides, D3 advanced consent, D4 server-side app events).

- [x] 1. Build pipeline: Markdown → pages (`scripts/site-build.mjs`), layout, sitemap, robots, 404, app → `/app` — _AT-P.1, P.7_
- [x] 2. Routing (clean URLs, 301s, real 404), public vs app security rules, old-link redirect, sign-in → `/app` — _AT-P.2, P.5_
- [x] 3. Page text drafts: Home, How it works, FAQ (owner to review/edit); privacy policy moved to Markdown with the website analytics section; guide template `content/guides/_template.md` — _AT-P.3_
- [x] 4. Consent banner + GA4 (Consent Mode v2, advanced) on public pages; app events from the server (Measurement Protocol) — _AT-P.4, P.6_
- [x] 5. Browser tests moved to `/app`; link-preview image (`scripts/make-og.mjs`)
- [ ] 6. **Owner:** deploy ✓; submit the sitemap in Search Console ✓ (Success, 4 pages); check GA4 Realtime after accepting the banner; PageSpeed Insights on the home page (target ≥ 90 on mobile) — _AT-P.8_
- [ ] 7. **Owner:** review the Home / How it works / FAQ text; write the first guide from the template

## Found while building
- **Fixed:** front-matter fields with a digit in the name (`h1:`) were ignored, so pages showed the SEO title as the heading. Caught by the browser test.
- `/app` is not blocked in robots.txt on purpose: it carries a noindex tag, which Google must be able to crawl to see.
- The Phase 1/2 "Confirm all" browser-test loops could stop early on a slow render; made them wait properly.
