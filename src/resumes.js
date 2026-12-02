// Saved job postings, tailored resumes and their lines (Phase 2b, R15).
// Every query is scoped by user_id; another user's id behaves exactly like a
// missing one (AT-X.1).

const nowIso = () => new Date().toISOString();
const newId = () => crypto.randomUUID();
const parse = (s, fallback) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };
const arr = (v) => (Array.isArray(v) ? v : []);

export const TEMPLATES = ["classic", "compact"];

function postingView(r) {
  return {
    id: r.id, title: r.title, company: r.company, url: r.url || "",
    raw_text: r.raw_text, parsed: parse(r.parsed, {}), known_gaps: parse(r.known_gaps, []),
    created_at: r.created_at,
  };
}

export function lineView(r) {
  return {
    id: r.id, section: r.section, seq: r.seq, kind: r.kind, text: r.text,
    original_text: r.original_text ?? null,
    fact_ids: parse(r.fact_ids, []), fact_versions: parse(r.fact_versions, []),
    status: r.status, flag_reason: r.flag_reason ?? null, flag_detail: r.flag_detail ?? null,
  };
}

function resumeView(r) {
  return {
    id: r.id, job_posting_id: r.job_posting_id, template: r.template,
    match_score: r.match_score ?? null, match_detail: parse(r.match_detail, {}),
    sourced_pct: r.sourced_pct ?? null, skills: parse(r.skills, []), coverage: parse(r.coverage, []),
    created_at: r.created_at, last_validated_at: r.last_validated_at,
  };
}

