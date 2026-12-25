import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.mjs';
import { loadConfig } from '../server/config.mjs';
import { analyticsReport, purgeAnalytics } from '../server/analytics.mjs';

const gallery='/taos/galleries/example', profile='/santa-fe/artists/printmaker', work=profile+'/river';
const venues=[{id:gallery,title:'Test gallery',kind:'Gallery',city:'taos'}];
const event=(action,fields={})=>({id:randomUUID(),action,path:'home',...fields});
const batch=(...events)=>({session:randomUUID(),visitor:randomUUID(),events});
const sessionCookie=response=>response.headers.get('set-cookie').split(';')[0];

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'asw-analytics-'));
  const password='fictional review desk';
  const config={...loadConfig({DATA_DIR:dir,REVIEWER_PASSWORD:password,MAIL_DISABLED:'1',
    CATALOG_ORIGIN:'https://catalog.example.test',MOBILE_VISIT_ENABLED:'1'}),analyticsVenues:venues};
  const {app,db}=createApp(config,{serveUi:false});
  const server=app.listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise(done=>server.close(done));
    await db.close();
    await rm(dir,{recursive:true,force:true});
  });
  await new Promise((resolve,reject)=>server.once('listening',resolve).once('error',reject));
  const api='http://127.0.0.1:'+server.address().port+'/api';
  const get=(path,headers={})=>fetch(api+path,{headers});
  const post=(path,data,headers={})=>fetch(api+path,{method:'POST',body:JSON.stringify(data),
    headers:{'content-type':'application/json','x-intake-request':'1',...headers}});
  const send=(data,headers)=>post('/analytics/events',data,{'x-analytics-consent':'yes',...headers});
  async function artist(slug) {
    const response=await post('/application',{});
    assert.equal(response.status,201);
    const {id}=await response.json();
    if(slug){
      const data={city:'Santa Fe',name:slug,works:[{id:'river',title:slug+' print'}]};
      db.prepare('INSERT INTO publications(app_id,slug,data,revision,published_at) VALUES(?,?,?,1,?)')
        .run(id,slug,JSON.stringify(data),Date.now());
    }
    return {cookie:sessionCookie(response),'x-application-id':id};
  }
  async function reviewer() {
    const login=await post('/review/login',{password});
    assert.equal(login.status,200);
    return {cookie:sessionCookie(login)};
  }
  const report=(now=Date.now(),days=7)=>analyticsReport(db,{now,days,config,venues});
  return {db,get,post,send,artist,reviewer,report};
}

