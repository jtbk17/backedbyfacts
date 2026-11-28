-- Privacy: track last activity so inactive accounts can be deleted
-- automatically (see src/cleanup.js), and index for expiry cleanup.
ALTER TABLE users ADD COLUMN last_seen_at TEXT;
UPDATE users SET last_seen_at = created_at WHERE last_seen_at IS NULL;
CREATE INDEX idx_users_last_seen ON users(last_seen_at);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);
CREATE INDEX idx_usage_day ON usage(day);
