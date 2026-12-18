-- Each row records a published directory membership change, including an empty directory.
CREATE TABLE IF NOT EXISTS directory_rosters (
  directory TEXT NOT NULL,
  recorded_at BIGINT NOT NULL,
  venue_ids TEXT NOT NULL,
  PRIMARY KEY (directory, recorded_at)
);
