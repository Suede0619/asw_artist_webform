import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { IntakeError } from './errors.mjs';
import { operations, roster } from './analytics-operations.mjs';

const DAY = 86_400_000;
const clock = new Intl.DateTimeFormat('en-CA', { timeZone:'America/Denver',
  year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23' });
function mountain(at) {
  const {year,month,day,hour} = Object.fromEntries(clock.formatToParts(at).map(x=>[x.type,x.value]));
  return {day:year+'-'+month+'-'+day,hour:Number(hour)};
}
const shift = (day,n)=>new Date(Date.parse(day)+n*DAY).toISOString().slice(0,10);
// At 07:00 UTC it is 00:00 or 01:00 in Denver, including on both clock-change days.
function midnight(day) {
  const at = Date.parse(day)+7*3_600_000;
  return at-mountain(at).hour*3_600_000;
}
export async function purgeAnalytics(db, now=Date.now()) {
  return db.prepare('DELETE FROM analytics_events WHERE occurred_at<?').run(midnight(shift(mountain(now).day,-89)));
}

export function startExpiry(db) {
  const expire = () => purgeAnalytics(db).catch(() => console.error('Check analytics expiry.'));
  expire();
  return setInterval(expire, 3_600_000).unref();
}

const actions = ['page_view','impression','detail','swipe_view','save','unsave','pass','restore',
  'stop_add','stop_remove','route_build','route_save','route_update','route_reopen','route_share',
  'directions','inquiry','contact','outbound','checkout','filter'];
const payload = z.object({
  session:z.string().uuid(), visitor:z.string().uuid().optional(),
  events:z.array(z.object({
    id:z.string().uuid(),action:z.enum(actions),
    path:z.enum(['home','art','artists','galleries','experiences','food','lodging','events','discover',
      'plan-route','routes','saved','overview','collection','my-routes','account','about','other']),
    object:z.string().max(300).regex(/^\/(taos|santa-fe)\/(?:artists\/[a-z0-9-]+(?:\/[a-z0-9-]+)?|(?:galleries|experiences|food|lodging|whats-on)\/[a-z0-9-]+)$/).optional(),
    source:z.enum(['catalog','discover','saved','spark','calendar','detail','home','route']).optional(),
    city:z.enum(['taos','santa-fe']).optional(),device:z.enum(['desktop','tablet','phone']).optional(),
    channel:z.enum(['direct','search','social','referral','internal']).optional(),
    origin:z.enum(['spark','manual']).optional(),country:z.string().regex(/^[A-Z]{2}$/).optional(),
    region:z.string().regex(/^[A-Z]{2}$/).optional(),
  }).strict()).min(1).max(30),
}).strict();

async function venues(config, editorial) {
  const events = editorial ? (await editorial.calendar()).all : [];
  return [...(config.analyticsVenues ?? []), ...events.map(e=>({
    id:'/'+e.city+'/whats-on/'+e.id,kind:e.kind==='exhibition'?'Exhibition':'Event',title:e.title,city:e.city,
  }))];
}

export function installAnalytics({api,db,config,reviewer,writableArtist,requireRate,editorial,getPublications}) {
  // Only a catalog path that already exists publicly can enter activity storage.
  let allowed, refreshAt=0;
  async function listings() {
    if (allowed && Date.now()<refreshAt) return allowed;
    const publications = getPublications ? getPublications().map(a=>({slug:a.slug,data:JSON.stringify(a)})) :
      await db.prepare('SELECT slug,data FROM publications').all();
    allowed = roster(publications,await venues(config,editorial),new Set()).items;
    refreshAt = Date.now()+15000;
    return allowed;
  }
  api.post('/analytics/events',async (req,res)=>{
    if (req.get('X-Analytics-Consent')!=='yes' || req.get('Sec-GPC')==='1' || req.get('DNT')==='1' ||
        /bot\b|crawler|spider|preview|lighthouse/i.test(req.get('User-Agent')||'')) return res.sendStatus(204);
    await requireRate(req,'catalog-analytics',600);
    const {session,visitor,events} = payload.parse(req.body);
    const paths = events.some(e=>e.object) ? await listings() : null;
    const at = Date.now(), {day,hour} = mountain(at);
    const key = (type,id)=>id ? createHmac('sha256',config.mailKey).update('analytics/'+type+'/'+id).digest('hex') : null;
    const visit = key('session',session), browser = key('visitor',visitor);
    const rows = events.filter(e=>!e.object || paths.has(e.object)).map(e=>[
      key('event',e.id),at,day,hour,visit,browser,e.action,e.path,e.object??null,
      paths?.get(e.object)?.city??e.city??null,e.source??null,e.device??null,e.channel??null,e.origin??null,
      e.country??null,e.country==='US' ? e.region??null : null,
    ]);
    if (rows.length) await db.prepare(`INSERT INTO analytics_events
      (event_key,occurred_at,metric_day,metric_hour,session_key,visitor_key,action,page,object_path,city,
      source,device,channel,origin,country,region) VALUES `+rows.map(()=>'(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',')+
      ' ON CONFLICT (event_key) DO NOTHING').run(...rows.flat());
    res.sendStatus(204);
  });
  const send = async (req,res,appId)=>{
    const {days} = z.object({days:z.enum(['7','30','90']).default('30')}).strict().parse(req.query);
    res.json(await analyticsReport(db,{appId,config,days:Number(days),venues:appId?[]:await venues(config,editorial)}));
  };
  api.get('/review/analytics',reviewer,(req,res)=>send(req,res));
  api.get('/application/analytics',async (req,res)=>send(req,res,await writableArtist(req)));
}

function group() {
  return {counts:{}, sessions:new Set(), browsers:new Set(), savers:new Set(), planners:new Set()};
}
function record(group,row) {
  const {action,session_key:id,visitor_key:browser} = row;
  group.counts[action]=(group.counts[action]??0)+1;
  group.sessions.add(id);
  if (browser) group.browsers.add(browser);
  if (action==='save') group.savers.add(id);
  if (action==='stop_add') group.planners.add(id);
}
function metrics(g) {
  return {...g.counts,sessions:g.sessions.size,visitors:g.browsers.size,
    savingSessions:g.savers.size,planningSessions:g.planners.size};
}
function bucket(map,key) {
  if (!map.has(key)) map.set(key,group());
  return map.get(key);
}
export async function analyticsReport(db,{appId,config,days,venues,now=Date.now()}) {
  const today = mountain(now).day, start = shift(today,1-days), from=midnight(start);
  const previous = days<=45 ? shift(start,-days) : null;
  const data = await operations(db,{appId,config,from,to:now+1,venues});
  const objects = new Map(data.objects.map(item=>[item.path, {...group(),days:{}}]));
  const total=group(), prior=group(), daily=new Map(), previousDaily=new Map();
  const breakdowns = {city:new Map(),source:new Map(),device:new Map(),channel:new Map(),page:new Map(),origin:new Map()};
  const browsers=new Map(), countries=new Map(), regions=new Map(), builds=new Set(), converted=new Set();
  const heat=Array.from({length:7},()=>Array(24).fill(0));
  const owner=appId===undefined;
  let seen=false, previousSeen=false;
  // Restrict the database read itself to this publication. An empty profile has no activity.
  if (owner || objects.size) {
    const scope=owner?'':' AND object_path IN ('+[...objects].map(()=>'?').join(',')+')';
    let cursor=midnight(previous??start), key='';
    for (;;) {
      const rows=await db.prepare(`SELECT * FROM analytics_events WHERE occurred_at>=? AND occurred_at<=?
        AND (occurred_at>? OR event_key>?)`+scope+' ORDER BY occurred_at,event_key LIMIT 2000')
        .all(cursor,now,cursor,key,...(owner?[]:objects.keys()));
      for (const row of rows) {
        const {metric_day:day,action,object_path:path,session_key:id,visitor_key:visitor}=row;
        if (day<start) {
          record(prior,row);
          record(bucket(previousDaily,day),row);
          previousSeen=true;
          continue;
        }
        seen=true;
        record(total,row);
        record(bucket(daily,day),row);
        const item=objects.get(path);
        if (item) {
          record(item,row);
          const counts=item.days[day]??={};
          counts[action]=(counts[action]??0)+1;
        }
        for (const [field,map] of Object.entries(breakdowns)) {
          if (row[field]) record(bucket(map,row[field]),row);
        }
        if (visitor) {
          if (!browsers.has(visitor)) browsers.set(visitor,new Set());
          browsers.get(visitor).add(id);
          if (owner && row.country) {
            bucket(countries,row.country).browsers.add(visitor);
            if (row.region) bucket(regions,row.region).browsers.add(visitor);
          }
        }
        if (action===(owner?'page_view':'detail')) heat[new Date(day).getUTCDay()][row.metric_hour]++;
        if (action==='route_build') builds.add(id);
        if (action==='route_save' && row.origin==='spark') converted.add(id);
      }
      if (rows.length<2000) break;
      ({occurred_at:cursor,event_key:key}=rows.at(-1));
    }
  }
  const locationRows = map=>[...map].filter(([,g])=>g.browsers.size>=5)
    .map(([label,g])=>({label,count:g.browsers.size})).sort((a,b)=>b.count-a.count);
  return {
    ...data, start,today,days,asOf:now,seen, synced:Boolean(config.mobileVisit),
    objects:data.objects.map(item=>({...item,activity:metrics(objects.get(item.path)),days:objects.get(item.path).days})),
    activity:metrics(total),prior:previousSeen ? metrics(prior) : null,
    daily:Array.from({length:days},(_,i)=>{
      const day=shift(start,i);
      return {day,...metrics(bucket(daily,day)),previous:previousSeen?metrics(bucket(previousDaily,shift(previous,i))):null};
    }),
    groups:Object.fromEntries(Object.entries(breakdowns).map(([k,map])=>[k,[...map].map(([label,g])=>({label,...metrics(g)}))])),
    repeat:[...browsers.values()].filter(set=>set.size>1).length, heat,
    ...(owner ? {countries:locationRows(countries),regions:locationRows(regions),
      buildSessions:builds.size,sparkSaveSessions:[...converted].filter(id=>builds.has(id)).length} : {}),
  };
}
