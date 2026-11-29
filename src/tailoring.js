// Tailoring (Phase 2b): parse the job → pick facts → generate → check every
// line → score → save. Plus everything that changes a saved resume afterwards
// (line edits, overrides, Re-check, export). None of the after-steps use AI.

import * as db from "./db.js";
import * as store from "./resumes.js";
import { generateJson } from "./ai.js";
import { aiGate } from "./gate.js";
import { logEvent } from "./events.js";
import { ApiError, bad, notFound } from "./http.js";
import { parseJobPrompt, checkParsedJob, tailorPrompt, checkTailorOutput } from "./tailor-prompts.js";
import { makeContext, checkLine, checkResume, markStale, recheckLines, sourcedPct, REASONS } from "./provenance.js";
import { matchScore } from "./match.js";
import { selectFacts } from "./select.js";
import { canon, keyOf } from "../public/shared/aliases.js";
import { upsertFromExport } from "./applications.js";

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v.trim() : "");
export const MAX_JOB = 20000;
const CAPS = { summary: 4, bullets: 6, projects: 6, certifications: 6, total: 60 };
const ids = (v) => arr(v).map((x) => str(String(x))).filter(Boolean).slice(0, 10);

/** The AI's output → resume lines with sections (not yet checked). */
export function toLines(out, bank) {
  const roleIds = new Set(arr(bank.roles).map((r) => r.id));
  const lines = [];
  const add = (section, l) => {
    const text = str(l && l.text);
    if (!text || lines.length >= CAPS.total) return;
    lines.push({ id: crypto.randomUUID(), section, kind: l.kind === "boilerplate" ? "boilerplate" : "claim", text, original_text: text, fact_ids: ids(l.facts ?? l.fact_ids) });
  };
  for (const l of arr(out.summary).slice(0, CAPS.summary)) add("summary", l);
  for (const r of arr(out.roles)) {
    const rid = str(r && r.role);
    // A bullet for an unknown role id can only be a summary line (checked as such).
    for (const l of arr(r && r.bullets).slice(0, CAPS.bullets)) add(roleIds.has(rid) ? `role:${rid}` : "summary", l);
  }
  for (const l of arr(out.projects).slice(0, CAPS.projects)) add("projects", l);
  for (const l of arr(out.certifications).slice(0, CAPS.certifications)) add("certifications", l);
  return lines;
}

/** Skill items kept only when they are one of the user's stored skills (alias-aware); stored spelling wins. */
export function filterSkills(groups, stored, aliases) {
  const byKey = new Map();
  for (const sk of arr(stored)) {
    byKey.set(keyOf(sk), sk);
    const c = canon(sk, aliases);
    if (c && !byKey.has("canon:" + c)) byKey.set("canon:" + c, sk);
  }
  const seen = new Set();
  const removed = [];
  const kept = [];
  for (const g of arr(groups)) {
    const items = [];
    for (const raw of arr(g && g.items)) {
      const item = str(raw);
      if (!item) continue;
      const c = canon(item, aliases);
      const hit = byKey.get(keyOf(item)) || (c && byKey.get("canon:" + c));
      if (!hit) { removed.push(item); continue; }
      if (seen.has(hit)) continue;
      seen.add(hit);
      items.push(hit);
    }
    const group = str(g && g.group).slice(0, 60);
    if (items.length) kept.push({ group: /https?:|www\.|@/.test(group) || !group ? "Skills" : group, items });
  }
  return { groups: kept, removed };
}

const reasonCounts = (lines) => {
  const keys = { [REASONS.noSource]: "no_source", [REASONS.mixed]: "mixed_context", [REASONS.number]: "number", [REASONS.date]: "date", [REASONS.term]: "term", [REASONS.unexpected]: "unexpected" };
  const out = {};
  for (const l of lines) if (l.status === "flagged" && keys[l.flag_reason]) out[keys[l.flag_reason]] = (out[keys[l.flag_reason]] || 0) + 1;
  return out;
};

function scores(parsed, ctx, bank, lines, coverage, knownGaps) {
  const m = matchScore(parsed, ctx, { skills: bank.skills, lines, coverage, knownGaps });
  return { match_score: m.score, match_detail: { categories: m.categories, weights: m.weights }, sourced_pct: sourcedPct(lines) };
}

const coverageOf = (out, parsed) => {
  const wanted = new Set(arr(parsed.responsibilities).map((r) => r.toLowerCase()));
  return arr(out.coverage)
    .map((c) => ({ responsibility: str(c && c.responsibility), fact_ids: ids(c && (c.facts ?? c.fact_ids)) }))
    .filter((c) => wanted.has(c.responsibility.toLowerCase()));
};

