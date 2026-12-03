# Analytics events (GA4)

GA4 property: Measurement ID **G-BXJ13QR0EQ**.

Two ways events reach GA4:

- **Website pages** (home, blog, templates, examples, ATS checker, FAQ…): Google's `gtag` script, loaded after the page finishes loading, from `public/site.js` and `public/checker.js`.
- **The app** (`/app`, hash-routed screens such as `/app#/tailor`): **no Google code runs in the app**. Our server sends events with GA4's Measurement Protocol from `src/analytics.js`. The API secret (`GA_API_SECRET`) is a Cloudflare secret and never reaches the browser.

## Consent (owner decision, 29 Nov 2026)

- Analytics is **on by default** outside the EEA, UK and Switzerland, with a **Decline** button on the banner and a **Cookie settings** link in every footer.
- In the **EEA, UK and Switzerland** it's **off until Accept** (Consent Mode v2 region default). Advertising storage is always off.
- The choice is stored in the `bbf_consent` cookie (`granted` / `denied`).
- Server-side events are sent only when consent is currently granted: never after Decline, and in the EEA/UK/Switzerland (Cloudflare's country for the request) only after Accept. Otherwise the GA cookies aren't even read. They also need GA's own `_ga` cookie, so a visitor without it sends nothing.

## Every event

| Event | Where it fires | Parameters | Sent by |
|---|---|---|---|
| `page_view` (website) | Every website page load | GA defaults | gtag (`public/site.js`) |
| `cta_click` | Click on any website link into the app (`/app`, `/app#/signin`…) | `cta_text` (the link's own text, max 100 characters), `cta_location` (`header`, `hero`, `body`, `footer`, `closing`, or `sticky`, the floating button), `page_path` | gtag (`public/site.js`) |
| `ats_check_completed` | `/ats-resume-checker`, when the results are ready | `score_bucket` (`0-39`, `40-69`, `70-100`: share of checks passed; never shown to the visitor), `mode` (`file` or `paste`), `job_ad` (true/false) | gtag (`public/checker.js`) |
| `page_view` (app) | Each change of app screen (`render()` → `trackScreen()` in `public/app.js` → `POST /api/pv`) | `page_location` = `https://backedbyfacts.com/app#/<screen>`, `page_title` = `/app#/<screen>`. Screen names only, from a fixed list; never ids. | server |
| `sign_up` | First successful sign-in of a new account | `method` (`email_link`, `google`, `dev`) | server (`tracked()` in `src/index.js`) |
| `login` | Every later sign-in | `method` | server |
| `resume_started` | **Once per person**, on whichever comes first: an import (`POST /api/import`, `POST /api/import/csv`) or the first fact added by hand (`POST /api/facts` from Add fact or the mini interview) | `source` (`upload`, `paste`, `scratch`); the CSV template counts as `upload` | server (`resumeStarted()` in `src/index.js`) |
| `jd_added` | A job ad is added: tailoring (`POST /api/resumes`), or a tracker job added by hand with its job ad (`POST /api/applications`) | `jd_source` (`paste` or `url`) | server |
| `tailor_started` | Tailoring starts (`POST /api/resumes`, `POST /api/resumes/:id/regenerate`) | none | server |
| `tailor_completed` | A tailored resume is ready (same routes) | `duration_ms`, `match_score_bucket` (`0-39`, `40-69`, `70-100`, `none`) | server |
| `resume_downloaded` | Resume PDF or Word download (`POST /api/resumes/:id/export`) | `format` (`pdf`, `docx`) | server |
| `cover_letter_created` | A cover letter is written (`POST /api/cover-letters`, `…/regenerate`) | none | server |

Every server-side event also carries:

- `engagement_time_msec`, so GA4 counts the session as engaged;
- `session_id`, from GA's `_ga_BXJ13QR0EQ` cookie, so the event joins the visitor's web session and keeps its traffic source;
- `traffic_type: "internal"` on staff devices (cookie `bbf_internal=1`, set by opening the app's admin page or visiting `/?bbf_internal=on`; `/?bbf_internal=off` removes it). GA4's Internal Traffic data filter drops these.

## What is never sent

No resume text, facts, job ad text, names, email addresses, phone numbers, or user, resume or job ids. Every parameter is checked against a fixed list of allowed values (`EVENTS` in `src/analytics.js`); anything else is dropped before sending. Website parameters are link text, a location from a fixed list, and the page path.

## Old names (removed 3 Dec 2026)

`import_completed` → `resume_started`, `resume_created` → `tailor_completed`, `ats_check_run` → `ats_check_completed`. `get_started_click`, `sign_in_click`, `sticky_cta_click` and `ats_check_signup_click` → `cta_click`. The app's own internal activity log (admin page) still uses its own names. Those are separate from GA4.

## Checking and debugging

- `node scripts/validate-mp.mjs`: sends a sample of every server-side event to GA4's validation endpoint (`/debug/mp/collect`), using the same code the Worker uses. Google records nothing.
- `GA_DEBUG_LOG=1` (Worker variable): logs each server-side event's name and parameters (no personal data).
- `GA_MP_DEBUG=1` (Worker variable): sends server-side events to the validation endpoint instead of GA4 and logs Google's verdict. Use this in a test deployment only.
- DebugView: `?bbf_debug=on` on any website page marks that browser for one day (cookie `bbf_debug=1`; `?bbf_debug=off` clears it). Its website events get `debug_mode` from gtag, and its app events get `debug_mode: 1` from our server, so both show in GA4 **Admin → DebugView**. Nobody else is ever in debug mode. Set the internal-traffic filter to **Testing** while you check; if it's **Active**, a browser also marked `bbf_internal` is filtered out.
