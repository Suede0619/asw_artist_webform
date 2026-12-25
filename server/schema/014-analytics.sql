-- Consent-only catalog activity. No join to an account, submission session or contact.
CREATE TABLE IF NOT EXISTS analytics_events (
  event_key TEXT PRIMARY KEY,
  occurred_at BIGINT NOT NULL,
  metric_day TEXT NOT NULL,
  metric_hour INTEGER NOT NULL,
  session_key TEXT NOT NULL,
  visitor_key TEXT,
  action TEXT NOT NULL,
  page TEXT NOT NULL,
  object_path TEXT,
  city TEXT,
  source TEXT,
  device TEXT,
  channel TEXT,
  origin TEXT,
  country TEXT,
  region TEXT
);
CREATE INDEX IF NOT EXISTS analytics_period ON analytics_events (occurred_at, event_key);
CREATE INDEX IF NOT EXISTS analytics_listing ON analytics_events (object_path, occurred_at);
