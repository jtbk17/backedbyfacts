// "Did you hear back?" emails, answer links and unsubscribe (Phase 3 R3, R4).
//
// Links carry a random token in the URL's # part (/app#/outcome?t=…), so it
// never reaches a server on a GET and email scanners that open links can't
// use it: the page sends it back with a POST. Only the token's SHA-256 is
// stored. Outcome tokens: single use, 30 days. Unsubscribe tokens: never
// expire (an old email must still work), only ever turn emails off.

import { sha256 } from "./auth.js";
import { sendEmail, emailConfigured } from "./email.js";
import { recordOutcome, OUTCOMES, PROMPT_DAYS } from "./applications.js";
import { logEvent } from "./events.js";

const DAY = 864e5;
export const OUTCOME_TOKEN_DAYS = 30;
export const MAX_EMAILS_PER_RUN = 80; // Resend free plan: 100/day; leaves room for sign-in emails
const DEFAULT_ORIGIN = "https://backedbyfacts.com";

const randomToken = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const originOf = (env) => String(env.SITE_ORIGIN || DEFAULT_ORIGIN).replace(/\/$/, "");

async function newToken(db, userId, purpose, applicationId, expiresAt, now) {
  const token = randomToken();
  await db.prepare("INSERT INTO email_tokens (token_hash, user_id, purpose, application_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(await sha256(token), userId, purpose, applicationId, expiresAt, new Date(now).toISOString()).run();
  return token;
}

/** The email (plain text + HTML). Contains job title and company (owner decision D2), nothing else from the account. */
export function outcomeEmail({ title, company, links }) {
  const job = title ? `${title} at ${company}` : company;
  const text = [
    `Hi,`,
    `Two weeks ago you marked your application for ${job} as applied. Did you hear back?`,
    `Interview: ${links.interview}`,
    `No response yet: ${links.no_response}`,
    `Rejected: ${links.rejected}`,
    `Your answer updates your tracker. It also helps us learn which resumes lead to interviews; we only ever look at this as anonymous totals.`,
    `Don't want these emails? Unsubscribe: ${links.unsubscribe}`,
    `Backed by Facts`,
  ].join("\n\n");
  const btn = (href, label) => `<a href="${esc(href)}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 16px;border-radius:8px;background:#2357d9;color:#fff;text-decoration:none;font-weight:600">${esc(label)}</a>`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#18202b;max-width:520px">
<p>Hi,</p>
<p>Two weeks ago you marked your application for <strong>${esc(job)}</strong> as applied. Did you hear back?</p>
<p>${btn(links.interview, "Interview")}${btn(links.no_response, "No response yet")}${btn(links.rejected, "Rejected")}</p>
<p style="color:#5d6b7b;font-size:13px">Your answer updates your tracker. It also helps us learn which resumes lead to interviews; we only ever look at this as anonymous totals.</p>
<p style="color:#5d6b7b;font-size:13px">Don't want these emails? <a href="${esc(links.unsubscribe)}" style="color:#5d6b7b">Unsubscribe</a></p>
<p style="color:#5d6b7b;font-size:13px">Backed by Facts</p></div>`;
  return { subject: `Did you hear back from ${company}?`, text, html };
}

/**
 * Daily job (cron): email each application still "applied" 14+ days after
 * applied_at, once, for users with reminders on. Claims each application
 * before sending so it can never be emailed twice; un-claims on failure so it
 * retries tomorrow.
 */
export async function runOutcomePrompts(env, now = Date.now(), fetchImpl = fetch) {
  const result = { due: 0, sent: 0, failed: 0 };
  if (!emailConfigured(env)) return result;
  const cutoff = new Date(now - PROMPT_DAYS * DAY).toISOString();
  const { results } = await env.DB.prepare(`SELECT a.id, a.user_id, a.title, a.company, u.email
      FROM applications a JOIN users u ON u.id = a.user_id
      WHERE a.status = 'applied' AND a.applied_at <= ? AND a.outcome IS NULL AND a.outcome_prompt_sent_at IS NULL
        AND u.email_reminders = 1
      ORDER BY a.applied_at LIMIT ?`).bind(cutoff, MAX_EMAILS_PER_RUN).all();
  result.due = results.length;
  const origin = originOf(env);
  const at = new Date(now).toISOString();
  for (const a of results) {
    const claim = await env.DB.prepare("UPDATE applications SET outcome_prompt_sent_at = ? WHERE id = ? AND outcome_prompt_sent_at IS NULL").bind(at, a.id).run();
    if (!claim.meta.changes) continue;
    const token = await newToken(env.DB, a.user_id, "outcome", a.id, new Date(now + OUTCOME_TOKEN_DAYS * DAY).toISOString(), now);
    const unsub = await newToken(env.DB, a.user_id, "unsubscribe", null, null, now);
    const answer = (x) => `${origin}/app#/outcome?t=${token}&a=${x}`;
    const links = { interview: answer("interview"), no_response: answer("no_response"), rejected: answer("rejected"), unsubscribe: `${origin}/app#/unsubscribe?t=${unsub}` };
    const mail = outcomeEmail({ title: a.title, company: a.company || "the company", links });
    try {
      await sendEmail(env, {
        to: a.email, ...mail,
        headers: { "List-Unsubscribe": `<${origin}/api/unsubscribe/one-click?t=${unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      }, fetchImpl);
      result.sent += 1;
    } catch {
      result.failed += 1;
      await env.DB.batch([
        env.DB.prepare("UPDATE applications SET outcome_prompt_sent_at = NULL WHERE id = ?").bind(a.id),
        env.DB.prepare("DELETE FROM email_tokens WHERE token_hash IN (?, ?)").bind(await sha256(token), await sha256(unsub)),
      ]);
    }
  }
  if (result.due) logEvent(env, null, null, "outcome_prompts_run", { due: result.due, sent: result.sent, count: result.failed });
  return result;
}

/** Email link answer (no sign-in). Returns { ok, company } or { expired: true }. */
export async function answerByToken(env, ctx, token, answer, now = Date.now()) {
  if (!OUTCOMES.includes(answer) || typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return { expired: true };
  const hash = await sha256(token);
  const row = await env.DB.prepare("SELECT user_id, application_id, expires_at, used_at FROM email_tokens WHERE token_hash = ? AND purpose = 'outcome'").bind(hash).first();
  if (!row || row.used_at || !row.expires_at || Date.parse(row.expires_at) <= now) return { expired: true };
  // Single use, race-safe: only the request that marks it used goes on.
  const use = await env.DB.prepare("UPDATE email_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL").bind(new Date(now).toISOString(), hash).run();
  if (!use.meta.changes) return { expired: true };
  try {
    const app = await recordOutcome(env, ctx, row.user_id, row.application_id, answer, now);
    return { ok: true, company: app.company, title: app.title, answer };
  } catch {
    return { expired: true }; // application deleted meanwhile
  }
}

/** Unsubscribe link (no sign-in). Only ever turns reminder emails off. */
export async function unsubscribeByToken(env, ctx, token) {
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return { expired: true };
  const row = await env.DB.prepare("SELECT user_id FROM email_tokens WHERE token_hash = ? AND purpose = 'unsubscribe'").bind(await sha256(token)).first();
  if (!row) return { expired: true };
  await env.DB.prepare("UPDATE users SET email_reminders = 0 WHERE id = ?").bind(row.user_id).run();
  logEvent(env, ctx, row.user_id, "email_unsubscribed", { method: "link" });
  return { ok: true };
}

export async function setEmailReminders(env, ctx, userId, on) {
  await env.DB.prepare("UPDATE users SET email_reminders = ? WHERE id = ?").bind(on ? 1 : 0, userId).run();
  logEvent(env, ctx, userId, on ? "email_resubscribed" : "email_unsubscribed", { method: "settings" });
}
