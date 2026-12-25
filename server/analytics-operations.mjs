import { catalogMarket } from '../shared/intake.mjs';

// Snapshot the public roster. A draft, guessed URL, or patron-supplied title
// cannot add a listing to the report or authorize an artist to see it.
export function roster(publications, venues = [], paid = new Set()) {
  const items = new Map(), profiles = new Map(), works = new Map();
  const inventory = { artists:0, works:0, available:0, sold:0, priced:0 };
  const insert = (path,title,type,city,more={}) => {
    const item = { path,title,type,city, ...more, saved:0,passed:0,routed:0,stops:0,
      inquiries:0,orders:0,gross:0,commission:0,tax:null,processingFee:null,artistCredit:null,transferred:null,
      reported:0,reportedGross:null,reportedCommission:null };
    items.set(path,item);
    return item;
  };
  for (const {app_id,slug,data} of publications) {
    const artist = JSON.parse(data);
    const city = artist.market || catalogMarket(artist.city);
    if (!['taos','santa-fe'].includes(city) || !/^[a-z0-9-]+$/.test(slug)) continue;
    const path = '/'+city+'/artists/'+slug;
    profiles.set(app_id, insert(path,artist.name,'Artist',city));
    inventory.artists++;
    for (const work of artist.works || []) {
      if (!/^[a-z0-9-]+$/.test(work.id)) continue;
      const key = app_id+':'+work.id;
      const sold = work.availability==='sold' || paid.has(key);
      const price = work.price?.currency==='USD' ? work.price.amountMinor ?? null : null;
      const item = insert(path+'/'+work.id,work.title,'Artwork',city,{
        artist: artist.name, price, availability: sold ? 'sold' : 'available',
      });
      works.set(key,item);
      inventory.works++;
      inventory[sold ? 'sold' : 'available']++;
      if (price!==null) inventory.priced++;
    }
  }
  for (const venue of venues) {
    if (!/^\/(taos|santa-fe)\/(galleries|experiences|food|lodging|whats-on)\/[a-z0-9-]+$/.test(venue.id)) continue;
    if (venue.id.split('/')[1]!==venue.city || items.has(venue.id)) continue;
    insert(venue.id,venue.title,venue.kind,venue.city);
  }
  return {items,profiles,works,inventory};
}

// Extract only public listing references. Neither account IDs nor private
// planning data leave this query. A person may schedule the same listing on
// several days, so distinguish the number of planners from stop occurrences.
async function listingCounts(db, items, venues) {
  if (!items.size) return;
  const roster = [...items.keys()].map(path=>({path}));
  // Older Spark stops have only a planner ID. Never credit an ambiguous
  // alias to two places or to the wrong city.
  const ids = new Map();
  for (const {id,planId,city} of venues) {
    if (!planId || !items.has(id)) continue;
    const alias = city+':'+planId;
    ids.set(alias,ids.has(alias) && ids.get(alias)!==id ? null : id);
  }
  const aliases = [...ids].filter(([,path])=>path).map(([alias,path])=>({path,alias}));
  const each = (source,field) => db.postgres
    ? "jsonb_array_elements("+source+"->'"+field+"')"
    : "json_each("+source+",'$."+field+"')";
  const json = db.postgres ? 'v.data::jsonb' : 'v.data';
  const decisions = db.postgres ? "jsonb_each_text(v.data::jsonb->'decisions')" : "json_each(v.data,'$.decisions')";
  const mappings = db.postgres ? 'jsonb_array_elements(?::jsonb)' : 'json_each(?)';
  const scheduled = day => `SELECT p.owner_id, s.value->>'href', 'stop',
      COALESCE(p.body->'input'->>'city','taos') || ':' || (s.value->>'id')
    FROM plans p, ${each("p.body->'"+day+"'","stops")} s`;
  const rows = await db.prepare(`WITH
    listing AS (SELECT m.value->>'path' AS path, m.value->>'alias' AS alias FROM ${mappings} m),
    plans AS (SELECT v.owner_id, p.value AS body FROM visit_preferences v, ${each(json,'plans')} p),
    actions(person,path,action,alias) AS (
      SELECT v.owner_id,d.key,d.value,NULL FROM visit_preferences v, ${decisions} d
      UNION ALL
      SELECT v.owner_id,s.value->>'href','stop',NULL FROM visit_preferences v,
        ${each(json,'trips')} t, ${each('t.value','stops')} s
      UNION ALL
      SELECT p.owner_id,s.value->>'href','stop',NULL FROM plans p, ${each('p.body','extraStops')} s
      UNION ALL ${scheduled('plan')}
      UNION ALL ${scheduled('tomorrow')}
    ), matched AS (
      SELECT l.path,a.person,a.action FROM actions a JOIN listing l ON a.path=l.path WHERE l.alias IS NULL
      UNION ALL
      SELECT l.path,a.person,a.action FROM actions a JOIN listing l ON a.alias=l.alias WHERE a.path IS NULL
    )
    SELECT path,
      COUNT(*) FILTER (WHERE action='saved') AS saved,
      COUNT(*) FILTER (WHERE action='passed') AS passed,
      COUNT(*) FILTER (WHERE action='stop') AS stops,
      COUNT(DISTINCT person) FILTER (WHERE action='stop') AS routed
    FROM matched GROUP BY path`).all(JSON.stringify([...roster,...aliases]));
  for (const {path,saved,passed,routed,stops} of rows) {
    Object.assign(items.get(path),{saved,passed,routed,stops});
  }
}

