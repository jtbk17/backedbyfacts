# Tasks: Free ATS resume checker

- [x] 1. `public/shared/ats-checks.js`: readability checks, two-column detection, job match (unit tests: test/ats-checks.test.js)
- [x] 2. `public/files.js`: PDF reader also returns text positions per page (layout)
- [x] 3. `public/checker.js`: the page's checker (upload / paste, job ad, results, sign-up box, GA4 events); bundled to dist/checker.js
- [x] 4. `scripts/site-build.mjs`: `widget: ats-checker` front matter adds the checker above the page text
- [x] 5. `content/pages/ats-resume-checker.md`: page text (what it checks, privacy, why no score, what an ATS is, limits, questions)
- [x] 6. Links: footer, home, ATS template, templates hub, ATS blog post
- [x] 7. Browser tests (test/e2e/checker.e2e.js): all 8 template files, real two-column PDF, scanned PDF, paste + job ad, no data sent
- [ ] 8. Owner: try it with your own resume and a real job ad (AT-C.7)
