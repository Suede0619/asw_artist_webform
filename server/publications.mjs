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

// Production notes stay in the original submission, publication and image register.
const generationLabel = /\b(?:generative AI|AI[\s‐‑–-]+(?:generated|created|illustration|artwork|image|portrait)|(?:generated|created) (?:by|with|using) (?:generative )?AI)\b/i;
export function publicImageText(value, fallback) {
  return generationLabel.test(value) ? fallback : value;
}

export function publicArtist(data) {
  const artist = parsePublication(data);
  if (artist.portrait) artist.portrait.alt = publicImageText(artist.portrait.alt, artist.name);
  for (const work of artist.works || []) {
    for (const image of work.images || []) {
      image.alt = publicImageText(image.alt, work.title);
      image.credit = publicImageText(image.credit);
    }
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
        const artist=publicArtist(row.data);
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