const withoutGaps = (parsed, gaps) => {
  const g = new Set(arr(gaps).map((x) => String(x).toLowerCase()));
  const keep = (list) => arr(list).filter((x) => !g.has(String(x).toLowerCase()));
  return { ...parsed, must_have_skills: keep(parsed.must_have_skills), nice_to_have_skills: keep(parsed.nice_to_have_skills), responsibilities: keep(parsed.responsibilities) };
};

/**
 * Run the AI part. `parsed` is given when regenerating (the job was already read).
 * Both AI calls happen inside one aiGate, so they count as one tailor use and
 * are refunded together if either fails.
 */
/**
 * The AI part, shared by real tailoring and the admin eval: read the job
 * (unless `parsed` is given), pick facts, generate. No gate, no saving.
 */
export async function runPipeline(env, { userId, ctx, config, endpoints = {} }, bank, job, parsed, knownGaps) {
  const p = parsed || await generateJson(env, parseJobPrompt(job), (x) => checkParsedJob(x, job), {
    maxTokens: 1500, endpoint: endpoints.parse || "job_parse", userId, ctx, config,
    failMessage: "We couldn't read that job description. Please try again.",
  });
  const forPrompt = withoutGaps(p, knownGaps);
  const ctx0 = makeContext(bank);
  const selected = { ...bank, facts: selectFacts(bank, forPrompt, ctx0.aliases) };
  const out = await generateJson(env, tailorPrompt(selected, forPrompt, job), checkTailorOutput, {
    maxTokens: 6000, endpoint: endpoints.tailor || "tailor", userId, ctx, config,
    failMessage: "Tailoring failed — the AI's answer couldn't be used. Please try again.",
  });
  return { parsed: p, out, guardText: GUARD_TEXT };
}

/** The AI's instructions with no user data: a line copying them is a prompt leak. */
const GUARD_TEXT = tailorPrompt({ roles: [], facts: [], skills: [] }, { must_have_skills: [], nice_to_have_skills: [], responsibilities: [] }, "").system;

/** Check the AI's output against the bank: lines, skills, coverage, score. Pure. */
export function checkOutput(bank, gen, knownGaps = []) {
  const ctx = makeContext(bank, { guardText: gen.guardText });
  const lines = checkResume(toLines(gen.out, bank), ctx);
  const skills = filterSkills(gen.out.skills, bank.skills, ctx.aliases);
  const coverage = coverageOf(gen.out, gen.parsed);
  const s = scores(gen.parsed, ctx, bank, lines, coverage, knownGaps);
  s.match_detail.removed_skills = skills.removed;
  return { ctx, lines, skills, coverage, scores: s };
}

async function generate(c, bank, job, parsed, knownGaps) {
  return aiGate(c, "tailor", "tailor", (config) => runPipeline(c.env, { userId: c.user.id, ctx: c.ctx, config }, bank, job, parsed, knownGaps));
}

async function build(c, bank, posting, gen, template, extra) {
  const { env, user } = c;
  const { lines, skills, coverage, scores: s } = checkOutput(bank, gen, posting.known_gaps);
  const { id, stmts } = store.insertResumeStmts(env.DB, user.id, { job_posting_id: posting.id, template, ...s, skills: skills.groups, coverage, lines }, extra);
  await env.DB.batch(stmts);
  logEvent(env, c.ctx, user.id, "tailor_completed", {
    lines: lines.length, valid: lines.filter((l) => l.status === "valid").length,
    flagged: lines.filter((l) => l.status === "flagged").length,
    score: s.match_score ?? -1, sourced_pct: s.sourced_pct ?? -1, template, ...reasonCounts(lines),
  });
  return id;
}

