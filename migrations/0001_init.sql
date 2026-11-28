-- Resume Tailor schema. Every user-data table is keyed by (user_id, id) and
-- every query in src/db.js filters by user_id.

CREATE TABLE users (
  id TEXT PRIMARY KEY,            -- Google "sub" (or "dev:<email>" locally)
  email TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,    -- sha256 of the cookie value; raw token never stored
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE profiles (
  user_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  contact TEXT NOT NULL
);

CREATE TABLE roles (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,               -- R1, R2, ...
  seq INTEGER NOT NULL,
  title TEXT NOT NULL,
  dates TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);

CREATE TABLE education (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,               -- E1, E2, ...
  seq INTEGER NOT NULL,
  text TEXT NOT NULL,
  dates TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);

CREATE TABLE facts (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,               -- F1, F2, ...
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,             -- role id | P | C | G
  text TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX idx_facts_kind ON facts(user_id, kind);

CREATE TABLE skills (
  user_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  skill TEXT NOT NULL,
  PRIMARY KEY (user_id, skill)
);

CREATE TABLE usage (              -- per-user daily AI call counters
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,              -- YYYY-MM-DD (UTC)
  kind TEXT NOT NULL,             -- 'tailor' | 'ai'
  count INTEGER NOT NULL,
  PRIMARY KEY (user_id, day, kind)
);
