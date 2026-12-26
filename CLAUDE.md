# Working on this repo

- `main` is live: every push to it deploys to backedbyfacts.com once the unit tests pass. Work on a branch, and merge or push to `main` only when the owner says so.
- Deploying does not run database migrations. The owner decides when `npm run db:remote` runs; never edit a migration that has been applied.
- Install with npm 11 (`npx -y npm@11 ci`); npm 10 rejects the lockfile.
- `npm test` runs the unit and API tests (about 10 seconds). One file: `npx vitest --run test/numbers.test.js`. For changes to pages or the app's screens, also run `npm run test:e2e`, which needs Chrome.
- Tests must never call a real AI model: the free allowance is shared with the live site.
- The promise to users is that nothing on a resume is invented. Read `.kiro/steering/product.md` before changing prompts, `src/validate.js` or anything that writes resume text, and write the failing test first.
- When what we collect, store or send changes, update the privacy policy in the same change.
- More detail, read when relevant: `.kiro/steering/` (`tech.md`, `structure.md`, `testing.md`), `.kiro/specs/` for each feature, `PROGRESS.md` for status and what is waiting on the owner.
