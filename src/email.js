// Sending email via Resend (free tier: 3,000/month, 100/day).
// Needs the secret RESEND_API_KEY and the var MAIL_FROM
// (e.g. "Backed by Facts <noreply@backedbyfacts.com>", on a domain verified in Resend).

import { ApiError } from "./http.js";

export const emailConfigured = (env) => Boolean(env.RESEND_API_KEY && env.MAIL_FROM);

export async function sendEmail(env, { to, subject, text, html, headers }, fetchImpl = fetch) {
  if (!emailConfigured(env)) throw new ApiError(503, "email_not_configured", "Email sign-in isn't set up yet.");
  let res;
  try {
    res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text, html, ...(headers ? { headers } : {}) }),
    });
  } catch {
    res = null;
  }
  if (!res || !res.ok) {
    // Never echo provider responses to the user; log status only (no addresses, no keys).
    console.log("[email] send failed", res ? res.status : "network");
    throw new ApiError(502, "email_failed", "We couldn't send the email just now. Please try again, or sign in with Google.");
  }
}
