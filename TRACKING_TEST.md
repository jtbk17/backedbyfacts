# GA4 Event Verification

Steps to confirm all app events fire in GA4 Realtime during a full tailor flow.

## Setup

1. Open Chrome DevTools → Network tab, filter `g/collect`.
2. Go to `/?bbf_debug=on` to enable DebugView (cookie lasts 1 day).
3. In GA4 (property 566132681) open **Reports → Realtime** in one tab and **Admin → DebugView** in another.

## Flow to run

| Action | Expected event | Key params |
|---|---|---|
| Create a new account | `sign_up` | `method: "email_link"` or `"google"` |
| Upload or paste a resume | `resume_started` | `source: "upload"` or `"paste"` or `"scratch"` |
| Paste a job description | `jd_added` | `jd_source: "paste"` |
| Click Tailor | `tailor_started` | — |
| Tailoring completes | `tailor_completed` | `duration_ms`, `match_score_bucket` |
| Download PDF | `resume_downloaded` | `format: "pdf"` |
| Download DOCX | `resume_downloaded` | `format: "docx"` |

## ATS checker (separate flow)

1. Go to `/ats-resume-checker`.
2. Paste or upload a resume and run the check.
3. Confirm `ats_check_completed` appears in Network with `score_bucket`, `mode`, `job_ad`.

> `ats_check_completed` fires client-side (gtag) from `public/checker.js`, not through the Worker.

## Internal-traffic filter

Your own visits are tagged `traffic_type=internal` when the `bbf_internal=1` cookie is set.

- Set: visit `/?bbf_internal=on` (or use the Admin page toggle).
- Clear: visit `/?bbf_internal=off`.
- In GA4 go to **Admin → Data Streams → Internal Traffic** to filter these out.

## Privacy check

After a tailor run, in DevTools search all `g/collect` request bodies for a word you typed in your resume (name, company, job title). It must not appear in any hit.
