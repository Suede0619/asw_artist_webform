import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createApp} from '../server/app.mjs';
import {loadConfig} from '../server/config.mjs';

async function curator(t,params={}) {
  const directory=await mkdtemp(join(tmpdir(),'asw-patron-'));
  const config=loadConfig({DATA_DIR:directory,REVIEWER_PASSWORD:'fictional staff member',MAIL_DISABLED:'1',
    CATALOG_ORIGIN:'https://catalog.example.test',MOBILE_VISIT_ENABLED:'1',...params});
  assert.equal(config.catalogDir,null);
  const {app,db}=createApp(config,{serveUi:false});
  const server=app.listen(0,'127.0.0.1');
  await new Promise((ok,reject)=>{server.once('listening',ok);server.once('error',reject);});
  t.after(async()=>{
    await new Promise(done=>server.close(done));
    db.close();
    await rm(directory,{recursive:true,force:true});
  });
  const root='http://127.0.0.1:'+server.address().port+'/api/review';
  const login=await fetch(root+'/login',{method:'POST',headers:{'x-intake-request':'1','content-type':'application/json'},
    body:JSON.stringify({password:'fictional staff member'})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  return {db,root,get:(path='/patrons')=>fetch(root+path,{headers:{cookie}})};
}

test('the curator can read patron totals without exposing private collections, accounts or individual choices',async t=>{
  const {db,root,get}=await curator(t,{ITINERARY_OPENAI_API_KEY:'private-key',MOBILE_AUTH_URL:'https://auth.example.test'});
  assert.equal((await fetch(root+'/patrons')).status,401);
  assert.equal((await (await get('')).json()).patronsEnabled,true);
  assert.equal((await fetch(root+'/patrons',{method:'POST',headers:{'x-intake-request':'1'}})).status,404);
  const before=await (await get()).json();
  assert.deepEqual(before.planning,{accountsWithSaves:0,datedItineraries:0,eventBookmarks:0});
  assert.equal(before.sandboxOrders,null);
  const state=db.prepare('INSERT INTO visit_preferences VALUES(?,1,?,0)');
  state.run('private-buyer',JSON.stringify({
    decisions:{'/taos/whats-on/a':'saved','/santa-fe/whats-on/b':'saved','/taos/whats-on/c':'passed','/taos/galleries/local':'saved'},
    plans:[{input:{date:'2027-01-03'},name:'Personal route'}],
    trips:[{stops:[{day:'2027-02-03'},{day:'2027-02-04'}]},{stops:[]}],
    profile:{name:'Private name'},following:['private-artist'],
  }));
  state.run('private-seller',JSON.stringify({decisions:{'/taos/whats-on/d':'passed'}}));
  state.run('private-customer',JSON.stringify({decisions:{'/taos/art/painting':'saved'}}));
  const work=db.prepare('INSERT INTO visit_works VALUES(?,?,?,?,0,?)');
  for (const [index,visibility] of ['public','private','sale'].entries()) {
    work.run('id-'+index,'private-seller',JSON.stringify({
      title:visibility==='private'?'Private title':'Study '+index,artist:'Test Artist',medium:'Ink',
      notes:'Private notes',provenance:'Private donor',cost:100000,photoIds:['secret-photo'],alt:'Private label',
      email:'private@example.test',acquired:'2026-05-01',
    }),visibility,index);
  }
  db.prepare(`INSERT INTO visit_offers (id,work_id,buyer_id,seller_id,state,turn_id,amount,payment_url,started_at,updated_at)
    VALUES ('private-offer','id-2','private-buyer','private-seller','open','private-seller',999,'secret-payment-url',1,1)`).run();
  const writes=db.prepare('SELECT total_changes() AS count').get().count;
  const response=await get();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{
    catalogOrigin:'https://catalog.example.test',signInAvailable:true,voicePlannerAI:true,
    planning:{accountsWithSaves:2,datedItineraries:2,eventBookmarks:2},
    collection:{private:1,public:1,sale:1},
    offers:{open:1,countered:0,agreed:0,paid:0,complete:0,declined:0,withdrawn:0},
    sandboxOrders:null,
    works:[{title:'Study 2',artist:'Test Artist',medium:'Ink',visibility:'sale'},
      {title:'Study 0',artist:'Test Artist',medium:'Ink',visibility:'public'}],
  });
  assert.equal(db.prepare('SELECT total_changes() AS count').get().count,writes);
});

test('sandbox orders appear only as counts by state',async t=>{
  const {db,get}=await curator(t,{ART_STRIPE_SANDBOX:'1',ART_STRIPE_TEST_KEY:'sk_test_example',ART_STRIPE_TEST_WEBHOOK:'whsec_example'});
  db.prepare(`INSERT INTO applications (id,campaign,status,revision,draft,created_at,updated_at)
    VALUES ('example','artist-pilot','draft',1,'{}',0,0)`).run();
  const add=db.prepare(`INSERT INTO art_sandbox_orders (id,application_id,work_id,buyer_id,seller_account,amount,fee,title,state,created_at)
    VALUES (?,'example',?,'private-buyer','private-seller',500,100,'Private order',?,1)`);
  for (const state of ['paid','expired']) add.run('order-'+state,'item-'+state,state);
  const payload=await (await get()).json();
  assert.deepEqual(payload.sandboxOrders,{reserved:0,paid:1,expired:1});
  assert.doesNotMatch(JSON.stringify(payload),/private-(buyer|seller)|Private order|order-paid|sk_test/);
});

test('the patron overview stays disabled if the patron service is off',async t=>{
  const {get}=await curator(t,{MOBILE_VISIT_ENABLED:'0'});
  assert.equal((await (await get('')).json()).patronsEnabled,false);
  assert.equal((await get()).status,404);
});
