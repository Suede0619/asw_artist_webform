-- A single artist may owe several commissions below Stripe's USD minimum.
-- One permanent membership per sale prevents inclusion in two checkouts.
CREATE TABLE IF NOT EXISTS artist_commission_payments (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK(amount>0),
  attempt TEXT NOT NULL UNIQUE,
  checkout_id TEXT UNIQUE,
  created_at BIGINT NOT NULL,
  paid_at BIGINT,
  UNIQUE(app_id,id)
);
CREATE TABLE IF NOT EXISTS artist_commission_items (
  app_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  PRIMARY KEY(app_id,work_id),
  FOREIGN KEY(app_id,work_id) REFERENCES artist_direct_sales(app_id,work_id) ON DELETE CASCADE,
  FOREIGN KEY(app_id,payment_id) REFERENCES artist_commission_payments(app_id,id) ON DELETE CASCADE
);
