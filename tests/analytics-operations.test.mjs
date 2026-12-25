import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/store.mjs';
import { operations } from '../server/analytics-operations.mjs';

const pilot = existsSync(new URL('../server/schema/009-commission.sql', import.meta.url));
const full = { artistPilot:pilot, mobileVisit:true, artStripe:true, editorial:true };
const profile = '/santa-fe/artists/one';
const path = profile+'/sun';
const id = '/santa-fe/galleries/gallery';
const venues = [{ id, city:'santa-fe', kind:'Gallery', planId:'g', title:'Gallery' }];

async function fixture(t, config = full) {
  const dataDir = await mkdtemp(join(tmpdir(),'asw-operations-'));
  const db = createStore({...config,dataDir});
  t.after(async () => { await db.close(); await rm(dataDir,{recursive:true,force:true}); });
  const run = (sql,...args)=> db.prepare(sql).run(...args);
  const read = appId => operations(db,{from:100,to:200,appId,venues,config});
  for (const app of ['one','two','draft']) {
    await run(`INSERT INTO applications(id,campaign,status,revision,draft,created_at,updated_at)
      VALUES(?,'secret',?,1,'{"private":"secret"}',100,100)`, app,app==='draft'?'draft':'published');
    if (app==='draft') continue;
    const data = JSON.stringify({name:app,city:'Santa Fe',works:[
      {id:'sun',title:app+' sun',price:{amountMinor:12000,currency:'USD'}},
      {id:'sky',title:app+' sky'},
    ]});
    await run('INSERT INTO publications(app_id,slug,data,revision,published_at) VALUES(?,?,?,1,100)',app,app,data);
    await run("INSERT INTO versions(app_id,revision,kind,data,created_at) VALUES(?,1,'published',?,100)",app,data);
  }
  return {run,read};
}

test('Published roster includes untouched works and counts saved choices, route owners and individual stops separately',async t=>{
  const {run,read}=await fixture(t);
  const preferences = [
    {decisions:{[path]:'saved',[profile]:'passed','/secret':'saved'},
      trips:[{stops:[{href:path}]}],plans:[{
        input:{city:'santa-fe'},name:'secret',
        plan:{stops:[{href:path,id:'g'}]},tomorrow:{stops:[{id:'g'}]},
        extraStops:[{href:path}],
      }]},
    {decisions:{[path]:'passed',[id]:'saved'}, trips:[{stops:[{href:path},{href:id}]}]},
    {decisions:{[profile]:'saved',[path]:'saved'}},
  ];
  for (const [index,p] of preferences.entries()) {
    await run('INSERT INTO visit_preferences(owner_id,version,data,updated_at) VALUES(?,1,?,100)','secret'+index,JSON.stringify(p));
  }
  for (const visibility of ['private','sale','public']) {
    await run(`INSERT INTO visit_works(id,owner_id,body,visibility,created_at,updated_at)
      VALUES(?,'secret','{"title":"secret"}',?,100,100)`,visibility,visibility);
  }
  await run(`INSERT INTO visit_offers(id,work_id,buyer_id,seller_id,state,turn_id,amount,started_at,updated_at)
    VALUES('offer','sale','secret1','secret','open','secret',1234,100,100)`);
  for (const [category,state] of [['calendar','approved'],['calendar','pending'],['sponsor','approved']]) {
    await run(`INSERT INTO editorial_records(id,source_key,category,state,revision,draft,created_at,updated_at)
      VALUES(?,?,?,?,1,'{"private":"secret"}',110,110)`,category+state,category+state,category,state);
  }
  await run("INSERT INTO editorial_issues(issue_date,state,digest,contents,updated_at) VALUES('2026-12-11','sent','secret','secret',110)");
  await run("INSERT INTO landing_sessions(id,campaign,created_at) VALUES('secret','secret',100),('other','other',200)");
  const admin = await read();
  assert.deepEqual(admin.patrons,{accounts:3,planners:2,manual:2,spark:1,savers:3,stops:6,saved:4,passed:2,collection:3,shared:2,offers:1});
  assert.deepEqual(admin.editorial,{pending:1,approved:1,declined:0,withdrawn:0,issues:1,sent:1,sponsors:1});
  assert.equal(admin.applications.landings,1);
  assert.equal(admin.applications.draft,1);
  assert.equal(admin.applications.publishedInPeriod,2);
  assert.equal(admin.objects.find(v=>v.path===id).routed,2);
  assert.doesNotMatch(JSON.stringify(admin),/secret/);
  const artist = await read('one');
  assert.deepEqual(artist.objects.map(v=>v.path), [profile,path,profile+'/sky']);
  assert.equal(artist.objects[0].passed,1);
  const {saved,passed,routed,stops} = artist.objects[1];
  assert.deepEqual({saved,passed,routed,stops},{saved:2,passed:1,routed:2,stops:4});
  assert.equal(artist.objects[2].saved,0);
  assert.doesNotMatch(JSON.stringify(artist),/\btwo\b|secret|Gallery|patrons|applications|editorial/);
  assert.deepEqual((await read('draft')).objects,[]);
  await assert.rejects(read(null),/scope/);
});

