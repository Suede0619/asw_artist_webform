CREATE TABLE IF NOT EXISTS visit_preferences (
  owner_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS visit_media (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS visit_works (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  body TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('private','public','sale')),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS visit_works_owner ON visit_works(owner_id, updated_at);
CREATE INDEX IF NOT EXISTS visit_works_visibility ON visit_works(visibility, updated_at);
CREATE TABLE IF NOT EXISTS visit_work_media (
  work_id TEXT NOT NULL REFERENCES visit_works(id) ON DELETE CASCADE,
  media_id TEXT NOT NULL REFERENCES visit_media(id),
  PRIMARY KEY(work_id,media_id)
);
CREATE INDEX IF NOT EXISTS visit_work_media_asset ON visit_work_media(media_id);

CREATE TABLE IF NOT EXISTS visit_offers (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES visit_works(id),
  buyer_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open','countered','agreed','paid','complete','declined','withdrawn')),
  turn_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  payment_url TEXT,
  started_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS visit_offers_buyer ON visit_offers(buyer_id, updated_at);
CREATE INDEX IF NOT EXISTS visit_offers_seller ON visit_offers(seller_id, updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS visit_offers_active_buyer ON visit_offers(work_id, buyer_id)
  WHERE state IN ('open','countered','agreed','paid');
CREATE UNIQUE INDEX IF NOT EXISTS visit_offers_sale_hold ON visit_offers(work_id)
  WHERE state IN ('agreed','paid');

CREATE TABLE IF NOT EXISTS visit_offer_messages (
  id TEXT PRIMARY KEY,
  offer_id TEXT NOT NULL REFERENCES visit_offers(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS visit_offer_messages_thread ON visit_offer_messages(offer_id,created_at);

CREATE TABLE IF NOT EXISTS visit_studios (
  owner_id TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  updated_at BIGINT NOT NULL
);
