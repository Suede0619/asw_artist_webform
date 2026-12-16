-- An approval belongs to the exact draft the curator reviewed. Keep earlier
-- confirmations when a later revision returns for review.
CREATE TABLE IF NOT EXISTS artist_approvals (
  app_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  accepted_at BIGINT NOT NULL,
  agreement TEXT,
  agreed_at BIGINT,
  ready_at BIGINT,
  published_at BIGINT,
  superseded_at BIGINT,
  PRIMARY KEY (app_id, revision)
);
CREATE UNIQUE INDEX IF NOT EXISTS artist_current_approval ON artist_approvals(app_id)
  WHERE superseded_at IS NULL;
CREATE TABLE IF NOT EXISTS artist_delistings (
  app_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  work_id TEXT NOT NULL,
  title TEXT NOT NULL,
  requested_at BIGINT NOT NULL,
  due_at BIGINT NOT NULL,
  removed_at BIGINT,
  PRIMARY KEY (app_id, work_id)
);
CREATE INDEX IF NOT EXISTS artist_delistings_due ON artist_delistings(due_at)
  WHERE removed_at IS NULL;
CREATE TABLE IF NOT EXISTS artist_direct_sales (
  app_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  work_id TEXT NOT NULL,
  title TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount>0),
  fee INTEGER NOT NULL CHECK(fee>=0 AND fee<=amount),
  reported_at BIGINT NOT NULL,
  PRIMARY KEY (app_id, work_id)
);
