// The store serializes this startup transaction across instances. Requests only
// use the restored in-memory history, so traffic cannot change the rotation.
export function reconcileDirectoryRosters(db, rosters, now = Date.now()) {
  return db.transaction(async () => {
    const history = Object.fromEntries(Object.keys(rosters).map(key => [key, []]));
    const rows = await db.prepare(
      'SELECT directory, recorded_at, venue_ids FROM directory_rosters ORDER BY directory, recorded_at'
    ).all();
    for (const row of rows) {
      if (Object.hasOwn(history, row.directory)) {
        history[row.directory].push({ at: row.recorded_at, ids: JSON.parse(row.venue_ids) });
      }
    }
    const append = db.prepare('INSERT INTO directory_rosters(directory, recorded_at, venue_ids) VALUES(?, ?, ?)');
    for (const [key, venues] of Object.entries(rosters)) {
      const ids = [...new Set(venues)].sort();
      const previous = history[key].at(-1);
      if (previous && previous.ids.length === ids.length && ids.every((id, i) => id === previous.ids[i])) continue;
      // Preserve ordering even if two releases share a timestamp.
      const at = previous ? Math.max(now, previous.at + 1) : now;
      await append.run(key, at, JSON.stringify(ids));
      history[key].push({ at, ids });
    }
    return history;
  });
}
