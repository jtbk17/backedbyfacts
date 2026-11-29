-- Phase 3: job tracker and outcome capture. Additive only.

CREATE TABLE applications (
  id TEXT PRIMARY KEY,                     -- random
  user_id TEXT NOT NULL,
  job_posting_id TEXT,                     -- NULL for hand-added without a job ad, or after the posting is deleted
  resume_id TEXT,                          -- latest resume downloaded for this job
  cover_letter_id TEXT,                    -- Phase 4
  title TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  url TEXT,
  status TEXT NOT NULL DEFAULT 'saved' CHECK (status IN ('saved', 'applied', 'interviewing', 'offer', 'rejected', 'withdrawn')),
  applied_at TEXT,                         -- set the first time it becomes applied; never moved
  status_updated_at TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  outcome TEXT CHECK (outcome IN ('interview', 'no_response', 'rejected')),
  outcome_prompt_sent_at TEXT,
  prompt_dismissed_at TEXT,
  followup_dismissed_at TEXT,
  source TEXT NOT NULL DEFAULT 'export' CHECK (source IN ('export', 'manual')),
  created_at TEXT NOT NULL
);
-- One application per job posting, enforced by the database itself.
CREATE UNIQUE INDEX idx_app_posting ON applications(user_id, job_posting_id) WHERE job_posting_id IS NOT NULL;
CREATE INDEX idx_app_user ON applications(user_id, status);
CREATE INDEX idx_app_due ON applications(status, applied_at, outcome_prompt_sent_at);

-- Single-use outcome answer links and unsubscribe links. Only a hash is stored.
CREATE TABLE email_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('outcome', 'unsubscribe')),
  application_id TEXT,
  expires_at TEXT,                         -- NULL = never (unsubscribe)
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_email_tokens_user ON email_tokens(user_id);

ALTER TABLE users ADD COLUMN email_reminders INTEGER NOT NULL DEFAULT 1;
