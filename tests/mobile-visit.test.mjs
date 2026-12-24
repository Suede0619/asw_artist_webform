import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { createApp } from '../server/app.mjs';
import { loadConfig } from '../server/config.mjs';
import { planItinerary,itineraryRequest } from '../server/itinerary.mjs';

async function fixture(t) {
  const directory=await mkdtemp(join(tmpdir(),'asw-visit-'));
  const config=loadConfig({DATA_DIR:directory,CATALOG_DIR:directory,MOBILE_VISIT_ENABLED:'1',MAIL_DISABLED:'1'});
  const calls=[];
  const identity=(req,res)=>{
    const id=/^fixture=(seller|buyer|observer)$/.exec(req.headers.cookie||'')?.[1];
    return {
      getSession:async()=>({data:id ? {user:{id,name:id,emailVerified:true}} : null}),
      emailOtp:{sendVerificationOtp:async value=>{calls.push(value);return {data:{success:true}};}},
      signIn:{emailOtp:async ({email,otp})=>{
        if (otp!=='123456')return {error:true};
        res.cookie('fixture',email.split('@')[0]);
        return {data:{user:{email}}};
      }},
      signOut:async()=>{res.clearCookie('fixture');return {data:{success:true}};},
    };
  };
  const state=createApp(config,{serveUi:false,visitorAuth:identity});
  const server=state.app.listen(0,'127.0.0.1');
  await new Promise((done,reject)=>{server.once('listening',done);server.once('error',reject);});
  t.after(async()=>{
    await new Promise(done=>server.close(done));
    state.db.close();
    await rm(directory,{recursive:true,force:true});
  });
  return {
    calls, db:state.db,
    request:(path,{owner,method='GET',json,raw}={})=>fetch('http://127.0.0.1:'+server.address().port+'/api/visit-app'+path,{
      method,headers:{'X-Intake-Request':'1',...(owner?{cookie:'fixture='+owner}:{}),
        ...(raw?{'content-type':'application/octet-stream'}:json?{'content-type':'application/json'}:{})},
      body:raw || (json&&JSON.stringify(json)),
    }),
  };
}

test('sign-in delegates the code and account sync enforces identity and version', async t=>{
  const {request,calls}=await fixture(t);
  const email='seller@example.test';
  assert.equal((await request('/state')).status,401);
  assert.equal((await request('/sign-in/code',{method:'POST',json:{email}})).status,204);
  assert.deepEqual(calls,[{email,type:'sign-in'}]);
  assert.equal((await request('/sign-in',{method:'POST',json:{email,otp:'000000'}})).status,422);
  const verified=await request('/sign-in',{method:'POST',json:{email,otp:'123456'}});
  assert.equal(verified.status,204);
  assert.match(verified.headers.get('set-cookie'),/^fixture=seller;/);
  const state={decisions:{'/taos/galleries/house-of-fire':'saved'},plans:[],
    profile:{name:'A visitor',city:'taos',interests:['Gallery','Event']},following:['a'.repeat(24)],
    trips:[{id:randomUUID(),name:'Weekend',stops:[{href:'/taos/whats-on/example',day:'2027-01-12'}]}]};
  assert.equal((await request('/state',{owner:'buyer',method:'PUT',json:{viewer:'seller',version:0,state}})).status,401);
  const write={owner:'seller',method:'PUT',json:{version:0,state}};
  assert.deepEqual(await (await request('/state',write)).json(),{version:1});
  assert.equal((await request('/state',write)).status,409);
  assert.deepEqual(await (await request('/state',{owner:'seller'})).json(),{version:1,state});
  assert.deepEqual(await (await request('/state',{owner:'buyer'})).json(),{version:0,state:{decisions:{},plans:[]}});
  assert.equal((await request('/sign-out',{owner:'seller',method:'POST',json:{}})).status,204);
});

