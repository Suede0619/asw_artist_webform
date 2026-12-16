-- Rehearsal only. No addresses are bundled with the application.
CREATE TABLE IF NOT EXISTS artist_test_invites (
  email TEXT PRIMARY KEY,
  batch TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