/** POST /api/resumes: a new job posting + its first tailored resume. */
export async function createTailored(c, body) {
  const { env, user } = c;
  const job = textField(body && body.jobDescription, "jobDescription", "Job description", MAX_JOB);
  const template = store.TEMPLATES.includes(body && body.template) ? body.template : "classic";
  const bank = await db.loadBank(env.DB, user.id, { forTailoring: true });
  if (bank.facts.length === 0) throw bad("Confirm some facts in your fact bank first.", "jobDescription");
  // A hand-added tracker job (Phase 3, D1 option C): reuse its posting so the
  // tracker card stays one card. Only this user's posting can be reused.
  const existing = body && body.posting_id ? await store.getPosting(env.DB, user.id, body.posting_id) : null;
  if (body && body.posting_id && !existing) throw notFound("Job");
  const gen = await generate(c, bank, job, null, []);
  const posting = {
    title: str(body && body.title).slice(0, 120) || (existing && existing.title) || gen.parsed.title,
    company: str(body && body.company).slice(0, 120) || (existing && existing.company) || gen.parsed.company,
    url: str(body && body.url).slice(0, 500) || (existing && existing.url) || null,
    raw_text: job, parsed: gen.parsed, known_gaps: existing ? existing.known_gaps : [],
  };
  if (existing) {
    const upd = env.DB.prepare("UPDATE job_postings SET title = ?, company = ?, url = ?, raw_text = ?, parsed = ? WHERE id = ? AND user_id = ?")
      .bind(posting.title, posting.company, posting.url, job, JSON.stringify(gen.parsed), existing.id, user.id);
    return build(c, bank, { ...posting, id: existing.id }, gen, template, [upd]);
  }
  const ins = store.insertPostingStmt(env.DB, user.id, posting);
  return build(c, bank, { ...posting, id: ins.id }, gen, template, [ins.stmt]);
}

/** POST /api/resumes/:id/regenerate: a new resume for the same posting, reusing the parse. */
export async function regenerate(c, resumeId) {
  const { env, user } = c;
  const data = await store.getResume(env.DB, user.id, resumeId);
  if (!data || !data.posting) throw notFound("Resume");
  const bank = await db.loadBank(env.DB, user.id, { forTailoring: true });
  if (bank.facts.length === 0) throw bad("Confirm some facts in your fact bank first.");
  const gen = await generate(c, bank, data.posting.raw_text, data.posting.parsed, data.posting.known_gaps);
  return build(c, bank, data.posting, gen, data.resume.template, []);
}

function textField(value, field, label, max) {
  if (typeof value !== "string" || !value.trim()) throw bad(`${label} is required`, field);
  const v = value.trim();
  if (v.length > max) throw bad(`${label} must be ${max} characters or fewer`, field);
  return v;
}

// ---------------------------------------------------------------- viewing and changing a saved resume

/** Load a resume, mark stale lines (R11) and save that, so every view is honest. */
async function loadFresh(env, userId, resumeId) {
  const data = await store.getResume(env.DB, userId, resumeId);
  if (!data) throw notFound("Resume");
  const bank = await db.loadBank(env.DB, userId, { forTailoring: true });
  const ctx = makeContext(bank);
  const { lines, changed } = markStale(data.lines, ctx);
  const s = scores(data.posting.parsed, ctx, bank, lines, data.resume.coverage, data.posting.known_gaps);
  s.match_detail.removed_skills = arr(data.resume.match_detail.removed_skills);
  if (changed.length || s.sourced_pct !== data.resume.sourced_pct || s.match_score !== data.resume.match_score) {
    await store.saveChecked(env.DB, userId, resumeId, lines.filter((l) => changed.includes(l.id)), s);
  }
  return { ...data, lines, bank, ctx, scores: s };
}

/** What the resume page shows. Fact texts are this user's confirmed facts only. */
export function viewOf(d) {
  const used = new Set(d.lines.flatMap((l) => l.fact_ids));
  const facts = {};
  for (const id of used) {
    const f = d.ctx.facts.get(id);
    if (f) facts[id] = { id: f.id, kind: f.kind, text: f.text, metrics: f.metrics, skills: f.skills, version: f.version ?? 1 };
  }
  const attention = d.lines.filter((l) => l.status === "flagged" || l.status === "stale").length;
  return {
    resume: { ...d.resume, ...d.scores },
    posting: d.posting && { id: d.posting.id, title: d.posting.title, company: d.posting.company, url: d.posting.url, known_gaps: d.posting.known_gaps },
    header: { name: d.bank.profile.name || "", contact: d.bank.profile.header || "" },
    roles: d.bank.roles.map((r) => ({ id: r.id, job_title: r.job_title, org: r.org, title: r.title, dates: r.dates })),
    education: d.bank.education.map((e) => ({ text: e.text, dates: e.dates })),
    lines: d.lines,
    facts,
    attention,
    badge: d.scores.sourced_pct === 100,
  };
}

export async function getView(env, userId, resumeId) {
  return viewOf(await loadFresh(env, userId, resumeId));
}

