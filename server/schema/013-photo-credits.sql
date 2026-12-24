-- Private register. Image path is the stable catalog URL or the upload's canonical
-- media path. A supplying institution, copyright owner or artist need not be the photographer.
CREATE TABLE IF NOT EXISTS photo_credits (
  image TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  credit TEXT NOT NULL CHECK(length(trim(credit))>0),
  status TEXT NOT NULL CHECK(status IN ('photographer','artwork','rights_holder','courtesy','source','generated','supplied','embedded')),
  photographer TEXT,
  source TEXT,
  original_url TEXT,
  license TEXT,
  license_url TEXT,
  embedded TEXT,
  asset_id TEXT UNIQUE REFERENCES assets(id) ON DELETE CASCADE,
  CHECK(status <> 'photographer' OR length(trim(coalesce(photographer,'')))>0)
);
