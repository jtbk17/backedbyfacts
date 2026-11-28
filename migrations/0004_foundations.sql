-- Phase 0 — Foundations and guardrails.

-- Accounts: verification flag, admin flag, plan (for future paid tiers).
ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'free';
-- Every existing account signed in via Google (verified email) or an email link.
UPDATE users SET email_verified = 1;

-- Resume header fields (profiles.name is the full name; profiles.contact is the legacy fallback).
ALTER TABLE profiles ADD COLUMN phone TEXT;
ALTER TABLE profiles ADD COLUMN location TEXT;
ALTER TABLE profiles ADD COLUMN linkedin_url TEXT;
ALTER TABLE profiles ADD COLUMN portfolio_url TEXT;

-- Admin-editable settings (take effect without a deploy).
CREATE TABLE app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,          -- JSON
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

-- Product / analytics events. Properties hold ids, counts and enums only.
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,                 -- NULL when signed out or anonymised
  name TEXT NOT NULL,
  properties TEXT NOT NULL,     -- JSON
  created_at TEXT NOT NULL
);
CREATE INDEX idx_events_name_time ON events(name, created_at);
CREATE INDEX idx_events_user ON events(user_id);

-- Exact rolling-window rate limiting for AI endpoints: one row per request.
CREATE TABLE ai_requests (
  key TEXT NOT NULL,            -- "u:<userId>" or "ip:<hash>"
  at INTEGER NOT NULL           -- epoch milliseconds
);
CREATE INDEX idx_ai_requests_key_at ON ai_requests(key, at);

-- Once-per-day alert de-duplication.
CREATE TABLE alerts_sent (
  kind TEXT NOT NULL,
  day TEXT NOT NULL,            -- YYYY-MM-DD (UTC)
  sent_at TEXT NOT NULL,
  PRIMARY KEY (kind, day)
);

-- Feedback (minimal in Phase 0; the full hub is Phase 5).
CREATE TABLE feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('bug', 'feature_request', 'wrong_content', 'other')),
  message TEXT NOT NULL,
  page_url TEXT,
  user_agent TEXT,
  ip_hash TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_feedback_created ON feedback(created_at);
CREATE INDEX idx_feedback_ip ON feedback(ip_hash, created_at);
