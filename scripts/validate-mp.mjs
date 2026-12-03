// Validate every server-side GA4 event against Google's Measurement Protocol
// validation endpoint (/debug/mp/collect). Google checks the payload's format and
// records nothing. Sample values only: a made-up client id, enums and buckets.
//   node scripts/validate-mp.mjs
// Uses the same mpBody() the Worker sends with, so what passes here is what's sent.
import { mpBody, EVENTS, MP_DEBUG_URL } from "../src/analytics.js";

const MEASUREMENT_ID = "G-BXJ13QR0EQ";
// The validation endpoint doesn't need the real secret; the real one stays in Cloudflare.
const SECRET = process.env.GA_API_SECRET || "validation-only";

const samples = {
  sign_up: { method: "email_link" },
  login: { method: "google" },
  resume_started: { source: "scratch" },
  jd_added: { jd_source: "url" },
  tailor_started: {},
  tailor_completed: { duration_ms: 8123, match_score_bucket: "40-69" },
  resume_downloaded: { format: "pdf" },
  cover_letter_created: {},
  page_view: { page_location: "https://backedbyfacts.com/app#/tailor", page_title: "/app#/tailor" },
};

let failed = 0;
for (const name of Object.keys(EVENTS)) {
  const body = mpBody("1234567890.1700000000", name, samples[name] || {}, { sessionId: "1700000456" });
  const r = await fetch(`${MP_DEBUG_URL}?measurement_id=${MEASUREMENT_ID}&api_secret=${encodeURIComponent(SECRET)}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const v = await r.json();
  const msgs = v.validationMessages || [];
  if (msgs.length) failed++;
  console.log(`${msgs.length ? "✗" : "✓"} ${name.padEnd(22)} ${JSON.stringify(body.events[0].params)}${msgs.length ? `\n    ${JSON.stringify(msgs)}` : ""}`);
}
console.log(failed ? `${failed} event(s) failed validation` : "All events passed GA4 validation");
process.exit(failed ? 1 : 0);