test('photos follow collection visibility and only offer participants can transfer a work after a test payment',async t=>{
  const {request}=await fixture(t);
  const raw=await sharp({create:{width:1200,height:800,channels:3,background:'#704331'}}).jpeg().toBuffer();
  const upload=await request('/photos',{owner:'seller',method:'POST',raw});
  assert.equal(upload.status,201,await upload.clone().text());
  const {id:photo}=await upload.json();
  const item=randomUUID(), path='/works/'+item;
  const draft={title:'Fictional clay study',visibility:'private',photoIds:[photo],notes:'Private provenance note',cost:3000,acquired:'2026-11-01',provenance:'Private source'};
  assert.equal((await request(path,{owner:'seller',method:'PUT',json:draft})).status,200);
  assert.equal((await request('/photos/'+photo,{owner:'buyer'})).status,404);
  assert.equal((await request('/photos/'+photo,{owner:'seller'})).status,200);
  assert.equal((await request(path,{owner:'buyer',method:'PUT',json:draft})).status,404);
  const market={...draft,visibility:'sale',price:15000,alt:'Fictional clay study',clearance:true};
  assert.equal((await request(path,{owner:'seller',method:'PUT',json:market})).status,200);
  assert.equal((await request('/photos/'+photo,{owner:'buyer'})).status,200);
  const publicWork=(await (await request('/works',{owner:'buyer'})).json()).others[0];
  assert.match(publicWork.collector,/^[a-f0-9]{24}$/);
  for(const key of ['notes','acquired','cost','provenance','owner_id','clearance'])assert.equal(publicWork[key],undefined);
  const start={id:randomUUID(),workId:item,message:'Fictional buyer question',amount:10000};
  const started=await request('/offers',{owner:'buyer',method:'POST',json:start});
  assert.equal(started.status,201);
  const {id}=await started.json();
  assert.equal((await request('/offers/'+id+'/messages',{owner:'observer'})).status,404);
  const step=(owner,action,extra={})=>request('/offers/'+id+'/actions',{owner,method:'POST',
    json:{id:randomUUID(),action,...extra}});
  assert.equal((await step('seller','counter',{amount:12000})).status,204);
  assert.equal((await step('buyer','accept')).status,204);
  assert.equal((await step('seller','link',{url:'https://buy.stripe.com/live_value'})).status,422);
  assert.equal((await step('seller','link',{url:'https://sandbox.square.link/u/preview123'})).status,204);
  assert.equal((await step('seller','link',{url:'https://buy.stripe.com/test_preview123'})).status,204);
  assert.equal((await step('seller','paid')).status,409);
  assert.equal((await step('buyer','paid')).status,204);
  assert.equal((await step('seller','received')).status,204);
  assert.equal((await step('seller','received')).status,409);
  const bought=await (await request('/works',{owner:'buyer'})).json();
  assert.equal(bought.mine[0].id,item);
  assert.equal(bought.mine[0].visibility,'private');
  assert.equal(bought.mine[0].notes,'');
  assert.equal(bought.mine[0].cost,12000);
  assert.notEqual(bought.mine[0].provenance,'Private source');
  assert.equal((await request('/photos/'+photo,{owner:'buyer'})).status,200);
  assert.equal((await request('/photos/'+photo,{owner:'observer'})).status,404);
  assert.equal((await (await request('/offers',{owner:'buyer'})).json())[0].state,'complete');
});

test('advanced route uses visitor starting point and keeps a requested first stop inside hours',async()=>{
  const input=itineraryRequest.parse({date:'2026-12-09',startTime:'12:00',hours:'2.5',interest:'art',transport:'walk',
    location:[36.4070,-105.5734],priority:['wilder','harwood'],first:'wilder',afternoonCutoff:true});
  const route=await planItinerary(input,{}, {now:new Date('2026-12-06T12:00:00Z')});
  assert.equal(route.origin,'Your location');
  assert.deepEqual(route.originPoint,input.location);
  assert.equal(route.stops[0].id,'wilder');
  assert.ok(route.stops.every(stop=>stop.point.length===2 && stop.time>='12:00' && stop.endTime<='14:30'));
  assert.equal(new URL(route.map).searchParams.get('origin'),'36.407,-105.5734');
});

test('signed-in routes preserve duration, catalog references and interests without storing location or notes',async t=>{
  const {request}=await fixture(t);
  const input=itineraryRequest.parse({date:'2026-12-19',startTime:'10:00',hours:'8',interests:['art','galleries','experiences'],
    preference:'Include lunch',transport:'drive',location:[36.407,-105.5734]});
  const plan=await planItinerary(input,{}, {now:new Date('2026-12-18T15:00:00Z')});
  assert.ok(plan.stops.length>3);
  const state={decisions:{},plans:[{id:randomUUID(),name:'Saturday',input,plan}],
    trips:[{id:randomUUID(),name:'Art walk',stops:[
      {day:input.date,href:'/taos/artists/artist-a',destination:'studio',duration:45},
      {day:input.date,href:'/taos/artists/artist-a/painting',destination:'/taos/galleries/house-of-fire',duration:30}]}]};
  const write=version=>request('/state',{owner:'buyer',method:'PUT',json:{version,state}});
  const response=await write(0);
  assert.equal(response.status,200,await response.text());
  const stored=(await (await request('/state',{owner:'buyer'})).json()).state;
  assert.deepEqual(stored.trips,state.trips);
  const record=stored.plans[0];
  assert.deepEqual(record.input.interests,input.interests);
  assert.equal(record.plan.stops.length,plan.stops.length);
  assert.ok(record.plan.stops.some(stop=>stop.href?.includes('/food/')));
  assert.equal(record.input.preference,undefined);
  assert.equal(record.input.location,undefined);
  assert.equal(record.plan.map,undefined);
  assert.equal(record.plan.originPoint,undefined);
  const extraStops=[...stored.trips[0].stops,{day:'2026-12-20',href:'/taos/whats-on/example'}];
  state.plans=[{...record,extraStops}];
  assert.equal((await write(1)).status,200);
  const updated=await (await request('/state',{owner:'buyer'})).json();
  assert.deepEqual(updated.state.plans,[{...record,extraStops}]);
  assert.deepEqual(updated.state.trips,stored.trips);
  state.plans[0].extraStops=[{...extraStops[0],destination:'123 Example St'}];
  assert.equal((await write(2)).status,400);
  state.plans[0].extraStops=Array(61).fill(extraStops[0]);
  assert.equal((await write(2)).status,400);
  state.plans[0].extraStops=extraStops;
  state.trips[0].stops[0].destination='123 Example St';
  assert.equal((await write(2)).status,400);
  delete state.trips[0].stops[0].destination;
  state.trips[0].stops[0].href='https://example.test/taos/artists/artist-a';
  assert.equal((await write(2)).status,400);
});
