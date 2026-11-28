-- Email sign-in links + one account per email address.
--
-- Accounts are now found by (verified) email, so signing in with Google or
-- with an email link reaches the same account. Emails are stored lowercase.
UPDATE users SET email = lower(trim(email));
CREATE UNIQUE INDEX idx_users_email ON users(email);

-- Single-use sign-in links (only a SHA-256 hash of the token is stored).
CREATE TABLE login_links (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  ip_hash TEXT NOT NULL,          -- hashed requester IP, for rate limiting only
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,       -- created + 15 minutes
  used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_login_links_email ON login_links(email, created_at);
CREATE INDEX idx_login_links_ip ON login_links(ip_hash, created_at);
CREATE INDEX idx_login_links_created ON login_links(created_at);
