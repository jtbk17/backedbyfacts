// Phase 4: cover letters (spec: .kiro/specs/phase-4-cover-letters). Generate from
// the user's confirmed facts for a saved job → check every line with the Phase 2
// checker (the job's company and title allowed) → save. Plus everything that
// changes a saved letter afterwards. Only creating / regenerating uses AI.

import * as db from "./db.js";
import * as store from "./resumes.js";
import { generateJson } from "./ai.js";
import { aiGate } from "./gate.js";
import { logEvent } from "./events.js";
import { ApiError, bad, notFound } from "./http.js";
import { makeContext, checkLine, checkResume, markStale, recheckLines, sourcedPct } from "./provenance.js";
import { selectFacts } from "./select.js";
import { upsertFromExport } from "./applications.js";
import {
  TONES, LENGTHS, coverLetterPrompt, checkCoverLetterOutput, toLetterLines, verifyGreeting, checkGreetingEdit,
} from "./cover-letter-prompts.js";

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v.trim() : "");
const ids = (v) => arr(v).map((x) => str(String(x))).filter(Boolean).slice(0, 10);

/** The AI's instructions with no user data: a line copying them is a prompt leak. */
const GUARD_TEXT = coverLetterPrompt({ roles: [], facts: [], skills: [] }, {}, "", { tone: "concise", length: "standard" }).system;

const contextFor = (bank, posting) => makeContext(bank, { guardText: GUARD_TEXT, allow: [posting.company, posting.title] });

function options(body, fallback = {}) {
  const tone = body && body.tone !== undefined ? body.tone : fallback.tone;
  const length = body && body.length !== undefined ? body.length : fallback.length;
  if (!TONES.includes(tone)) throw bad("Choose a tone: concise, warm or formal.", "tone");
  if (!LENGTHS.includes(length)) throw bad("Choose a length: short or standard.", "length");
  return { tone, length };
}

/** AI → checked lines + greeting. Pure apart from the AI call. */
async function write(c, bank, posting, opts) {
  return aiGate(c, "cover_letter", "cover_letter", async (config) => {
    const ctx0 = makeContext(bank);
    const selected = { ...bank, facts: selectFacts(bank, posting.parsed, ctx0.aliases) };
    const out = await generateJson(c.env, coverLetterPrompt(selected, { ...posting.parsed, title: posting.title, company: posting.company }, posting.raw_text, opts), checkCoverLetterOutput, {
      maxTokens: 3000, endpoint: "cover_letter", userId: c.user.id, ctx: c.ctx, config,
      failMessage: "Writing the cover letter failed. Please try again.",
    });
    return out;
  });
}

async function build(c, bank, posting, opts, resumeId) {
  const { env, user } = c;
  const out = await write(c, bank, posting, opts);
  const ctx = contextFor(bank, posting);
  const lines = checkResume(toLetterLines(out), ctx);
  const greeting = verifyGreeting(out.contact_name, posting.raw_text, posting.company);
  const { id, stmts } = store.insertLetterStmts(env.DB, user.id, {
    job_posting_id: posting.id, resume_id: resumeId, ...opts, greeting, sourced_pct: sourcedPct(lines), lines,
  });
  await env.DB.batch(stmts);
  logEvent(env, c.ctx, user.id, "cover_letter_created", {
    tone: opts.tone, length: opts.length, lines: lines.length,
    valid: lines.filter((l) => l.status === "valid").length, flagged: lines.filter((l) => l.status === "flagged").length,
  });
  return id;
}

async function loadBankOrFail(env, userId) {
  const bank = await db.loadBank(env.DB, userId, { forTailoring: true });
  if (bank.facts.length === 0) throw bad("Confirm some facts in your fact bank first.");
  return bank;
}

