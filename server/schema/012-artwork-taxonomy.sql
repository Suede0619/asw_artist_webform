-- The editable draft and prior revisions remain private in applications and versions.
-- Only the currently published works are indexed here.
CREATE TABLE IF NOT EXISTS artwork_categories (
  slug TEXT PRIMARY KEY, label TEXT NOT NULL UNIQUE, position INTEGER NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS artwork_tags (
  tag TEXT PRIMARY KEY, position INTEGER UNIQUE,
  CHECK(length(tag) BETWEEN 1 AND 48 AND tag=trim(tag))
);
CREATE TABLE IF NOT EXISTS artwork_category_assignments (
  app_id TEXT NOT NULL REFERENCES publications(app_id) ON DELETE CASCADE,
  work_id TEXT NOT NULL, revision INTEGER NOT NULL,
  category TEXT NOT NULL REFERENCES artwork_categories(slug),
  PRIMARY KEY (app_id, work_id, category)
);
CREATE INDEX IF NOT EXISTS artwork_by_category ON artwork_category_assignments(category, app_id, work_id);
CREATE TABLE IF NOT EXISTS artwork_tag_assignments (
  app_id TEXT NOT NULL REFERENCES publications(app_id) ON DELETE CASCADE,
  work_id TEXT NOT NULL, revision INTEGER NOT NULL,
  tag TEXT NOT NULL REFERENCES artwork_tags(tag),
  PRIMARY KEY (app_id, work_id, tag)
);
CREATE INDEX IF NOT EXISTS artwork_by_tag ON artwork_tag_assignments(tag, app_id, work_id);

INSERT INTO artwork_categories(slug,label,position) VALUES
  ('landscape','Landscape',1), ('abstraction','Abstraction',2), ('ceramics','Ceramics',3),
  ('portraits','Portraits',4), ('sculpture','Sculpture',5), ('still-life','Still Life',6),
  ('photography','Photography',7), ('textiles','Textiles',8), ('jewelry','Jewelry',9)
ON CONFLICT(slug) DO NOTHING;
-- Custom tags have no position. A custom tag is suggested only while in use on a published work.
INSERT INTO artwork_tags(tag,position) VALUES
  ('blue',1), ('red',2), ('green',3), ('day',4), ('night',5),
  ('animal',6), ('person',7), ('wood-fired',8), ('glazed',9), ('sagebrush',10),
  ('mesa',11), ('sky',12), ('wood',13), ('stone',14), ('metal',15),
  ('acrylic',16), ('oil',17), ('chalk',18), ('watercolor',19), ('clay',20)
ON CONFLICT(tag) DO NOTHING;
