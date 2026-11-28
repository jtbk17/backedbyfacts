# Resume Tailor

Store your real experience once. Paste a job ad. Get a tailored resume where **every line is checked against what you actually did**. Anything the AI can't back up gets removed, and any number it changes gets reverted to your original wording.

**Cost: $0.** Everything runs on free tiers:

| Part | Service | Free limit |
|---|---|---|
| Website + API | Cloudflare Workers | 100,000 requests/day |
| Database | Cloudflare D1 | 5 GB |
| AI | Cloudflare Workers AI (Llama 3.3 70B) | ~10,000 "neurons"/day for the whole account, roughly a few dozen tailors |
| Sign-in | Google | free |

When the free daily AI allowance runs out, the app says so and works again the next day.

**Keeping within the free allowance** (all in `wrangler.toml`, no code changes):
- `MAX_USERS = "10"`: only the first 10 accounts can be created; others see "This app is full". Existing users keep access.
- `ALLOWED_EMAILS`: make the app invite-only, e.g. `"me@gmail.com, friend@gmail.com, @mycompany.com"`. Removing someone ends their access on their next request.
- `TAILOR_DAILY_LIMIT = "5"` and `AI_DAILY_LIMIT = "20"`: per-user daily caps.
- Rule of thumb: keep `MAX_USERS × TAILOR_DAILY_LIMIT` around 20–50, since most people won't use their full limit every day.

After changing these, run `npm run deploy` again.

---

## 1. Try it on your computer

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up). The AI runs on Cloudflare even during local testing.

```bash
npm install
npx wrangler login                 # opens your browser once
cp .dev.vars.example .dev.vars     # turns on the local-only "Dev sign in"
npm run db:local                   # creates the local database
npm run dev
```

Open http://localhost:8787, type any email under **Dev sign in**, and you're in.

## 2. Put it online

**a. Create the database.** Pick where your users' data is stored. This can't be changed later.
```bash
npx wrangler d1 create resume-tailor --location apac      # Asia-Pacific (e.g. Singapore, Malaysia)
# or: --location weur / eeur / oc / wnam / enam            (W/E Europe, Oceania, W/E North America)
# or: --jurisdiction eu                                    (data guaranteed to stay inside the EU)
```
Copy the `database_id` it prints into `wrangler.toml`, then:
```bash
npm run db:remote
npm run deploy
```
It prints your URL, like `https://resume-tailor.<you>.workers.dev`.

**b. Set up Google sign-in (free, about 5 minutes)**
1. Go to https://console.cloud.google.com/ and create a project.
2. **APIs & Services → OAuth consent screen**: choose *External*, fill in the app name and your email, and save. Under *Audience*, click **Publish app** so anyone can sign in.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID** → *Web application*.
   - Authorized redirect URI: `https://resume-tailor.<you>.workers.dev/api/auth/callback`
   - For local testing, also add `http://localhost:8787/api/auth/callback`
4. Paste the **Client ID** into `GOOGLE_CLIENT_ID` in `wrangler.toml`, then run:
```bash
npx wrangler secret put GOOGLE_CLIENT_SECRET     # paste the Client secret
npm run deploy
```

Dev sign-in never works online: it only turns on with `DEV_LOGIN=1` **and** a localhost address.

## 3. Run the tests

```bash
npm test
```

---

## How it works

1. **Import:** upload your resume as **PDF or Word (.docx)** (drag-and-drop works), or paste the text. Files are read in the browser with PDF.js (bundled in `public/vendor/pdfjs`) or a small built-in .docx reader (`public/files.js`); only the text is sent, and you can check it first. Scanned (image-only) PDFs and old `.doc` files get a clear message asking for a text PDF or .docx. The AI splits it into profile, roles (R1, R2…), education, facts (F1, F2…) and skills, copying your wording. Numbers that aren't in what you pasted are highlighted. You review everything before saving.
   - **Our CSV template** (download it on the Import page) is read directly, with **no AI**: instant, exact, and it doesn't use the daily AI allowance. Columns: `type, ref, text, dates`.

     | type | ref | text | dates |
     |---|---|---|---|
     | `name` / `contact` | | your name / one contact line | |
     | `role` | any label, e.g. `acme` | "Title, Company" | "2021 – Present" |
     | `fact` | the role's label | what you did | |
     | `project` / `certification` / `background` | | the fact | |
     | `education` | | "Degree, School" | "2014 – 2018" |
     | `skill` | | one skill, or several separated by `;` | |

     If Excel garbles characters like `–`, save as **CSV UTF-8**.
   - **Any other CSV** (e.g. a LinkedIn data export) is turned into readable text in the box, then the AI extracts it as usual.
2. **Fact bank:** edit or delete anything. A role can't be deleted while facts still belong to it.
3. **Add fact (mini interview):** write a rough note, answer 2–4 questions, and get one fact written only from your words. Numbers you didn't type are flagged. If the fact has no numbers, you get one gentle nudge.
4. **Tailor:** paste a job ad and get a fit score, a requirements table, and a tailored resume. Toggle **Show sources** to see which fact backs each line. Copy it as text, or download a `.docx` built in your browser.