async function changeLine(env, userId, resumeId, lineId, fn) {
  const d = await loadFresh(env, userId, resumeId);
  const i = d.lines.findIndex((l) => l.id === String(lineId));
  if (i < 0) throw notFound("Line");
  const next = fn(d.lines[i], d);
  d.lines[i] = next;
  d.scores = scores(d.posting.parsed, d.ctx, d.bank, d.lines, d.resume.coverage, d.posting.known_gaps);
  d.scores.match_detail.removed_skills = arr(d.resume.match_detail.removed_skills);
  await store.saveChecked(env.DB, userId, resumeId, [next], d.scores);
  return d;
}

/** PUT a line: edit its text, link facts, or use the original fact wording. Always re-checked. */
export async function updateLine(env, userId, resumeId, lineId, body) {
  const b = body || {};
  const d = await changeLine(env, userId, resumeId, lineId, (l, data) => {
    let text = l.text;
    let fact_ids = l.fact_ids;
    if (Array.isArray(b.fact_ids)) fact_ids = ids(b.fact_ids);
    if (b.use_original) {
      const f = fact_ids.map((id) => data.ctx.facts.get(id)).find(Boolean);
      if (!f) throw bad("This line has no fact to copy from. Link a fact first.");
      text = f.text;
      fact_ids = [f.id];
    } else if (b.text !== undefined) {
      text = textField(b.text, "text", "Line", 400);
    }
    const kind = l.kind === "boilerplate" && Array.isArray(b.fact_ids) && fact_ids.length ? "claim" : l.kind;
    return { ...l, text, fact_ids, kind, ...checkLine({ ...l, text, fact_ids, kind }, data.ctx), text, original_text: l.original_text ?? l.text };
  });
  return viewOf(d);
}

/** "Keep it anyway": a flagged or stale line becomes user_override, logged (R17.2). */
export async function overrideLine(c, resumeId, lineId) {
  const { env, user } = c;
  const d = await changeLine(env, user.id, resumeId, lineId, (l) => {
    if (l.status !== "flagged" && l.status !== "stale") throw bad("Only lines that need attention can be kept as they are.");
    return { ...l, status: "user_override" };
  });
  logEvent(env, c.ctx, user.id, "line_override", {});
  return viewOf(d);
}

export async function removeLine(env, userId, resumeId, lineId) {
  if (!(await store.deleteLine(env.DB, userId, resumeId, lineId))) throw notFound("Line");
  return getView(env, userId, resumeId);
}

/** "Re-check": stale and flagged lines are checked again against today's facts (R11.2). */
export async function recheck(env, userId, resumeId) {
  const d = await loadFresh(env, userId, resumeId);
  const before = new Map(d.lines.map((l) => [l.id, l]));
  d.lines = recheckLines(d.lines, d.ctx);
  d.scores = scores(d.posting.parsed, d.ctx, d.bank, d.lines, d.resume.coverage, d.posting.known_gaps);
  d.scores.match_detail.removed_skills = arr(d.resume.match_detail.removed_skills);
  await store.saveChecked(env.DB, userId, resumeId, d.lines.filter((l) => before.get(l.id).status === "stale" || before.get(l.id).status === "flagged"), d.scores);
  return viewOf(d);
}

/**
 * Export check (R17.3): re-check on the server first. Refuses (409) while any
 * line is flagged or stale. Returns the view the browser builds the file from.
 */
export async function exportCheck(c, resumeId, body) {
  const { env, user } = c;
  const d = await loadFresh(env, user.id, resumeId);
  // Valid lines are checked again: same facts, same versions → same result,
  // unless the checker itself became stricter, in which case the user sees why.
  const again = d.lines.map((l) => (l.status === "valid" ? { ...l, ...checkLine(l, d.ctx) } : l));
  const changed = again.filter((l, i) => l.status !== d.lines[i].status);
  if (changed.length) {
    d.lines = again;
    d.scores = scores(d.posting.parsed, d.ctx, d.bank, d.lines, d.resume.coverage, d.posting.known_gaps);
    await store.saveChecked(env.DB, user.id, resumeId, changed, d.scores);
  }
  const view = viewOf(d);
  if (view.attention > 0) {
    throw new ApiError(409, "needs_attention", `${view.attention} line${view.attention === 1 ? " needs" : "s need"} attention before you can download.`, {
      lines: d.lines.filter((l) => l.status === "flagged" || l.status === "stale").map((l) => l.id),
    });
  }
  const format = body && body.format === "docx" ? "docx" : "pdf";
  const template = store.TEMPLATES.includes(body && body.template) ? body.template : d.resume.template;
  logEvent(env, c.ctx, user.id, "resume_exported", {
    format, template, sourced_pct: view.resume.sourced_pct ?? -1,
    overrides: d.lines.filter((l) => l.status === "user_override").length,
  });
  // Phase 3: downloading puts the job on the tracker (or points its card at this resume).
  await upsertFromExport(env, c.ctx, user.id, d.posting, resumeId);
  // Only valid and overridden claims, plus boilerplate, go into the file.
  return { ...view, template, lines: view.lines.filter((l) => l.status === "valid" || l.status === "user_override") };
}

