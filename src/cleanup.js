// Daily privacy cleanup, run by the cron trigger in wrangler.toml.
//
//  - Accounts with no activity for INACTIVE_DAYS (default 365) are deleted,
//    with all their data.
//  - Expired logins are removed.
//  - Daily AI usage counters older than 30 days are removed.
//  - Email sign-in links older than a day are removed.
//  - Deleted facts are erased for good 90 days after deletion.

import { deleteUserStatements } from "./db.js";

const DAY = 864e5;

export async function runCleanup(env, now = Date.now()) {
  const days = parseInt(env.INACTIVE_DAYS, 10);
  const inactiveDays = Number.isFinite(days) && days > 0 ? days : 365;
  const cutoff = new Date(now - inactiveDays * DAY).toISOString();

  const { results: stale } = await env.DB
    .prepare("SELECT id FROM users WHERE COALESCE(last_seen_at, created_at) < ? LIMIT 200")
    .bind(cutoff).all();
  for (const u of stale) await env.DB.batch(deleteUserStatements(env.DB, u.id));

  const sessions = await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(new Date(now).toISOString()).run();
  const usage = await env.DB.prepare("DELETE FROM usage WHERE day < ?").bind(new Date(now - 30 * DAY).toISOString().slice(0, 10)).run();
  const links = await env.DB.prepare("DELETE FROM login_links WHERE created_at < ?").bind(new Date(now - DAY).toISOString()).run();
  const events = await env.DB.prepare("DELETE FROM events WHERE created_at < ?").bind(new Date(now - 396 * DAY).toISOString()).run(); // ~13 months
  const rate = await env.DB.prepare("DELETE FROM ai_requests WHERE at < ?").bind(now - 3600e3).run();
  // Outcome answer links: used or expired more than 30 days ago (unsubscribe links are kept).
  const tokens = await env.DB.prepare("DELETE FROM email_tokens WHERE purpose = 'outcome' AND (expires_at < ? OR used_at < ?)").bind(new Date(now - 30 * DAY).toISOString(), new Date(now - 30 * DAY).toISOString()).run();
  const deletedFacts = await env.DB.prepare("DELETE FROM facts WHERE deleted_at IS NOT NULL AND deleted_at < ?").bind(new Date(now - 90 * DAY).toISOString()).run();

  return {
    deletedAccounts: stale.length,
    expiredSessions: sessions.meta.changes,
    oldUsageRows: usage.meta.changes,
    oldLoginLinks: links.meta.changes,
    oldEvents: events.meta.changes,
    oldRateRows: rate.meta.changes,
    erasedFacts: deletedFacts.meta.changes,
    oldEmailTokens: tokens.meta.changes,
  };
}
