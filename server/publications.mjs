const REFRESH_INTERVAL = 15_000;

// Older snapshots include portrait credits. Keep the original record intact.
export function parsePublication(data) {
  const artist = JSON.parse(data);
  if (artist.portrait) {
    const { id, src, alt } = artist.portrait;
    artist.portrait = { id, src, alt };
  }
  return artist;
}

export function createPublicationFeed(db, { sandbox = false } = {}) {
  const select = db.prepare('SELECT app_id,data FROM publications ORDER BY published_at DESC');
  const soldWorks = sandbox && db.prepare("SELECT application_id,work_id FROM art_sandbox_orders WHERE state='paid'");
  let artists = [];
  let refreshedAt = 0;
  let generation = 0;
  let pending;

  function refresh() {
    if (pending) return pending;
    const version = generation;
    pending = Promise.all([select.all(),soldWorks ? soldWorks.all() : []]).then(([rows,sales]) => {
      if (version !== generation) return;
      const sold=new Set(sales.map(row=>row.application_id+'/'+row.work_id));
      artists = rows.map(row => {
        const artist=parsePublication(row.data);
        if (sold.size) artist.works=artist.works.map(work=>sold.has(row.app_id+'/'+work.id)?
          {...work,availability:'sold',sandboxSale:true}:work);
        return artist;
      });
      refreshedAt = Date.now();
    }).finally(() => { pending = undefined; });
    return pending;
  }

  function read() {
    const age = Date.now() - refreshedAt;
    if (age >= REFRESH_INTERVAL) refresh().catch(() => {});
    return artists;
  }

  async function invalidate() {
    generation++;
    // A pause, sale or withdrawal makes the previous snapshot ineligible for further responses.
    artists = [];
    refreshedAt = 0;
    await pending?.catch(() => {});
    await refresh();
  }

  return { refresh, read, invalidate };
}