### Anti-fabrication rules (enforced in code: `src/validate.js`)

- Every line must cite at least one real fact, or it's **dropped**.
- Bullets under a role may only cite that role's facts; projects only project facts (P); certifications only certification facts (C).
- Every number in a line must appear in its cited facts. If not, the line is **reverted** to the original fact text. Years count, and `1,200` equals `1200`.
- Skills must exactly match your skills list (fake tools are removed).
- Requirements with no real evidence are forced to **gap**.
- Your name, contact, job titles, dates and education always come from your saved data, never from the AI.
- **Injection defense:** a line is also reverted if it contains a link or email address that isn't in its cited facts, copies a chunk of the AI's own instructions, or is over 400 characters. The job title and requirement text are blanked if they carry links or copied instructions. This stops a booby-trapped job ad from planting phishing links or extracting the prompt.
- The result shows an integrity line: **N verified · N reverted · N dropped**.

**Limit to know about:** the checks catch invented numbers, links, fake citations and fake skills. They can't fully catch a reworded line that adds an unsupported *word* claim, like a tool name in a bullet, while keeping the same numbers. The prompt forbids it, and **Show sources** lets you check any line against its facts.

### Security
- The AI is only called from the Worker; nothing AI-related reaches the browser except validated results.
- All AI output is rendered as plain text (no `innerHTML`), plus a strict Content-Security-Policy.
- Every database query is filtered by the signed-in user's id, so users can't read or change each other's data.
- Sessions use HttpOnly, Secure, SameSite=Lax cookies; only a hash of the session token is stored, and expired sessions are cleaned up.
- Cross-site requests are blocked: every POST/PUT/DELETE must carry a same-origin `Origin` (or `Sec-Fetch-Site`) header.
- Security headers on every response: CSP, HSTS, X-Frame-Options, Permissions-Policy, cross-origin isolation.
- Request bodies over 100 KB are refused before being read.
- Optional per-user burst rate limit (`API_LIMITER` in `wrangler.toml`, off by default).
- Access control: `ALLOWED_EMAILS` (invite-only) and `MAX_USERS` (see above).
- Tailored resumes are never stored.

### Privacy
- **Account page** (`#/account`): **Download my data** (everything stored, as JSON), **Sign out everywhere** (ends logins on all devices), and **Delete my account** (type DELETE to confirm; permanently erases every row in one transaction).
- **Privacy policy** at `/privacy`, linked in the footer of every page. **Before going live, fill in `[YOUR NAME]` and `[CONTACT EMAIL]` in `public/privacy.html`** and have it checked against your local law (e.g. PDPA, GDPR). It's a draft, not legal advice.
- **The AI never sees contact details during import.** Emails, phone numbers and links are swapped for placeholders before the resume is sent and restored afterwards (`src/redact.js`). Tailoring never sends your name or contact line at all.
- **Stored only:** account email, fact bank, daily usage counts, hashed login tokens. **Never stored:** pasted resumes, job descriptions, tailored resumes.
- **Automatic cleanup** runs daily at 03:00 UTC (free cron trigger): it deletes accounts inactive for `INACTIVE_DAYS` (default 365) with all their data, expired logins, and usage counts older than 30 days.
- **Logins last 7 days.**
- **No trackers:** no analytics, ads, or third-party scripts or fonts.

### Protecting the code
- **Server code is never sent to browsers.** The AI prompts, validation rules, sign-in and database code live only in the Worker. Nobody can download them from the website.
- **Website code is minified.** `scripts/build.mjs` bundles and minifies everything in `public/` into `dist/` (no source maps, comments stripped) before every `npm run dev` and `npm run deploy`. Browsers have to download a website's code to run it, so it can't be truly hidden, but the result is unreadable and carries a copyright banner.
- **All rights reserved.** See `LICENSE`. Put your name where it says `[YOUR NAME]`.

**Things only you can do:**
1. **Keep the code private.** If you put it on GitHub, make the repository **Private**. This matters more than anything else here.
2. **Never commit secrets.** `.dev.vars` is already git-ignored. Keep `GOOGLE_CLIENT_SECRET` as a Wrangler secret, never in `wrangler.toml`.
3. **Turn on two-factor login** for your Cloudflare, Google Cloud and GitHub accounts. Whoever gets into those gets everything.
4. **Optional:** with your own domain on Cloudflare (instead of `workers.dev`), turn on **Bot Fight Mode** (free) under *Security → Bots*.

## Files

```
src/index.js        routes, session check, security headers
src/auth.js         Google sign-in, sessions, local dev sign-in
src/db.js           database access (always scoped to the user), daily limits
src/ai.js           Workers AI client: JSON parsing + 3 attempts
src/prompts.js      prompts and response shape checks
src/validate.js     anti-fabrication rules (pure functions)
public/             the website source — app.js, lib.js, styles.css, shared/numbers.js, vendor/docx
scripts/build.mjs   minifies public/ into dist/ (what's actually served)
migrations/         database schema
test/               validation, API and frontend tests
```
