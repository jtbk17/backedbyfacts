-- Phase 2: saved job postings and tailored resumes, line by line, so every
-- line keeps its source facts and status (provenance), lines can go stale
-- when facts change, and export re-checks them. Additive only.

CREATE TABLE job_postings (
  id TEXT PRIMARY KEY,                    -- random, appears in URLs
  user_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  url TEXT,                               -- the link it was read from, if any
  raw_text TEXT NOT NULL,
  parsed TEXT NOT NULL DEFAULT '{}',      -- JSON parsed requirements
  known_gaps TEXT NOT NULL DEFAULT '[]',  -- JSON ["Google Analytics", ...]
  created_at TEXT NOT NULL
);
CREATE INDEX idx_postings_user ON job_postings(user_id, created_at);

CREATE TABLE tailored_resumes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  job_posting_id TEXT NOT NULL,
  template TEXT NOT NULL DEFAULT 'classic',
  match_score INTEGER,                    -- NULL = no requirements
  match_detail TEXT NOT NULL DEFAULT '{}',
  sourced_pct INTEGER,                    -- NULL = no claim lines
  skills TEXT NOT NULL DEFAULT '[]',      -- JSON [{group, items}] (checked against the skills list)
  coverage TEXT NOT NULL DEFAULT '[]',    -- JSON [{responsibility, fact_ids}] from the AI
  created_at TEXT NOT NULL,
  last_validated_at TEXT NOT NULL
);
CREATE INDEX idx_resumes_user ON tailored_resumes(user_id, created_at);
CREATE INDEX idx_resumes_posting ON tailored_resumes(job_posting_id);

CREATE TABLE resume_lines (
  id TEXT PRIMARY KEY,
  resume_id TEXT NOT NULL,
  user_id TEXT NOT NULL,                  -- for one-step ownership checks
  section TEXT NOT NULL,                  -- summary | role:R1 | projects | certifications
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('claim', 'heading', 'contact', 'boilerplate')),
  text TEXT NOT NULL,
  original_text TEXT,                     -- what the AI wrote, kept when the user edits
  fact_ids TEXT NOT NULL DEFAULT '[]',
  fact_versions TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('valid', 'flagged', 'user_override', 'stale')),
  flag_reason TEXT,
  flag_detail TEXT
);
CREATE INDEX idx_lines_resume ON resume_lines(resume_id, section, seq);

-- "Report this line" (wrong_content feedback) points at the line and its facts.
ALTER TABLE feedback ADD COLUMN resume_line_id TEXT;
ALTER TABLE feedback ADD COLUMN fact_ids TEXT;