test('collection requires opt-in and respects browser privacy choices, bots and origin checks',async t=>{
  const {db,post,send}=await fixture(t);
  const path='/analytics/events';
  const payload=batch(event('page_view'));
  assert.equal((await post(path,payload)).status,204);
  for(const headers of [{'x-analytics-consent':'no'},{'sec-gpc':'1'},{dnt:'1'},{'user-agent':'ExampleBot/1.0'}]){
    assert.equal((await send(payload,headers)).status,204);
  }
  for(const headers of [{origin:'https://elsewhere.example'},{'sec-fetch-site':'cross-site'},{'x-intake-request':'0'}]){
    assert.equal((await send(payload,headers)).status,403);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM analytics_events').get().n,0);
});

test('reject private fields, unsupported categories, malformed identifiers and invalid batches atomically',async t=>{
  const {db,send}=await fixture(t);
  const page=event('page_view');
  for(const body of [
    {...batch(page),email:'hidden@example.test'},{...batch(page),session:'hidden'},
    batch(),batch(...Array.from({length:31},()=>event('page_view'))),
    ...[{id:'hidden'},{action:'private'},{path:'/saved#private'},{object:gallery+'?name=hidden'},
      {country:'USA'},{region:'Santa Fe'},{latitude:35},{title:'hidden'},{device:'watch'}]
      .map(invalid=>batch(page,{...event('save'),...invalid})),
  ]){
    const response=await send(body);
    assert.equal(response.status,400);
    assert.doesNotMatch(await response.text(),/hidden/);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM analytics_events').get().n,0);
});

test('retries count once, store no raw IDs and use only known catalog paths and canonical cities',async t=>{
  const {db,send,report}=await fixture(t);
  const payload=batch(event('save',{object:gallery,city:'santa-fe',source:'discover',country:'CA',region:'NM'}),
    event('pass',{object:'/taos/galleries/unknown'}),event('detail',{object:profile}));
  for(let attempt=0;attempt<2;attempt++)assert.equal((await send(payload)).status,204);
  const rows=db.prepare('SELECT * FROM analytics_events').all();
  assert.equal(rows.length,1);
  const [row]=rows;
  assert.equal(row.object_path,gallery);
  assert.equal(row.city,'taos');
  assert.equal(row.region,null);
  assert.equal(row.country,'CA');
  assert.equal(row.action,'save');
  for(const key of [row.event_key,row.session_key,row.visitor_key])assert.match(key,/^[a-f0-9]{64}$/);
  const summary=await report();
  const json=JSON.stringify(summary);
  for(const id of [payload.session,payload.visitor,payload.events[0].id]){
    assert.ok(!JSON.stringify(row).includes(id));
  }
  for(const value of [row.event_key,row.session_key,row.visitor_key,'unknown','127.0.0.1'])assert.ok(!json.includes(value));
  assert.equal(summary.objects[0].activity.save,1);
  assert.equal(summary.objects[0].saved,0);
  assert.equal(summary.groups.source[0].label,'discover');
});

test('reviewer and artist reports require separate sessions and respect publication boundaries',async t=>{
  const {get,post,send,artist,reviewer}=await fixture(t);
  const ownerPath='/review/analytics',artistPath='/application/analytics';
  const owner=await reviewer(),one=await artist('printmaker'),other=await artist('sculptor'),draft=await artist();
  for(const path of [ownerPath,artistPath])assert.equal((await get(path)).status,401);
  assert.equal((await get(ownerPath,one)).status,401);
  assert.equal((await get(artistPath,owner)).status,401);
  assert.equal((await get(artistPath,{cookie:one.cookie})).status,409);
  assert.equal((await get(artistPath,{...other,cookie:one.cookie})).status,409);
  assert.equal((await get(artistPath+'?appId='+other['x-application-id'],one)).status,400);
  assert.equal((await get(ownerPath+'?days=14',owner)).status,400);
  const foreign='/santa-fe/artists/sculptor/river';
  const activity=batch(event('page_view'),event('detail',{object:profile}),event('pass',{object:work}),
    event('save',{object:work}),event('stop_add',{object:work}),event('contact',{object:foreign}),
    event('save',{object:gallery}),event('route_build'),event('route_save',{origin:'spark'}));
  assert.equal((await send(activity)).status,204);
  const response=await get(artistPath+'?days=7',one);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const individual=await response.json();
  assert.deepEqual(individual.objects.map(x=>x.path),[profile,work]);
  assert.equal(individual.objects[0].activity.detail,1);
  assert.equal(individual.objects[1].activity.pass,1);
  assert.equal(individual.activity.stop_add,1);
  assert.equal(individual.activity.save,1);
  assert.equal(individual.activity.contact,undefined);
  assert.equal(individual.activity.page_view,undefined);
  for(const field of ['countries','regions','patrons','applications','editorial','sparkSaveSessions']){
    assert.ok(!Object.hasOwn(individual,field));
  }
  assert.doesNotMatch(JSON.stringify(individual),/sculptor|Test gallery|asw_artist/);
  const empty=await (await get(artistPath,draft)).json();
  assert.deepEqual(empty.objects,[]);
  assert.equal(empty.seen,false);
  const review=await get(ownerPath,owner);
  assert.equal(review.headers.get('cache-control'),'no-store');
  const all=await review.json();
  assert.equal(all.days,30);
  assert.equal(all.activity.save,2);
  assert.equal(all.activity.contact,1);
  assert.equal(all.activity.savingSessions,1);
  assert.equal(all.activity.planningSessions,1);
  assert.equal(all.buildSessions,1);
  assert.equal(all.sparkSaveSessions,1);
  assert.equal(all.objects.length,5);
  assert.ok(all.applications && all.patrons);
  assert.equal((await post('/session/logout',{},one)).status,204);
  assert.equal((await get(artistPath,one)).status,401);
  assert.equal((await post('/review/logout',{},owner)).status,204);
  assert.equal((await get(ownerPath,owner)).status,401);
});

test('locations require five distinct browsers, independent of visits and event counts',async t=>{
  const {send,report}=await fixture(t);
  const page=()=>event('page_view',{country:'US',region:'NM',channel:'direct',device:'phone'});
  const first=batch(page(),page());
  for(const body of [first,{...batch(page()),visitor:first.visitor},{session:randomUUID(),events:[page()]},
    batch(page()),batch(page()),batch(page())]){
    assert.equal((await send(body)).status,204);
  }
  const below=await report();
  assert.equal(below.activity.visitors,4);
  assert.equal(below.activity.sessions,6);
  assert.equal(below.repeat,1);
  assert.deepEqual(below.countries,[]);
  assert.deepEqual(below.regions,[]);
  await send(batch(event('page_view',{country:'US',region:'CO'})));
  const country=await report();
  assert.deepEqual(country.countries,[{label:'US',count:5}]);
  assert.deepEqual(country.regions,[]);
  await send(batch(page()));
  const state=await report();
  assert.deepEqual(state.regions,[{label:'NM',count:5}]);
  assert.equal(state.activity.page_view,9);
  assert.equal(state.heat.flat().reduce((a,b)=>a+b,0),9);
  assert.equal(state.groups.device.find(x=>x.label==='phone').sessions,7);
});

test('report windows and 90-day retention begin at Mountain midnight on both clock-change Sundays',async t=>{
  const {db,report}=await fixture(t);
  const insert=db.prepare(`INSERT INTO analytics_events
    (event_key,occurred_at,metric_day,metric_hour,session_key,action,page)
    VALUES(?,?,?,?,'visitor','page_view','home')`);
  const day=86_400_000;
  for(const [date,hour] of [['2026-03-08',7],['2026-11-01',6]]) {
    // Denver starts the spring-forward day at UTC-7 and the fall-back day at UTC-6.
    const first=Date.parse(date)+hour*3_600_000;
    const after=n=>Date.parse(date)+n*day+18*3_600_000;
    const iso=ms=>new Date(ms).toISOString().slice(0,10);
    db.prepare('DELETE FROM analytics_events').run();
    insert.run('expired',first-1,iso(after(-1)),23);
    insert.run('first',first,date,0);
    insert.run('current',after(13),iso(after(13)),hour===7?12:11);
    insert.run('future',after(13)+1,iso(after(13)),hour===7?12:11);
    const week=await report(after(13));
    assert.equal(week.daily.length,7);
    assert.equal(week.start,iso(after(7)));
    assert.equal(week.daily[0].previous.page_view,1);
    assert.equal(week.prior.page_view,1);
    assert.equal(week.activity.page_view,1);
    assert.equal(week.daily.at(-1).page_view,1);
    const now=after(89);
    await purgeAnalytics(db,now);
    assert.deepEqual(db.prepare('SELECT event_key FROM analytics_events ORDER BY occurred_at').all().map(x=>x.event_key),
      ['first','current','future']);
    const quarter=await report(now,90);
    assert.equal(quarter.daily.length,90);
    assert.equal(quarter.start,date);
    assert.equal(quarter.activity.page_view,3);
    assert.equal(quarter.heat[0][0],1);
    assert.equal(quarter.prior,null);
  }
});

test('multiple report pages with one timestamp preserve distinct sessions and exact event counts',async t=>{
  const {db,report}=await fixture(t);
  const now=Date.parse('2026-10-20T18:00:00Z');
  db.prepare(`WITH RECURSIVE series(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM series WHERE i<2011)
    INSERT INTO analytics_events(event_key,occurred_at,metric_day,metric_hour,session_key,visitor_key,action,page)
    SELECT printf('%08d',i),?,'2026-10-20',12,'session-'||(i%7),'one','page_view','art' FROM series`).run(now);
  const all=await report(now);
  assert.equal(all.activity.page_view,2011);
  assert.equal(all.activity.sessions,7);
  assert.equal(all.activity.visitors,1);
  assert.equal(all.heat[2][12],2011);
  assert.equal(all.prior,null);
});
