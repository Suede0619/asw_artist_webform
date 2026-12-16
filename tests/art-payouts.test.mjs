import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createArtistPayouts } from '../server/art-payouts.mjs';
import { loadConfig } from '../server/config.mjs';
import { createStore } from '../server/store.mjs';

async function setup(t) {
  const data=await mkdtemp(join(tmpdir(),'asw-test-payouts-'));
  const email='fixture@example.test';
  const config=loadConfig({DATA_DIR:data,ARTIST_PILOT_EMAILS:email,MAIL_DISABLED:'1',
    CATALOG_ORIGIN:'https://catalog.example.test',ART_STRIPE_TEST_KEY:'sk_test_fixture',
    ART_STRIPE_TEST_WEBHOOK:'whsec_fixture',MOBILE_VISIT_ENABLED:'1',ART_STRIPE_SANDBOX:'1'});
  const db=createStore(config);
  t.after(async()=>{await db.close(); await rm(data,{recursive:true,force:true});});
  const id=randomUUID();
  await db.prepare(`INSERT INTO applications (id,email,campaign,status,revision,draft,created_at,updated_at,first_submitted_at)
    VALUES (?,?,'artist-pilot','submitted',1,'{}',0,0,?)`).run(id,email,Date.now());
  return {config,db,id,email};
}

test('Stripe test setup creates one V2 account, waits for verification and checks both sides of a $1 payment',async t=>{
  const {db,id,email,config}=await setup(t);
  const orderId=randomUUID();
  const account='acct_fixture';
  let ready=false, net=80, created=0;
  const payout=createArtistPayouts({db,config,fetcher:async (url,options)=>{
    const path=new URL(url).pathname;
    if (path==='/v2/core/accounts') {
      created++;
      const fields=JSON.parse(options.body);
      assert.equal(fields.dashboard,'none');
      assert.equal(fields.metadata.application,id);
      assert.notEqual(fields.contact_email,email);
      assert.equal(fields.configuration.recipient.capabilities.stripe_balance.stripe_transfers.requested,true);
      return Response.json({id:account,livemode:false});
    }
    if (path==='/v1/accounts/'+account+'/external_accounts') {
      assert.equal(options.body.get('external_account'),'btok_us');
      return Response.json({livemode:false});
    }
    if (path==='/v1/accounts/'+account) return Response.json({id:account,charges_enabled:ready,payouts_enabled:ready});
    if (path==='/v1/balance') {
      assert.equal(options.headers['Stripe-Account'],account);
      return Response.json({available:[{currency:'usd',amount:0}],pending:[{currency:'usd',amount:80}]});
    }
    if (path==='/v1/checkout/sessions/cs_test_fixture') return Response.json({
      livemode:false,id:'cs_test_fixture',client_reference_id:orderId,status:'complete',payment_status:'paid',
      amount_total:100,currency:'usd',metadata:{art_order:orderId},payment_intent:{latest_charge:'ch_fixture'},
    });
    if (path==='/v1/charges/ch_fixture') return Response.json({
      livemode:false,amount:100,currency:'usd',paid:true,transfer:{destination:account,amount:100,destination_payment:'py_fixture'},
      balance_transaction:{currency:'usd',fee:33},application_fee:{account,amount:20},
    });
    if (path==='/v1/charges/py_fixture') {
      assert.equal(options.headers['Stripe-Account'],account);
      return Response.json({livemode:false,amount:100,paid:true,
        balance_transaction:{currency:'usd',fee:20,net,status:'pending',available_on:1800000000}});
    }
    throw Error('Unexpected provider endpoint');
  }});
  assert.equal((await payout.status(id)).state,'not_started');
  assert.equal((await payout.start(id,{mode:'test'})).state,'needs_information');
  ready=true;
  assert.equal((await payout.status(id)).state,'ready');
  await assert.rejects(payout.start(id,{mode:'hosted'}),{status:409});
  assert.equal(created,1);
  await db.prepare(`INSERT INTO art_sandbox_orders
    (id,application_id,work_id,buyer_id,seller_account,amount,fee,title,state,checkout_id,created_at)
    VALUES (?,?,?,'guest',?,100,20,'Test work','paid','cs_test_fixture',?)`).run(orderId,id,randomUUID(),account,Date.now());
  const result=await payout.status(id);
  assert.equal(result.pending,80);
  assert.equal(result.orders.length,1);
  const [purchase]=result.orders;
  assert.equal(purchase.verified,true);
  assert.equal(purchase.transferred,80);
  assert.equal(purchase.processingFee,33);
  assert.equal(purchase.platformNet,-13);
  assert.equal(purchase.transferred+purchase.platformNet+purchase.processingFee,purchase.amount);
  net=79;
  const [mismatch]=(await payout.status(id)).orders;
  assert.equal(mismatch.verified,false);
  assert.equal(mismatch.transferred,null);
});

test('hosted setup returns only Stripe links and cannot operate with a live key or outside pilot mode',async t=>{
  const {db,id,config}=await setup(t);
  for(const override of [{artistPilot:false},{artStripe:{key:'sk_live_fixture'}},{catalogOrigin:'https://artsouthwest.com'}]) {
    const disabled=createArtistPayouts({db,config:{...config,...override}});
    assert.equal((await disabled.status(id)).state,'unavailable');
    await assert.rejects(disabled.start(id),{status:503});
  }
  let link='https://example.test/other';
  const payouts=createArtistPayouts({db,config,fetcher:async (url,options)=>{
    const body=JSON.parse(options.body);
    if (url.endsWith('/v2/core/accounts')) {
      assert.equal(body.dashboard,'express');
      assert.equal(body.identity.attestations,undefined);
      return Response.json({id:'acct_fixture',livemode:false});
    }
    assert.ok(url.endsWith('/v2/core/account_links'));
    assert.equal(body.use_case.account_onboarding.return_url,config.publicUrl+'/apply?manage=1&stripe=return');
    return Response.json({url:link,livemode:false});
  }});
  await assert.rejects(payouts.start(id),{status:502});
  link='https://connect.stripe.com/fixture';
  assert.equal((await payouts.start(id)).url,link);
});
