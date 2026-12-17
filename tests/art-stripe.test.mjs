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
import { createPublicationFeed } from '../server/publications.mjs';

test('artwork checkout reserves one work, splits the approved price and reconciles signed test payments',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'asw-art-stripe-'));
  const config=loadConfig({
    DATA_DIR:directory, PUBLIC_URL:'https://preview.example.test', MAIL_DISABLED:'1',
    MOBILE_VISIT_ENABLED:'1',ART_STRIPE_SANDBOX:'1',ART_STRIPE_TEST_KEY:'sk_test_fixture',
    ART_STRIPE_TEST_WEBHOOK:'whsec_fixture',
  });
  const db=createStore(config);
  const work=randomUUID(), otherWork=randomUUID();
  await db.prepare("INSERT INTO applications (id,email,campaign,status,revision,draft,created_at,updated_at,first_submitted_at) VALUES ('artist','seller@example.test','test','published',1,'{}',0,0,1)").run();
  await db.prepare("INSERT INTO publications (app_id,slug,data,revision,published_at) VALUES ('artist','example-artist',?,1,0)")
    .run(JSON.stringify({market:'santa-fe',slug:'example-artist',works:[work,otherWork].map((id,index)=>({
      id,seller:'artist',title:'A test study '+index,price:{currency:'USD',amountMinor:10003},
    }))}));
  const app=express();
  const router=express.Router();
  let session, stripeFields, stripeKey, sessionCount=0, transfers=0;
  const identity=async req=>{
    const id=req.get('X-Fixture-Member');
    return id ? {id,email:id+'@example.test'} : null;
  };
  const member=async (req,res,next)=>{
    res.locals.visitor=await identity(req);
    if(!res.locals.visitor) return res.sendStatus(401);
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
      session={id:'cs_test_fixture_'+ ++sessionCount,livemode:false,status:'open',url:'https://checkout.stripe.com/test',
        client_reference_id:stripeFields.get('client_reference_id'),metadata:{art_order:stripeFields.get('metadata[art_order]')}};
      return Response.json(session);
    }
    if(name==='checkout/sessions/'+session?.id) return Response.json(session);
    if(name==='charges/ch_fixture') return Response.json({id:'ch_fixture',paid:true,livemode:false,currency:'usd',
      payment_intent:'pi_fixture',amount:10803,balance_transaction:{currency:'usd',amount:10803,fee:343,net:10460}});
    if(name==='transfers') {
      transfers++;
      assert.equal(options.headers['Idempotency-Key'],'asw-art-credit-'+session.metadata.art_order);
      assert.equal(options.body.get('source_transaction'),'ch_fixture');
      assert.equal(options.body.get('amount'),'8459');
      assert.equal(options.body.get('destination'),'acct_fixture');
      return Response.json({id:'tr_test',source_transaction:'ch_fixture',destination:'acct_fixture',amount:8459,
        currency:'usd',livemode:false,metadata:{art_order:session.metadata.art_order}});
    }
    throw new Error('Unexpected provider call '+name);
  }
  const feed=createPublicationFeed(db,{sandbox:true});
  installArtStripe({app,router,config,db,member,identity,onInventoryChange:feed.invalidate,requireRate:async()=>{},fetcher});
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
  const request=(path,owner,body,cookie)=>fetch(origin+path,{
    method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(owner?{'X-Fixture-Member':owner}:{}),...(cookie?{cookie}:{})},
    body:body&&JSON.stringify(body),
  });
  assert.equal((await request('/onboard','buyer',{})).status,403);
  assert.equal((await request('/onboard','seller',{})).status,200);
  const purchase={artist:'example-artist',work};
  const available=await request('/availability/example-artist/'+work,null);
  assert.deepEqual(await available.json(),{state:'ready',amount:10003});
  assert.equal((await request('/checkout','buyer',{...purchase,amount:1})).status,409);
  assert.equal(sessionCount,0);
  const [checkout,competing]=await Promise.all([request('/checkout','buyer',purchase),request('/checkout','observer',purchase)]);
  const winner=checkout.ok?'buyer':'observer';
  const successful=checkout.ok?checkout:competing;
  assert.equal((checkout.ok?competing:checkout).status,409);
  assert.equal(successful.status,200,await successful.clone().text());
  assert.deepEqual(await successful.json(),{url:'https://checkout.stripe.com/test',amount:10003,fee:2001,artist:8002});
  assert.equal(stripeFields.get('automatic_tax[enabled]'),'true');
  assert.equal(stripeFields.get('line_items[0][price_data][tax_behavior]'),'exclusive');
  assert.equal(stripeFields.get('billing_address_collection'),'required');
  assert.equal(stripeFields.get('payment_intent_data[application_fee_amount]'),null);
  assert.equal(stripeFields.get('allowed_payment_method_types[0]'),'card');
  assert.equal(stripeFields.get('payment_intent_data[transfer_data][destination]'),null);
  assert.match(stripeKey,/^asw-art-sandbox-/);
  assert.match(stripeFields.get('success_url'),/\/santa-fe\/artists\/example-artist\/[^/]+\?order=[a-f0-9-]+&checkout=returned$/);
  const returnPath='/return/'+session.metadata.art_order;
  assert.equal((await request(returnPath,'seller')).status,404);
  assert.equal((await (await request(returnPath,winner)).json()).state,'reserved');
  const webhook=(signature,body)=>fetch(origin+'/webhook',{method:'POST',
    headers:{'Content-Type':'application/json','Stripe-Signature':signature},body});
  const paid={...session,status:'complete',payment_status:'paid',amount_total:10803,amount_subtotal:10003,currency:'usd',
    automatic_tax:{status:'complete'},total_details:{amount_tax:800},payment_intent:{id:'pi_fixture',latest_charge:'ch_fixture'}};
  session={...paid,amount_total:10003};
  assert.equal((await (await request(returnPath,winner)).json()).state,'reserved');
  session={...paid,automatic_tax:{status:'failed'}};
  assert.equal((await (await request(returnPath,winner)).json()).state,'reserved');
  session=paid;
  const event=JSON.stringify({livemode:false,type:'checkout.session.completed',data:{object:paid}});
  assert.equal((await webhook('invalid',event)).status,400);
  const time=Math.floor(Date.now()/1000);
  const sign=createHmac('sha256','whsec_fixture').update(time+'.'+event).digest('hex');
  for(let retry=0;retry<2;retry++) assert.equal((await webhook('t='+time+',v1='+sign,event)).status,204);
  const orders=await (await request('/orders',winner)).json();
  assert.equal(orders.length,1);
  assert.equal(orders[0].state,'paid');
  assert.equal(orders[0].tax,800);
  assert.equal(orders[0].total,10803);
  assert.equal(transfers,1);
  assert.equal((await db.prepare('SELECT transfer_id FROM art_settlements').get()).transfer_id,'tr_test');
  assert.equal((await (await request(returnPath,winner)).json()).total,10803);
  assert.deepEqual(await (await request('/orders','seller')).json(),[]);
  assert.equal(feed.read()[0].works[0].availability,'sold');
  assert.equal((await (await request('/availability/example-artist/'+work,null)).json()).state,'sold');
  const guestCheckout=await request('/checkout',null,{...purchase,work:otherWork,amount:10003});
  assert.equal(guestCheckout.status,200,await guestCheckout.clone().text());
  const guestCookie=guestCheckout.headers.get('set-cookie');
  assert.match(guestCookie,/HttpOnly/);
  assert.match(guestCookie,/SameSite=Lax/);
  const guestReturn='/return/'+session.metadata.art_order;
  assert.equal((await request(guestReturn,null)).status,404);
  assert.equal((await (await request(guestReturn,null,undefined,guestCookie.split(';')[0])).json()).state,'reserved');
  const returnOwner=guestCookie.split(';')[0];
  assert.equal((await (await request('/availability/example-artist/'+otherWork,null,undefined,returnOwner)).json()).state,'resume');
  session={...session,status:'expired'};
  assert.equal((await (await request(guestReturn,null,undefined,returnOwner)).json()).state,'expired');
  const next=await request('/checkout','buyer',{...purchase,work:otherWork,amount:10003});
  assert.equal(next.status,200,await next.clone().text());
});