async function patronCounts(db,items) {
  const data = db.postgres ? 'data::jsonb' : 'data';
  const len = db.postgres ? 'jsonb_array_length' : 'json_array_length';
  const decisions = db.postgres ? "jsonb_each_text(data::jsonb->'decisions')" : "json_each(data,'$.decisions')";
  const [counts,collection,offers] = await Promise.all([
    db.prepare(`WITH counts AS (
      SELECT COALESCE(${len}(${data}->'trips'),0) AS manual,
        COALESCE(${len}(${data}->'plans'),0) AS spark,
        EXISTS(SELECT 1 FROM ${decisions} d WHERE d.value='saved') AS saving
      FROM visit_preferences)
      SELECT COUNT(*) AS accounts,COUNT(*) FILTER (WHERE saving) AS savers,
        COUNT(*) FILTER (WHERE manual+spark>0) AS planners,
        COALESCE(SUM(manual),0) AS manual,COALESCE(SUM(spark),0) AS spark FROM counts`).get(),
    db.prepare("SELECT COUNT(*) AS collection,COUNT(*) FILTER (WHERE visibility IN ('public','sale')) AS shared FROM visit_works").get(),
    db.prepare('SELECT COUNT(*) AS offers FROM visit_offers').get(),
  ]);
  const totals = { saved:0,passed:0,stops:0 };
  for (const item of items.values()) for (const key of Object.keys(totals)) totals[key]+=item[key];
  return {...counts,...totals,...collection,...offers};
}

async function applicationCounts(db,from,to) {
  const status = await db.prepare('SELECT status,COUNT(*) AS n FROM applications GROUP BY status').all();
  const counts = { draft:0,submitted:0,changes_requested:0,published:0,withdrawn:0 };
  for (const {status:key,n} of status) counts[key]=n;
  // published_at on the current snapshot can change on a sale or removal.
  const row = await db.prepare(`SELECT
    (SELECT COUNT(*) FROM landing_sessions WHERE created_at>=? AND created_at<?) AS landings,
    (SELECT COUNT(*) FROM applications WHERE created_at>=? AND created_at<?) AS started,
    (SELECT COUNT(*) FROM applications WHERE first_submitted_at>=? AND first_submitted_at<?) AS first_submitted,
    (SELECT COUNT(DISTINCT app_id) FROM versions WHERE kind='published' AND created_at>=? AND created_at<?) AS published_count`)
    .get(from,to,from,to,from,to,from,to);
  return {...counts,landings:row.landings,started:row.started,firstSubmitted:row.first_submitted,publishedInPeriod:row.published_count};
}

