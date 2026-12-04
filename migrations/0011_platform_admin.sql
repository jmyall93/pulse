-- Apply before enabling the platform console. Additive; no existing data is deleted.
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'demo',
  seat_limit INTEGER NOT NULL CHECK (seat_limit BETWEEN 1 AND 1000000),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO companies(id,name,seat_limit)
SELECT company_id, CASE WHEN company_id='pulse-demo' THEN 'PULSE Demo' ELSE company_id END, MAX(25,COUNT(*))
FROM users WHERE company_id IS NOT NULL AND company_id<>'' AND company_id<>'pulse-admin' GROUP BY company_id;
INSERT OR IGNORE INTO companies(id,name,seat_limit) VALUES('pulse-demo','PULSE Demo',25);
ALTER TABLE users ADD COLUMN disabled_at TEXT;
CREATE INDEX IF NOT EXISTS idx_users_company_active ON users(company_id,disabled_at,role);
CREATE TABLE IF NOT EXISTS platform_admin_sessions (
  token_hash TEXT PRIMARY KEY,
  credential_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_platform_admin_session_expiry ON platform_admin_sessions(expires_at);
CREATE TABLE IF NOT EXISTS platform_admin_login_attempts (
  key TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_platform_admin_attempt_expiry ON platform_admin_login_attempts(expires_at);
CREATE TABLE IF NOT EXISTS platform_admin_audit (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_platform_admin_company_audit ON platform_admin_audit(company_id,created_at);

-- The operator pins the existing demo owner's user ID after applying the migration.
-- No bootstrap owner is inferred, and the password is never seeded by this file.
CREATE TABLE IF NOT EXISTS platform_admin_config (
  id INTEGER PRIMARY KEY CHECK (id=1),
  owner_user_id TEXT NOT NULL,
  salt TEXT,
  password_hash TEXT,
  initialized_at TEXT,
  CHECK ((salt IS NULL) = (password_hash IS NULL))
);
