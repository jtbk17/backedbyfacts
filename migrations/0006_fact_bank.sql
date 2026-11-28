-- Phase 1: structured facts, review status, versioning, soft delete.
-- Additive only (no table rebuilds). Existing facts become confirmed,
-- manual, version 1, so nothing changes for current users.

-- Roles: job title and company stored separately. Legacy rows keep the
-- combined "Title, Company" in `title` with org = NULL (split for display
-- only, never rewritten). `dates` stays the display text; start/end are
-- parsed from it ('YYYY-MM' or 'YYYY'; end NULL = present/unknown).
ALTER TABLE roles ADD COLUMN org TEXT;
ALTER TABLE roles ADD COLUMN start_date TEXT;
ALTER TABLE roles ADD COLUMN end_date TEXT;
ALTER TABLE roles ADD COLUMN org_unverified INTEGER NOT NULL DEFAULT 0;

ALTER TABLE facts ADD COLUMN type TEXT NOT NULL DEFAULT 'achievement';
ALTER TABLE facts ADD COLUMN context_org TEXT;                 -- only for facts not under a role
ALTER TABLE facts ADD COLUMN metrics TEXT NOT NULL DEFAULT '[]'; -- JSON [{value, unit, label}]
ALTER TABLE facts ADD COLUMN skills TEXT NOT NULL DEFAULT '[]';  -- JSON ["SEO", ...]
ALTER TABLE facts ADD COLUMN evidence_url TEXT;
ALTER TABLE facts ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE facts ADD COLUMN confidence TEXT NOT NULL DEFAULT 'confirmed';
ALTER TABLE facts ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE facts ADD COLUMN nudge_dismissed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE facts ADD COLUMN deleted_at TEXT;
ALTER TABLE facts ADD COLUMN created_at TEXT;
ALTER TABLE facts ADD COLUMN updated_at TEXT;

UPDATE facts SET type = CASE kind
  WHEN 'P' THEN 'project'
  WHEN 'C' THEN 'certification'
  WHEN 'G' THEN 'other'
  ELSE 'achievement' END;

CREATE INDEX idx_facts_live ON facts(user_id, deleted_at, confidence);
