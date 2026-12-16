CREATE TABLE IF NOT EXISTS artist_accounts (
  app_id TEXT PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  verified_at BIGINT,
  last_login_at BIGINT,
  login_count INTEGER NOT NULL DEFAULT 0
);
