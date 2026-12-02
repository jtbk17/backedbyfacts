-- Phase 4: cover letters, checked line by line like tailored resumes.
-- Spec: .kiro/specs/phase-4-cover-letters/

CREATE TABLE cover_letters (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  job_posting_id TEXT NOT NULL,
  resume_id TEXT,                          -- the tailored resume it was started from, if any
  tone TEXT NOT NULL CHECK (tone IN ('concise', 'warm', 'formal')),
  length TEXT NOT NULL CHECK (length IN ('short', 'standard')),
  greeting TEXT NOT NULL,                  -- "Dear Hiring Manager," or a name verified against the job ad; user-editable
  sourced_pct INTEGER,                     -- NULL = no claim lines
  created_at TEXT NOT NULL,
  last_validated_at TEXT NOT NULL
);
CREATE INDEX idx_cover_letters_user ON cover_letters(user_id, created_at);
CREATE INDEX idx_cover_letters_posting ON cover_letters(user_id, job_posting_id);

CREATE TABLE cover_letter_lines (
  id TEXT PRIMARY KEY,
  letter_id TEXT NOT NULL,
  user_id TEXT NOT NULL,                   -- for one-step ownership checks
  section TEXT NOT NULL,                   -- para:1 … para:4
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('claim', 'boilerplate')),
  text TEXT NOT NULL,
  original_text TEXT,
  fact_ids TEXT NOT NULL DEFAULT '[]',
  fact_versions TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('valid', 'flagged', 'user_override', 'stale')),
  flag_reason TEXT,
  flag_detail TEXT
);
CREATE INDEX idx_cover_letter_lines_letter ON cover_letter_lines(letter_id, seq);
