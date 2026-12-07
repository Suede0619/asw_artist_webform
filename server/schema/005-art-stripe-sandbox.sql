CREATE TABLE IF NOT EXISTS art_seller_accounts (
  application_id TEXT PRIMARY KEY REFERENCES applications(id),
  visitor_id TEXT NOT NULL UNIQUE,
  stripe_account TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS art_sandbox_orders (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id),
  work_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  seller_account TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount>0),
  fee INTEGER NOT NULL CHECK(fee>=0 AND fee<=amount),
  title TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('reserved','paid','expired')),
  checkout_id TEXT UNIQUE,
  created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS art_sandbox_one_order ON art_sandbox_orders(application_id,work_id)
  WHERE state IN ('reserved','paid');
CREATE INDEX IF NOT EXISTS art_sandbox_buyer ON art_sandbox_orders(buyer_id,created_at);