test('Sales and purchase requests respect artist and period, separating unpaid orders, test payments and sale reports',async t=>{
  const {run,read}=await fixture(t);
  for (const [index,app,state,at] of [[1,'one','paid',100],[2,'one','expired',102],[3,'two','paid',200]]) {
    await run(`INSERT INTO art_sandbox_orders(id,application_id,work_id,buyer_id,seller_account,amount,fee,title,state,created_at)
      VALUES(?,?,'sun','secret','secret',9500,1900,'Sun',?,?)`,String(index),app,state,at);
  }
  for (const [index,app,at,status] of [[1,'one',99,'open'],[2,'one',100,'acknowledged'],[3,'one',199,'completed'],[4,'one',200,'closed'],[5,'two',112,'open']]) {
    await run(`INSERT INTO callbacks(id,request_key,campaign,name,phone,best_time,question,consent_at,owner,status,updated_at)
      VALUES(?,?,?,'secret',?,'','secret',?,'secret',?,100)`,String(index),String(index),'purchase:'+app+':sun',String(index),at,status);
  }
  for (const key of ['r','retry']) await run(`INSERT INTO reports(app_id,request_key,kind,work_id,note,created_at)
    VALUES('one',?,'sale','sky','secret',150)`,key);
  if (pilot) {
    await run("INSERT INTO art_settlements(order_id,tax,processing_fee,artist_credit,transfer_id,updated_at) VALUES('1',500,300,7800,'secret',110)");
    await run("INSERT INTO artist_direct_sales VALUES('one','sky','Sky',5000,1000,150)");
    await run("INSERT INTO artist_commission_payments(id,app_id,amount,attempt,created_at,paid_at) VALUES('p','one',1000,'secret',153,158)");
    await run("INSERT INTO artist_commission_items VALUES('one','sky','p')");
  }
  const artist = await read('one');
  assert.deepEqual(artist.inquiries,{received:2,open:1,closed:1});
  assert.equal(artist.objects[1].inquiries,2);
  assert.equal(artist.inventory.sold,1);
  assert.deepEqual(artist.sandbox,{enabled:true,paid:1,reserved:0,expired:1,gross:9500,commission:1900,
    tax:pilot?500:null,processingFee:pilot?300:null,artistCredit:pilot?7800:null,transferred:pilot?1:null});
  assert.equal(artist.objects[1].transferred,pilot?true:null);
  assert.equal(artist.sales[1].artistCredit,pilot?7800:null);
  assert.deepEqual(artist.reported,{sales:1,valued:pilot?1:0,gross:pilot?5000:null,commission:pilot?1000:null,paidCommission:pilot?1000:null});
  assert.equal(artist.objects[2].reportedGross,pilot?5000:null);
  assert.deepEqual(artist.sales.map(v=>v.channel),['reported','sandbox']);
  assert.doesNotMatch(JSON.stringify(artist),/secret|\btwo\b/);
  const other = await read('two');
  assert.equal(other.inquiries.received,1);
  assert.equal(other.sandbox.paid,0);
  assert.equal(other.inventory.sold,1);
  assert.equal(other.reported.sales,0);
});

test('A removed sale can recover a formerly published title without exposing later edits or using the asking price', async t=>{
  const {run,read} = await fixture(t);
  for (const [revision,kind,title,availability] of [
    [2,'published','Morning','available'],
    [3,'submitted','private edit','available'],
    [4,'published','unlisted edit','sold'],
  ]) {
    await run("INSERT INTO versions(app_id,revision,kind,data,created_at) VALUES('one',?,?,?,110)",
      revision,kind,JSON.stringify({works:[{id:'past',title,availability,price:'200'}]}));
  }
  await run("INSERT INTO reports(app_id,request_key,kind,work_id,note,created_at) VALUES('one','request','sale','past','secret',120)");
  const report = await read('one');
  assert.equal(report.sales[0].title,'Morning');
  assert.equal(report.sales[0].gross,null);
  assert.equal(report.sales[0].commission,null);
  assert.equal(report.objects.some(v=>v.title==='Morning'),false);
  assert.doesNotMatch(JSON.stringify(report),/ edit|secret/);
});

test('Optional services can be absent without implying their data exists',async t=>{
  const {read} = await fixture(t,{});
  const report=await read();
  assert.equal(report.sandbox.enabled,false);
  assert.equal(report.patrons,null);
  assert.equal(report.editorial,null);
  assert.equal(report.reported.gross,null);
  assert.deepEqual((await read('missing')).objects,[]);
});

test('A partial settlement has no completed transfer. Summaries leave incomplete amounts unknown',async t=>{
  const {run,read}=await fixture(t);
  for (const item of ['sky','sun']) {
    await run(`INSERT INTO art_sandbox_orders(id,application_id,work_id,buyer_id,seller_account,amount,fee,title,state,created_at)
      VALUES(?,'one',?,'secret','secret',5000,1000,'Sun','paid',111)`,item,item);
  }
  await run("INSERT INTO art_settlements(order_id,tax,processing_fee,artist_credit,updated_at) VALUES('sun',0,200,3800,120)");
  await run("INSERT INTO art_settlements(order_id,tax,updated_at) VALUES('sky',150,120)");
  const {objects,sandbox} = await read('one');
  assert.equal(objects[1].transferred,false);
  assert.equal(objects[1].artistCredit,3800);
  assert.equal(sandbox.transferred,0);
  assert.equal(sandbox.tax,150);
  assert.equal(sandbox.artistCredit,null);
  assert.equal(sandbox.processingFee,null);
});
