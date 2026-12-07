import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import express from 'express';
import { installArtStripe } from '../server/art-stripe.mjs';
import { loadConfig } from '../server/config.mjs';
import { createStore } from '../server/store.mjs';

test('artwork checkout reserves one work, splits the approved price and reconciles signed test payments',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'asw-art-stripe-'));
  const config=loadConfig({
    DATA_DIR:directory, PUBLIC_URL:'https://preview.example.test', MAIL_DISABLED:'1',
    MOBILE_VISIT_ENABLED:'1',ART_STRIPE_SANDBOX:'1',ART_STRIPE_TEST_KEY:'sk_test_fixture',
    ART_STRIPE_TEST_WEBHOOK:'whsec_fixture',
  });
  const db=createStore(config);
  const work=randomUUID();
  await db.prepare("INSERT INTO applications (id,email,campaign,status,revision,draft,created_at,updated_at,first_submitted_at) VALUES ('artist','seller@example.test','test','published',1,'{}',0,0,1)").run();
  await db.prepare("INSERT INTO publications (app_id,slug,data,revision,published_at) VALUES ('artist','example-artist',?,1,0)")
    .run(JSON.stringify({works:[{id:work,seller:'artist',title:'A test study',price:{currency:'USD',amountMinor:10003}}]}));
  const app=express();
  const router=express.Router();
  let session, stripeFields, stripeKey;
  const member=(req,res,next)=>{
    const id=req.get('X-Fixture-Member');
    if(!id) return res.sendStatus(401);
    res.locals.visitor={id,email:id+'@example.test'};
    next();
  };
  async function fetcher(url,options) {
    const name=new URL(url).pathname.slice(4);
    if(name==='accounts') return Response.json({id:'acct_fixture'});
    if(name==='accounts/acct_fixture') return Response.json({charges_enabled:true,payouts_enabled:true});
    if(name==='account_links') return Response.json({url:'https://connect.stripe.com/setup/fixture'});
    if(name==='checkout/sessions' && options.method==='POST') {
      stripeFields=options.body;
      stripeKey=options.headers['Idempotency-Key'];
      session={id:'cs_test_fixture',livemode:false,status:'open',url:'https://checkout.stripe.com/test',
        client_reference_id:stripeFields.get('client_reference_id'),metadata:{art_order:stripeFields.get('metadata[art_order]')}};
      return Response.json(session);
    }
    if(name==='checkout/sessions/cs_test_fixture') return Response.json(session);
    throw new Error('Unexpected provider call '+name);
  }
  installArtStripe({app,router,config,db,member,requireRate:async()=>{},fetcher});
  app.use('/api/visit-app',express.json(),router);
  app.use((error,_req,res,_next)=>res.status(error.status||500).json({message:error.message}));
  const server=app.listen(0,'127.0.0.1');
  await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
  t.after(async()=>{
    await new Promise(done=>server.close(done));
    await db.close();
    await rm(directory,{recursive:true,force:true});
  });
  const origin='http://127.0.0.1:'+server.address().port+'/api/visit-app/art-stripe';
  const request=(path,owner,body)=>fetch(origin+path,{
    method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(owner?{'X-Fixture-Member':owner}:{})},
    body:body&&JSON.stringify(body),
  });
  assert.equal((await request('/onboard','buyer',{})).status,403);
  assert.equal((await request('/onboard','seller',{})).status,200);
  const purchase={artist:'example-artist',work};
  assert.equal((await request('/checkout',null,purchase)).status,401);
  const checkout=await request('/checkout','buyer',purchase);
  assert.equal(checkout.status,200,await checkout.clone().text());
  assert.deepEqual(await checkout.json(),{url:'https://checkout.stripe.com/test',amount:10003,fee:2001,artist:8002});
  assert.equal(stripeFields.get('payment_intent_data[application_fee_amount]'),'2001');
  assert.equal(stripeFields.get('payment_intent_data[transfer_data][destination]'),'acct_fixture');
  assert.match(stripeKey,/^asw-art-sandbox-/);
  assert.equal((await request('/checkout','observer',purchase)).status,409);
  const webhook=(signature,body)=>fetch(origin+'/webhook',{method:'POST',
    headers:{'Content-Type':'application/json','Stripe-Signature':signature},body});
  const paid={...session,status:'complete',payment_status:'paid',amount_total:10003,currency:'usd'};
  const event=JSON.stringify({livemode:false,type:'checkout.session.completed',data:{object:paid}});
  assert.equal((await webhook('invalid',event)).status,400);
  const time=Math.floor(Date.now()/1000);
  const sign=createHmac('sha256','whsec_fixture').update(time+'.'+event).digest('hex');
  for(let retry=0;retry<2;retry++) assert.equal((await webhook('t='+time+',v1='+sign,event)).status,204);
  const orders=await (await request('/orders','buyer')).json();
  assert.equal(orders.length,1);
  assert.equal(orders[0].state,'paid');
  assert.deepEqual(await (await request('/orders','observer')).json(),[]);
});