async function editorialCounts(db) {
  const rows = await db.prepare('SELECT category,state,COUNT(*) AS n FROM editorial_records GROUP BY category,state').all();
  const counts = {approved:0,pending:0,declined:0,withdrawn:0,sponsors:0};
  for (const {category,state,n} of rows) {
    if (category==='calendar') counts[state]=n;
    else counts.sponsors+=n;
  }
  const issues = await db.prepare("SELECT COUNT(*) AS issues,COUNT(*) FILTER (WHERE state='sent') AS sent FROM editorial_issues").get();
  return {...counts,...issues};
}

async function purchaseRequests(db,appId,from,to,works) {
  const prefix = appId===undefined ? 'purchase:' : 'purchase:'+appId+':';
  const rows = await db.prepare(`SELECT campaign,status,COUNT(*) AS n FROM callbacks
    WHERE substr(campaign,1,?)=? AND consent_at>=? AND consent_at<? GROUP BY campaign,status`)
    .all(prefix.length,prefix,from,to);
  const totals = {received:0,open:0,closed:0};
  for (const {campaign,status,n} of rows) {
    totals.received+=n;
    totals[['open','acknowledged'].includes(status) ? 'open' : 'closed']+=n;
    const work = works.get(campaign.slice('purchase:'.length));
    if (work) work.inquiries+=n;
  }
  return totals;
}

// Production sale reports do not record a payment amount. Use only the
// explicit sales ledger where available, never the listing's asking price.
async function saleReports(db,appId,from,to,pilot) {
  // Reporting a sale removes that work from the current publication.
  // Recover only the title that was public when the sale was reported.
  const works = db.postgres ? "jsonb_array_elements(v.data::jsonb->'works')" : "json_each(v.data,'$.works')";
  const title = `(SELECT w.value->>'title' FROM versions v, ${works} w
    WHERE v.app_id=r.app_id AND v.kind='published' AND v.created_at<=r.reported_at
      AND w.value->>'id'=r.work_id AND w.value->>'availability'='available'
    ORDER BY v.revision DESC LIMIT 1)`;
  const fields = pilot ? `s.amount,s.fee,COALESCE(s.title,${title}) AS title,p.paid_at` :
    `NULL AS amount,NULL AS fee,${title} AS title,NULL AS paid_at`;
  const joins = pilot ? `LEFT JOIN artist_direct_sales s ON s.app_id=r.app_id AND s.work_id=r.work_id
    LEFT JOIN artist_commission_items i ON i.app_id=s.app_id AND i.work_id=s.work_id
    LEFT JOIN artist_commission_payments p ON p.app_id=i.app_id AND p.id=i.payment_id` : '';
  return db.prepare(`WITH reports_once AS (
    SELECT app_id,work_id,MIN(created_at) AS reported_at FROM reports
    WHERE kind='sale' AND work_id IS NOT NULL ${appId===undefined ? '' : 'AND app_id=?'}
    GROUP BY app_id,work_id)
    SELECT r.app_id,r.work_id,r.reported_at,${fields} FROM reports_once r ${joins}
    WHERE r.reported_at>=? AND r.reported_at<?`).all(...(appId===undefined ? [] : [appId]),from,to);
}