/** Gap finder "No" (R21): remember the requirement as a known gap for this posting. */
export async function addKnownGap(c, postingId, term) {
  const { env, user } = c;
  const p = await store.getPosting(env.DB, user.id, postingId);
  if (!p) throw notFound("Job");
  const t = textField(term, "term", "Requirement", 160);
  const all = [...arr(p.parsed.must_have_skills), ...arr(p.parsed.nice_to_have_skills), ...arr(p.parsed.responsibilities)];
  const match = all.find((x) => x.toLowerCase() === t.toLowerCase());
  if (!match) throw bad("That isn't one of this job's requirements.", "term");
  const gaps = p.known_gaps.some((g) => g.toLowerCase() === match.toLowerCase()) ? p.known_gaps : [...p.known_gaps, match];
  await store.setKnownGaps(env.DB, user.id, p.id, gaps);
  logEvent(env, c.ctx, user.id, "known_gap_added", {});
  return { known_gaps: gaps };
}

// ---------------------------------------------------------------- owner request 2026-11-29: reorder, add, skills

const SECTION_RE = /^(summary|projects|certifications|role:R\d+)$/;

/** Reorder the lines of one section. `line_ids` must be exactly that section's lines. */
export async function reorderSection(env, userId, resumeId, body) {
  const section = str(body && body.section);
  const order = arr(body && body.line_ids).map(String);
  const d = await loadFresh(env, userId, resumeId);
  const current = d.lines.filter((l) => l.section === section);
  if (!SECTION_RE.test(section) || current.length === 0) throw bad("Unknown section.", "section");
  if (order.length !== current.length || new Set(order).size !== order.length || !order.every((id) => current.some((l) => l.id === id))) {
    throw bad("Send every line of the section exactly once.", "line_ids");
  }
  const seqs = current.map((l) => l.seq).sort((a, b) => a - b);
  await store.setSeqs(env.DB, userId, resumeId, order.map((id, i) => [id, seqs[i]]));
  return getView(env, userId, resumeId);
}

/**
 * Add a line from one of the user's confirmed facts. Its text is the fact's
 * own wording, so it's backed from the start; it's checked like any line
 * (a fact from another job can't go under this job).
 */
export async function addLineFromFact(env, userId, resumeId, body) {
  const section = str(body && body.section);
  if (!SECTION_RE.test(section)) throw bad("Unknown section.", "section");
  const d = await loadFresh(env, userId, resumeId);
  if (section.startsWith("role:") && !d.bank.roles.some((r) => `role:${r.id}` === section)) throw bad("Unknown section.", "section");
  const f = d.ctx.facts.get(str(body && body.fact_id));
  if (!f) throw notFound("Fact");
  const line = { id: crypto.randomUUID(), section, kind: "claim", text: f.text, original_text: f.text, fact_ids: [f.id] };
  const checked = { ...line, ...checkLine(line, d.ctx) };
  await store.insertLine(env.DB, userId, resumeId, checked);
  return recomputeAndView(env, userId, resumeId);
}

/** Edit the Skills section: remove or reorder items. Only the user's stored skills are allowed. */
export async function updateSkills(env, userId, resumeId, body) {
  const d = await loadFresh(env, userId, resumeId);
  const { groups, removed } = filterSkills(body && body.groups, d.bank.skills, d.ctx.aliases);
  if (removed.length) throw bad(`Only skills from your skills list can go here: ${removed.slice(0, 3).join(", ")}. Add them to your fact bank first.`, "groups");
  await store.setSkills(env.DB, userId, resumeId, groups);
  return getView(env, userId, resumeId);
}

async function recomputeAndView(env, userId, resumeId) {
  const d = await loadFresh(env, userId, resumeId);
  d.scores = scores(d.posting.parsed, d.ctx, d.bank, d.lines, d.resume.coverage, d.posting.known_gaps);
  d.scores.match_detail.removed_skills = arr(d.resume.match_detail.removed_skills);
  await store.saveChecked(env.DB, userId, resumeId, [], d.scores);
  return viewOf(d);
}
