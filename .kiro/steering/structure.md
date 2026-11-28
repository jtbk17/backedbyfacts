# Structure

```
src/                    Cloudflare Worker (server). Never sent to browsers.
  index.js              routes, session check, CSRF/origin check, security headers, cron entry
  auth.js               Google OAuth, email sign-in links, sessions, invite list / user cap, dev login
  email.js              Resend sender
  db.js                 all D1 access (always scoped by user_id), daily usage quota, export/delete
  ai.js                 THE ONLY place that calls the AI (generateJson: retries, JSON parsing)
  prompts.js            prompt builders + response shape checks
  validate.js           anti-fabrication validator (pure, deterministic)
  redact.js             hides emails/phones/links from the AI during import
  cleanup.js            daily privacy cleanup (cron)
  http.js               error envelope + input helpers
public/                 Website source (built into dist/)
  index.html, privacy.html, styles.css
  app.js                views + router (all rendering via h()/textContent)
  lib.js                pure UI helpers (CSV import, nudge, plain-text export…)
  files.js              in-browser PDF/DOCX reading + line-break tidying
  shared/numbers.js     number rules shared by browser and Worker
  vendor/               PDF.js, docx (third-party, copied as-is)
migrations/             D1 schema, numbered NNNN_name.sql; never edit an applied one
scripts/build.mjs       public/ → dist/ (bundle, minify, copy vendor)
test/                   Vitest: unit (*.test.js) + API tests via d1-shim.js
  fixtures/             (planned) resumes, job ads, fact banks, bad AI outputs
.kiro/steering/         product.md, tech.md, structure.md, testing.md
.kiro/specs/            one folder per phase spec (requirements.md, design.md, tasks.md)
```

New server modules go in `src/` (one file per concern). Admin UI is a view in `public/app.js` (`#/admin`), backed by `/api/admin/*` routes. New tables come with a migration and with handling in `src/db.js` export/delete (privacy).
