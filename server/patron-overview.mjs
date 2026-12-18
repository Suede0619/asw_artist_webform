// Run aggregates inside the database. No rows of visitor preferences, account
// identifiers, payment details or private artwork bodies leave the database.
function planningQuery(postgres) {
  const decisions=postgres?"jsonb_each_text(data::jsonb->'decisions')":"json_each(data,'$.decisions')";
  const plans=postgres?"jsonb_array_elements(data::jsonb->'plans')":"json_each(data,'$.plans')";
  const trips=postgres?"jsonb_array_elements(data::jsonb->'trips')":"json_each(data,'$.trips')";
  return `SELECT
    COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM ${decisions} d WHERE d.value='saved')) AS accounts,
    SUM((SELECT COUNT(*) FROM ${decisions} d WHERE d.value='saved'
      AND (d.key LIKE '/taos/whats-on/_%' OR d.key LIKE '/santa-fe/whats-on/_%'))) AS bookmarks,
    SUM((SELECT COUNT(*) FROM ${plans} p WHERE p.value->'input'->>'date' IS NOT NULL)
      + (SELECT COUNT(*) FROM ${trips} t WHERE t.value->'stops'->0->>'day' IS NOT NULL)) AS itineraries
    FROM visit_preferences`;
}

function totals(rows,states) {
  const counts=Object.fromEntries(states.map(state=>[state,0]));
  for (const {state,n} of rows) if (Object.hasOwn(counts,state)) counts[state]=Number(n);
  return counts;
}

export async function patronOverview(db,config) {
  const body=db.postgres?'body::jsonb':'body';
  const [planning,collection,offers,orders,works]=await Promise.all([
    db.prepare(planningQuery(db.postgres)).get(),
    db.prepare('SELECT visibility AS state,COUNT(*) AS n FROM visit_works GROUP BY visibility').all(),
    db.prepare('SELECT state,COUNT(*) AS n FROM visit_offers GROUP BY state').all(),
    config.artStripe ? db.prepare('SELECT state,COUNT(*) AS n FROM art_sandbox_orders GROUP BY state').all() : null,
    db.prepare(`SELECT ${body}->>'title' AS title, ${body}->>'artist' AS artist, ${body}->>'medium' AS medium, visibility
      FROM visit_works WHERE visibility IN ('public','sale') ORDER BY updated_at DESC, id LIMIT 100`).all(),
  ]);
  return {
    catalogOrigin:config.catalogOrigin,signInAvailable:Boolean(config.mobileAuth),voicePlannerAI:Boolean(config.itineraryKey),
    planning:{
      accountsWithSaves:Number(planning.accounts),
      datedItineraries:Number(planning.itineraries || 0),
      eventBookmarks:Number(planning.bookmarks || 0),
    },
    collection:totals(collection,['private','public','sale']),
    offers:totals(offers,['open','countered','agreed','paid','complete','declined','withdrawn']),
    sandboxOrders:orders && totals(orders,['reserved','paid','expired']),
    works:works.map(({title,artist,medium,visibility})=>({title,artist:artist||'',medium:medium||'',visibility})),
  };
}
