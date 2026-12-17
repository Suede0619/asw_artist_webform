-- One row per new checkout. Absence means a legacy destination charge.
CREATE TABLE IF NOT EXISTS art_settlements (
  order_id TEXT PRIMARY KEY REFERENCES art_sandbox_orders(id) ON DELETE CASCADE,
  tax INTEGER CHECK(tax >= 0),
  charge_id TEXT UNIQUE,
  processing_fee INTEGER CHECK(processing_fee >= 0),
  artist_credit INTEGER CHECK(artist_credit > 0),
  attempted_at BIGINT,
  transfer_id TEXT UNIQUE,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS art_settlements_pending ON art_settlements(updated_at)
  WHERE transfer_id IS NULL AND tax IS NOT NULL;