/** POST /api/cover-letters { posting_id, resume_id?, tone, length } */
export async function createLetter(c, body) {
  const { env, user } = c;
  const opts = options(body, { tone: "concise", length: "standard" });
  const posting = await store.getPosting(env.DB, user.id, str(body && body.posting_id));
  if (!posting) throw notFound("Job");
  if (!str(posting.raw_text)) throw bad("This job has no job ad yet. Add the job ad first.");
  // The resume it was started from, only if it's this user's resume for the same job.
  let resumeId = null;
  if (body && body.resume_id) {
    const r = await env.DB.prepare("SELECT id FROM tailored_resumes WHERE id = ? AND user_id = ? AND job_posting_id = ?").bind(String(body.resume_id), user.id, posting.id).first();
    resumeId = r ? r.id : null;
  }
  const bank = await loadBankOrFail(env, user.id);
  return build(c, bank, posting, opts, resumeId);
}

/** POST /api/cover-letters/:id/regenerate { tone?, length? } → a new letter for the same job. */
export async function regenerateLetter(c, letterId, body) {
  const { env, user } = c;
  const data = await store.getLetter(env.DB, user.id, letterId);
  if (!data || !data.posting) throw notFound("Cover letter");
  const opts = options(body, data.letter);
  const bank = await loadBankOrFail(env, user.id);
  return build(c, bank, data.posting, opts, data.letter.resume_id);
}

// ---------------------------------------------------------------- viewing and changing a saved letter

/** Load a letter, mark stale lines and save that, so every view is honest. */
async function loadFresh(env, userId, letterId) {
  const data = await store.getLetter(env.DB, userId, letterId);
  if (!data || !data.posting) throw notFound("Cover letter");
  const bank = await db.loadBank(env.DB, userId, { forTailoring: true });
  const ctx = contextFor(bank, data.posting);
  const { lines, changed } = markStale(data.lines, ctx);
  const pct = sourcedPct(lines);
  if (changed.length || pct !== data.letter.sourced_pct) await store.saveLetterChecked(env.DB, userId, letterId, lines.filter((l) => changed.includes(l.id)), pct);
  return { ...data, lines, bank, ctx, letter: { ...data.letter, sourced_pct: pct } };
}

/** What the cover letter page shows. */
export function letterViewOf(d) {
  const used = new Set(d.lines.flatMap((l) => l.fact_ids));
  const facts = {};
  for (const id of used) {
    const f = d.ctx.facts.get(id);
    if (f) facts[id] = { id: f.id, kind: f.kind, text: f.text, version: f.version ?? 1 };
  }
  const p = d.bank.profile || {};
  return {
    letter: d.letter,
    posting: { id: d.posting.id, title: d.posting.title, company: d.posting.company, url: d.posting.url },
    header: { name: p.name || "", contact: p.header || "" },
    roles: d.bank.roles.map((r) => ({ id: r.id, job_title: r.job_title, org: r.org })),
    lines: d.lines,
    facts,
    attention: d.lines.filter((l) => l.status === "flagged" || l.status === "stale").length,
  };
}

export async function getLetterView(env, userId, letterId) {
  return letterViewOf(await loadFresh(env, userId, letterId));
}

async function changeLine(env, userId, letterId, lineId, fn) {
  const d = await loadFresh(env, userId, letterId);
  const i = d.lines.findIndex((l) => l.id === String(lineId));
  if (i < 0) throw notFound("Line");
  d.lines[i] = fn(d.lines[i], d);
  d.letter.sourced_pct = sourcedPct(d.lines);
  await store.saveLetterChecked(env.DB, userId, letterId, [d.lines[i]], d.letter.sourced_pct);
  return d;
}

/** PUT a line: edit its text, link facts, or use the original fact wording. Always re-checked. */
export async function updateLetterLine(env, userId, letterId, lineId, body) {
  const b = body || {};
  const d = await changeLine(env, userId, letterId, lineId, (l, data) => {
    let text = l.text;
    let fact_ids = l.fact_ids;
    if (Array.isArray(b.fact_ids)) fact_ids = ids(b.fact_ids);
    if (b.use_original) {
      const f = fact_ids.map((id) => data.ctx.facts.get(id)).find(Boolean);
      if (!f) throw bad("This line has no fact to copy from. Link a fact first.");
      text = f.text;
      fact_ids = [f.id];
    } else if (b.text !== undefined) {
      if (typeof b.text !== "string" || !b.text.trim()) throw bad("Line is required", "text");
      if (b.text.trim().length > 400) throw bad("Line must be 400 characters or fewer", "text");
      text = b.text.trim();
    }
    const kind = l.kind === "boilerplate" && Array.isArray(b.fact_ids) && fact_ids.length ? "claim" : l.kind;
    return { ...l, ...checkLine({ ...l, text, fact_ids, kind }, data.ctx), text, original_text: l.original_text ?? l.text };
  });
  return letterViewOf(d);
}

