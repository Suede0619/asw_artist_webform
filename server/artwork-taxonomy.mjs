import { artworkClassification } from '../shared/artwork-taxonomy.mjs';

// Called in the same transaction as the approved snapshot. Rebuild from that snapshot
// alone so removing a work also removes its associations, even during a pending edit.
export async function syncArtworkTaxonomy(db, appId, revision, works) {
  const categories = [], tags = [];
  for (const work of works) {
    const selected = artworkClassification(work);
    for (const category of selected.categories) categories.push([appId, work.id, revision, category]);
    for (const tag of selected.tags) tags.push([appId, work.id, revision, tag]);
  }
  await db.prepare('DELETE FROM artwork_category_assignments WHERE app_id=?').run(appId);
  await db.prepare('DELETE FROM artwork_tag_assignments WHERE app_id=?').run(appId);
  // Batch writes to avoid a hosted database round trip per tag.
  if (categories.length) {
    await db.prepare('INSERT INTO artwork_category_assignments(app_id,work_id,revision,category) VALUES ' +
      categories.map(() => '(?,?,?,?)').join(',')).run(...categories.flat());
  }
  // Keep parameter counts bounded for both databases, even with long tag lists.
  for (let start = 0; start < tags.length; start += 500) {
    const batch = tags.slice(start, start + 500);
    const names = [...new Set(batch.map(row => row[3]))];
    await db.prepare('INSERT INTO artwork_tags(tag) VALUES ' +
      names.map(() => '(?)').join(',') + ' ON CONFLICT(tag) DO NOTHING').run(...names);
    await db.prepare('INSERT INTO artwork_tag_assignments(app_id,work_id,revision,tag) VALUES ' +
      batch.map(() => '(?,?,?,?)').join(',')).run(...batch.flat());
  }
}

export async function suggestTags(db, query) {
  const pattern = '%' + query.replace(/[!%_]/g, '!$&') + '%';
  const matches = await db.prepare(`SELECT tag FROM artwork_tags t
    WHERE t.tag LIKE ? ESCAPE '!' AND (t.position IS NOT NULL OR EXISTS (
      SELECT 1 FROM artwork_tag_assignments a
      JOIN publications p ON p.app_id=a.app_id AND p.revision=a.revision
      WHERE a.tag=t.tag))
    ORDER BY CASE WHEN t.position IS NULL THEN 1 ELSE 0 END, t.position, t.tag LIMIT 48`).all(pattern);
  return matches.map(row => row.tag);
}