export function insertPostingStmt(db, userId, p) {
  const id = p.id || newId();
  return {
    id,
    stmt: db.prepare(`INSERT INTO job_postings (id, user_id, title, company, url, raw_text, parsed, known_gaps, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, userId, p.title || "", p.company || "", p.url || null,
      p.raw_text, JSON.stringify(p.parsed || {}), JSON.stringify(arr(p.known_gaps)), p.created_at || nowIso()),
  };
}

export async function getPosting(db, userId, id) {
  const r = await db.prepare("SELECT * FROM job_postings WHERE id = ? AND user_id = ?").bind(String(id), userId).first();
  return r ? postingView(r) : null;
}

export async function setKnownGaps(db, userId, id, gaps) {
  await db.prepare("UPDATE job_postings SET known_gaps = ? WHERE id = ? AND user_id = ?").bind(JSON.stringify(arr(gaps)), id, userId).run();
}

function lineStmt(db, userId, resumeId, l, seq) {
  return db.prepare(`INSERT INTO resume_lines (id, resume_id, user_id, section, seq, kind, text, original_text, fact_ids, fact_versions, status, flag_reason, flag_detail)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(l.id || newId(), resumeId, userId, l.section, seq, l.kind, l.text,
    l.original_text ?? null, JSON.stringify(arr(l.fact_ids)), JSON.stringify(arr(l.fact_versions)),
    l.status, l.flag_reason ?? null, l.flag_detail ?? null);
}

/** Statements that save a resume with its lines. `posting` may be a new posting's insert statement. */
export function insertResumeStmts(db, userId, r, extra = []) {
  const id = r.id || newId();
  const at = nowIso();
  const stmts = [...extra,
    db.prepare(`INSERT INTO tailored_resumes (id, user_id, job_posting_id, template, match_score, match_detail, sourced_pct, skills, coverage, created_at, last_validated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, userId, r.job_posting_id, TEMPLATES.includes(r.template) ? r.template : "classic",
      r.match_score ?? null, JSON.stringify(r.match_detail || {}), r.sourced_pct ?? null,
      JSON.stringify(arr(r.skills)), JSON.stringify(arr(r.coverage)), at, at),
    ...arr(r.lines).map((l, i) => lineStmt(db, userId, id, l, i + 1)),
  ];
  return { id, stmts };
}

/** A resume with its posting and lines, or null (missing or another user's). */
export async function getResume(db, userId, id) {
  const r = await db.prepare("SELECT * FROM tailored_resumes WHERE id = ? AND user_id = ?").bind(String(id), userId).first();
  if (!r) return null;
  const [posting, lines] = await Promise.all([
    getPosting(db, userId, r.job_posting_id),
    db.prepare("SELECT * FROM resume_lines WHERE resume_id = ? AND user_id = ? ORDER BY seq").bind(r.id, userId).all(),
  ]);
  return { resume: resumeView(r), posting, lines: lines.results.map(lineView) };
}

export async function listResumes(db, userId) {
  const { results } = await db.prepare(`SELECT r.id, r.job_posting_id, r.match_score, r.sourced_pct, r.created_at, p.title, p.company
    FROM tailored_resumes r JOIN job_postings p ON p.id = r.job_posting_id AND p.user_id = r.user_id
    WHERE r.user_id = ? ORDER BY r.created_at DESC`).bind(userId).all();
  return results.map((x) => ({
    id: x.id, job_posting_id: x.job_posting_id, title: x.title, company: x.company,
    match_score: x.match_score ?? null, sourced_pct: x.sourced_pct ?? null, created_at: x.created_at,
  }));
}

/** Save new statuses/texts for lines, and the resume's scores. Only this user's rows change. */
export async function saveChecked(db, userId, resumeId, lines, { match_score, match_detail, sourced_pct }) {
  const stmts = arr(lines).map((l) => db.prepare(`UPDATE resume_lines SET text = ?, original_text = ?, fact_ids = ?, fact_versions = ?, kind = ?, status = ?, flag_reason = ?, flag_detail = ?
    WHERE id = ? AND resume_id = ? AND user_id = ?`).bind(l.text, l.original_text ?? null, JSON.stringify(arr(l.fact_ids)),
    JSON.stringify(arr(l.fact_versions)), l.kind, l.status, l.flag_reason ?? null, l.flag_detail ?? null, l.id, resumeId, userId));
  stmts.push(db.prepare("UPDATE tailored_resumes SET match_score = ?, match_detail = ?, sourced_pct = ?, last_validated_at = ? WHERE id = ? AND user_id = ?")
    .bind(match_score ?? null, JSON.stringify(match_detail || {}), sourced_pct ?? null, nowIso(), resumeId, userId));
  await db.batch(stmts);
}

export async function deleteLine(db, userId, resumeId, lineId) {
  const r = await db.prepare("DELETE FROM resume_lines WHERE id = ? AND resume_id = ? AND user_id = ?").bind(String(lineId), String(resumeId), userId).run();
  return r.meta.changes > 0;
}

export async function deleteResume(db, userId, id) {
  const r = await db.prepare("SELECT id FROM tailored_resumes WHERE id = ? AND user_id = ?").bind(String(id), userId).first();
  if (!r) return false;
  await db.batch([
    db.prepare("DELETE FROM resume_lines WHERE resume_id = ? AND user_id = ?").bind(r.id, userId),
    db.prepare("DELETE FROM tailored_resumes WHERE id = ? AND user_id = ?").bind(r.id, userId),
    db.prepare("UPDATE applications SET resume_id = NULL WHERE resume_id = ? AND user_id = ?").bind(r.id, userId),
  ]);
  return true;
}

/** Deleting a posting deletes its resumes and their lines (R15.2). */
export async function deletePosting(db, userId, id) {
  const p = await db.prepare("SELECT id FROM job_postings WHERE id = ? AND user_id = ?").bind(String(id), userId).first();
  if (!p) return false;
  await db.batch([
    db.prepare("DELETE FROM resume_lines WHERE user_id = ? AND resume_id IN (SELECT id FROM tailored_resumes WHERE job_posting_id = ? AND user_id = ?)").bind(userId, p.id, userId),
    db.prepare("DELETE FROM tailored_resumes WHERE job_posting_id = ? AND user_id = ?").bind(p.id, userId),
    db.prepare("DELETE FROM cover_letter_lines WHERE user_id = ? AND letter_id IN (SELECT id FROM cover_letters WHERE job_posting_id = ? AND user_id = ?)").bind(userId, p.id, userId),
    db.prepare("DELETE FROM cover_letters WHERE job_posting_id = ? AND user_id = ?").bind(p.id, userId),
    db.prepare("DELETE FROM job_postings WHERE id = ? AND user_id = ?").bind(p.id, userId),
    // The tracker card stays (its history matters) but is unlinked.
    db.prepare("UPDATE applications SET job_posting_id = NULL, resume_id = NULL, cover_letter_id = NULL WHERE job_posting_id = ? AND user_id = ?").bind(p.id, userId),
  ]);
  return true;
}

/** For "Download my data" (AT-X.2). */
export async function exportResumes(db, userId) {
  const [postings, resumes, lines] = await Promise.all([
    db.prepare("SELECT * FROM job_postings WHERE user_id = ? ORDER BY created_at").bind(userId).all(),
    db.prepare("SELECT * FROM tailored_resumes WHERE user_id = ? ORDER BY created_at").bind(userId).all(),
    db.prepare("SELECT * FROM resume_lines WHERE user_id = ? ORDER BY resume_id, seq").bind(userId).all(),
  ]);
  const byResume = new Map();
  for (const l of lines.results) byResume.set(l.resume_id, [...(byResume.get(l.resume_id) || []), lineView(l)]);
  return {
    jobPostings: postings.results.map(postingView),
    tailoredResumes: resumes.results.map((r) => ({ ...resumeView(r), lines: byResume.get(r.id) || [] })),
  };
}

/** Add one line at the end of the resume (it's shown in its section, ordered by seq). */
export async function insertLine(db, userId, resumeId, line) {
  const r = await db.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM resume_lines WHERE resume_id = ? AND user_id = ?").bind(resumeId, userId).first();
  await lineStmt(db, userId, resumeId, line, (r ? r.m : 0) + 1).run();
}

/** New order for some lines: each gets the matching seq. */
export async function setSeqs(db, userId, resumeId, pairs) {
  await db.batch(pairs.map(([id, seq]) => db.prepare("UPDATE resume_lines SET seq = ? WHERE id = ? AND resume_id = ? AND user_id = ?").bind(seq, id, resumeId, userId)));
}

export async function setSkills(db, userId, resumeId, groups) {
  await db.prepare("UPDATE tailored_resumes SET skills = ? WHERE id = ? AND user_id = ?").bind(JSON.stringify(arr(groups)), resumeId, userId).run();
}

// ---------------------------------------------------------------- cover letters (Phase 4)
// Same shape and rules as resumes: every query scoped by user_id.

function letterView(r) {
  return {
    id: r.id, job_posting_id: r.job_posting_id, resume_id: r.resume_id ?? null,
    tone: r.tone, length: r.length, greeting: r.greeting, sourced_pct: r.sourced_pct ?? null,
    created_at: r.created_at, last_validated_at: r.last_validated_at,
  };
}
function letterLineView(r) {
  return { ...lineView(r) };
}

export function insertLetterStmts(db, userId, l) {
  const id = newId();
  const at = nowIso();
  return {
    id,
    stmts: [
      db.prepare(`INSERT INTO cover_letters (id, user_id, job_posting_id, resume_id, tone, length, greeting, sourced_pct, created_at, last_validated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, userId, l.job_posting_id, l.resume_id ?? null, l.tone, l.length, l.greeting, l.sourced_pct ?? null, at, at),
      ...arr(l.lines).map((x, i) => db.prepare(`INSERT INTO cover_letter_lines (id, letter_id, user_id, section, seq, kind, text, original_text, fact_ids, fact_versions, status, flag_reason, flag_detail)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(x.id || newId(), id, userId, x.section, i + 1, x.kind, x.text, x.original_text ?? null,
        JSON.stringify(arr(x.fact_ids)), JSON.stringify(arr(x.fact_versions)), x.status, x.flag_reason ?? null, x.flag_detail ?? null)),
    ],
  };
}

export async function getLetter(db, userId, id) {
  const r = await db.prepare("SELECT * FROM cover_letters WHERE id = ? AND user_id = ?").bind(String(id), userId).first();
  if (!r) return null;
  const [posting, lines] = await Promise.all([
    getPosting(db, userId, r.job_posting_id),
    db.prepare("SELECT * FROM cover_letter_lines WHERE letter_id = ? AND user_id = ? ORDER BY seq").bind(r.id, userId).all(),
  ]);
  return { letter: letterView(r), posting, lines: lines.results.map(letterLineView) };
}

export async function saveLetterChecked(db, userId, letterId, lines, sourced_pct) {
  const stmts = arr(lines).map((l) => db.prepare(`UPDATE cover_letter_lines SET text = ?, original_text = ?, fact_ids = ?, fact_versions = ?, kind = ?, status = ?, flag_reason = ?, flag_detail = ?
    WHERE id = ? AND letter_id = ? AND user_id = ?`).bind(l.text, l.original_text ?? null, JSON.stringify(arr(l.fact_ids)),
    JSON.stringify(arr(l.fact_versions)), l.kind, l.status, l.flag_reason ?? null, l.flag_detail ?? null, l.id, letterId, userId));
  stmts.push(db.prepare("UPDATE cover_letters SET sourced_pct = ?, last_validated_at = ? WHERE id = ? AND user_id = ?").bind(sourced_pct ?? null, nowIso(), letterId, userId));
  await db.batch(stmts);
}

export async function setGreeting(db, userId, letterId, greeting) {
  const r = await db.prepare("UPDATE cover_letters SET greeting = ? WHERE id = ? AND user_id = ?").bind(greeting, String(letterId), userId).run();
  return r.meta.changes > 0;
}

export async function deleteLetterLine(db, userId, letterId, lineId) {
  const r = await db.prepare("DELETE FROM cover_letter_lines WHERE id = ? AND letter_id = ? AND user_id = ?").bind(String(lineId), String(letterId), userId).run();
  return r.meta.changes > 0;
}

export async function deleteLetter(db, userId, id) {
  const r = await db.prepare("SELECT id FROM cover_letters WHERE id = ? AND user_id = ?").bind(String(id), userId).first();
  if (!r) return false;
  await db.batch([
    db.prepare("DELETE FROM cover_letter_lines WHERE letter_id = ? AND user_id = ?").bind(r.id, userId),
    db.prepare("DELETE FROM cover_letters WHERE id = ? AND user_id = ?").bind(r.id, userId),
    db.prepare("UPDATE applications SET cover_letter_id = NULL WHERE cover_letter_id = ? AND user_id = ?").bind(r.id, userId),
  ]);
  return true;
}

/** For "Download my data". */
export async function exportCoverLetters(db, userId) {
  const [letters, lines] = await Promise.all([
    db.prepare("SELECT * FROM cover_letters WHERE user_id = ? ORDER BY created_at").bind(userId).all(),
    db.prepare("SELECT * FROM cover_letter_lines WHERE user_id = ? ORDER BY letter_id, seq").bind(userId).all(),
  ]);
  const byLetter = new Map();
  for (const l of lines.results) byLetter.set(l.letter_id, [...(byLetter.get(l.letter_id) || []), letterLineView(l)]);
  return letters.results.map((r) => ({ ...letterView(r), lines: byLetter.get(r.id) || [] }));
}