/** "Keep it anyway": a flagged or stale line becomes user_override, logged. */
export async function overrideLetterLine(c, letterId, lineId) {
  const { env, user } = c;
  const d = await changeLine(env, user.id, letterId, lineId, (l) => {
    if (l.status !== "flagged" && l.status !== "stale") throw bad("Only lines that need attention can be kept as they are.");
    return { ...l, status: "user_override" };
  });
  logEvent(env, c.ctx, user.id, "line_override", { type: "cover_letter" });
  return letterViewOf(d);
}

export async function removeLetterLine(env, userId, letterId, lineId) {
  if (!(await store.deleteLetterLine(env.DB, userId, letterId, lineId))) throw notFound("Line");
  const d = await loadFresh(env, userId, letterId);
  await store.saveLetterChecked(env.DB, userId, letterId, [], d.letter.sourced_pct);
  return letterViewOf(d);
}

/** "Re-check": stale and flagged lines are checked again against today's facts. */
export async function recheckLetter(env, userId, letterId) {
  const d = await loadFresh(env, userId, letterId);
  const before = new Map(d.lines.map((l) => [l.id, l.status]));
  d.lines = recheckLines(d.lines, d.ctx);
  d.letter.sourced_pct = sourcedPct(d.lines);
  await store.saveLetterChecked(env.DB, userId, letterId, d.lines.filter((l) => before.get(l.id) === "stale" || before.get(l.id) === "flagged"), d.letter.sourced_pct);
  return letterViewOf(d);
}

/** PUT /api/cover-letters/:id { greeting } */
export async function updateLetter(env, userId, letterId, body) {
  const g = checkGreetingEdit(body && body.greeting);
  if (!g) throw bad("Greeting must be up to 60 characters of plain text, with no links.", "greeting");
  if (!(await store.setGreeting(env.DB, userId, letterId, g))) throw notFound("Cover letter");
  return getLetterView(env, userId, letterId);
}

/**
 * Export check (PDF, Word or copy): re-check on the server first; refuse (409)
 * while any line is flagged or stale. Links the letter to the job's tracker card.
 */
export async function exportLetter(c, letterId, body) {
  const { env, user } = c;
  const d = await loadFresh(env, user.id, letterId);
  const again = d.lines.map((l) => (l.status === "valid" ? { ...l, ...checkLine(l, d.ctx) } : l));
  const changed = again.filter((l, i) => l.status !== d.lines[i].status);
  if (changed.length) {
    d.lines = again;
    d.letter.sourced_pct = sourcedPct(d.lines);
    await store.saveLetterChecked(env.DB, user.id, letterId, changed, d.letter.sourced_pct);
  }
  const view = letterViewOf(d);
  if (view.attention > 0) {
    throw new ApiError(409, "needs_attention", `${view.attention} line${view.attention === 1 ? " needs" : "s need"} attention before you can download or copy.`, {
      lines: d.lines.filter((l) => l.status === "flagged" || l.status === "stale").map((l) => l.id),
    });
  }
  const format = ["pdf", "docx", "copy"].includes(body && body.format) ? body.format : "pdf";
  logEvent(env, c.ctx, user.id, "cover_letter_exported", { format, overrides: d.lines.filter((l) => l.status === "user_override").length });
  await upsertFromExport(env, c.ctx, user.id, d.posting, letterId, "cover_letter_id");
  return { ...view, lines: view.lines.filter((l) => l.status === "valid" || l.status === "user_override") };
}

export async function deleteLetter(env, userId, letterId) {
  if (!(await store.deleteLetter(env.DB, userId, letterId))) throw notFound("Cover letter");
  return { ok: true };
}