export async function operations(db,{appId,from,to,config,venues=[]}) {
  const owner = appId===undefined;
  if (!owner && (typeof appId!=='string' || !appId)) throw new TypeError('Artist scope required');
  const args = owner ? [] : [appId];
  const [publications,orders,reports] = await Promise.all([
    db.prepare('SELECT app_id,slug,data FROM publications'+(owner?'':' WHERE app_id=?')).all(...args),
    config.artStripe ? db.prepare(`SELECT o.application_id,o.work_id,o.state,o.created_at,o.amount,o.fee,o.title,
        s.tax,s.processing_fee,s.artist_credit,
        CASE WHEN s.order_id IS NULL THEN NULL WHEN s.transfer_id IS NULL THEN 0 ELSE 1 END AS transferred
      FROM art_sandbox_orders o LEFT JOIN art_settlements s ON s.order_id=o.id
      WHERE (o.state='paid' OR (o.created_at>=? AND o.created_at<?))
      ${owner?'':'AND application_id=?'}`).all(from,to,...args) : [],
    saleReports(db,appId,from,to,config.artistPilot),
  ]);
  const paid = new Set(orders.filter(o=>o.state==='paid').map(o=>o.application_id+':'+o.work_id));
  const catalog = owner ? venues : [];
  const {items,profiles,works,inventory} = roster(publications,catalog,paid);
  const sales = [];
  const sandbox = {enabled:Boolean(config.artStripe),paid:0,reserved:0,expired:0,gross:0,commission:0,
    tax:null,processingFee:null,artistCredit:null,transferred:null};
  for (const o of orders) {
    if (o.created_at<from || o.created_at>=to) continue;
    sandbox[o.state]++;
    if (o.state!=='paid') continue;
    sandbox.gross+=o.amount;
    sandbox.commission+=o.fee;
    // Older charges have no settlement ledger. Do not treat missing fees
    // as free processing, or an attempted transfer as a completed payout.
    const settlement = {tax:o.tax??null,processingFee:o.processing_fee??null,
      artistCredit:o.artist_credit??null,transferred:o.transferred==null ? null : Boolean(o.transferred)};
    for (const field of ['tax','processingFee','artistCredit']) {
      const prior = sandbox.paid===1 ? 0 : sandbox[field];
      sandbox[field] = prior===null || settlement[field]===null ? null : prior+settlement[field];
    }
    if (settlement.transferred!==null) sandbox.transferred=(sandbox.transferred??0)+Number(settlement.transferred);
    const work = works.get(o.application_id+':'+o.work_id);
    if (work) Object.assign(work,{orders:1,gross:o.amount,commission:o.fee},settlement);
    sales.push({channel:'sandbox',at:o.created_at,artist:profiles.get(o.application_id)?.title ?? null,
      title:o.title,gross:o.amount,commission:o.fee,paidCommission:null,...settlement});
  }
  const reported = {sales:reports.length,valued:0,gross:null,commission:null,paidCommission:null};
  for (const r of reports) {
    const work = works.get(r.app_id+':'+r.work_id);
    if (work) work.reported++;
    const paidCommission = r.fee===null ? null : r.paid_at===null ? 0 : r.fee;
    if (r.amount!==null) {
      reported.valued++;
      reported.gross=(reported.gross??0)+r.amount;
      reported.commission=(reported.commission??0)+r.fee;
      reported.paidCommission=(reported.paidCommission??0)+paidCommission;
      if (work) Object.assign(work,{reportedGross:r.amount,reportedCommission:r.fee});
    }
    sales.push({channel:'reported',at:r.reported_at,artist:profiles.get(r.app_id)?.title ?? null,
      title:r.title ?? work?.title ?? null,gross:r.amount,commission:r.fee,paidCommission});
  }
  sales.sort((a,b)=>b.at-a.at);
  const inquiries = await purchaseRequests(db,appId,from,to,works);
  if (config.mobileVisit) await listingCounts(db,items,catalog);
  const report = {objects:[...items.values()],inventory,inquiries,sandbox,reported,sales:sales.slice(0,100)};
  if (!owner) return report;
  const [patrons,applications,editorial] = await Promise.all([
    config.mobileVisit ? patronCounts(db,items) : null,
    applicationCounts(db,from,to),
    config.editorial ? editorialCounts(db) : null,
  ]);
  return {...report,patrons,applications,editorial};
}
