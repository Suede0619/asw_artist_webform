import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express from 'express';
import { z } from 'zod';
import { IntakeError } from './errors.mjs';
import { sameSecret } from './security.mjs';

const uuid=z.uuid();
const slug=z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(110);
const stripeAccount=/^acct_[A-Za-z0-9]+$/;
const checkoutId=/^cs_test_[A-Za-z0-9_]+$/;

export const artSplit=amount=>{
  if(!Number.isInteger(amount)||amount<100||amount>10000000) throw new IntakeError(422,'The approved price is outside the test range.');
  const fee=Math.round(amount/5);
  return {fee,artist:amount-fee};
};

export function installArtStripe({ app, router, config, db, member, requireRate, fetcher=fetch }) {
  const settings=config.artStripe;
  if (!settings || config.publicUrl === 'https://artsouthwest.com') return;
  if (db.sqlite) db.sqlite.exec(readFileSync(new URL('./schema/005-art-stripe-sandbox.sql',import.meta.url),'utf8'));
  const base=config.publicUrl;
  async function stripe(path,{fields,idempotency}={}) {
    const response=await fetcher('https://api.stripe.com/v1/'+path,{
      method:fields?'POST':'GET',headers:{Authorization:'Bearer '+settings.key,
        ...(fields?{'Content-Type':'application/x-www-form-urlencoded'}:{}),
        ...(idempotency?{'Idempotency-Key':idempotency}:{})},
      body:fields&&new URLSearchParams(fields),signal:AbortSignal.timeout(13000),
    });
    if (!response.ok) throw new IntakeError(502,'Stripe sandbox could not complete the request. Try again.');
    return response.json();
  }
  function verifiedUrl(value,hosts) {
    try {
      const url=new URL(value);
      if (url.protocol==='https:' && !url.username && !url.password && hosts.includes(url.host)) return url.href;
    } catch {}
    throw new IntakeError(502,'Stripe did not return a sandbox link.');
  }
  const sellerByOwner=owner=>db.prepare('SELECT * FROM art_seller_accounts WHERE visitor_id=?').get(owner);
  router.get('/art-stripe/status',member,async (_req,res)=>{
    const entry=await sellerByOwner(res.locals.visitor.id);
    if(!entry)return res.json({state:'not_started'});
    const account=await stripe('accounts/'+entry.stripe_account);
    res.json({state:account.charges_enabled && account.payouts_enabled?'ready':'needs_information'});
  });
  router.post('/art-stripe/onboard',member,async (req,res)=>{
    await requireRate(req,'art-sandbox-onboarding',8);
    const visitor=res.locals.visitor;
    const application=visitor.email && await db.prepare(
      'SELECT id FROM applications WHERE LOWER(email)=? AND first_submitted_at IS NOT NULL').get(visitor.email);
    if (!application) throw new IntakeError(403,'Sign in with the verified email you used for artist intake.');
    let entry=await sellerByOwner(visitor.id);
    if (!entry) {
      const account=await stripe('accounts',{idempotency:'asw-test-seller-'+application.id,fields:{
        type:'express',country:'US',email:visitor.email,
        'capabilities[card_payments][requested]':'true','capabilities[transfers][requested]':'true',
      }});
      if(!stripeAccount.test(account.id))throw new IntakeError(502,'Stripe did not return a connected account.');
      await db.prepare(`INSERT INTO art_seller_accounts(application_id,visitor_id,stripe_account) VALUES(?,?,?)
        ON CONFLICT(application_id) DO NOTHING`).run(application.id,visitor.id,account.id);
      entry=await sellerByOwner(visitor.id);
    }
    if(!entry || entry.application_id!==application.id) throw new IntakeError(409,'This artist intake already has another account connection.');
    const accountLink=await stripe('account_links',{fields:{account:entry.stripe_account,type:'account_onboarding',
      refresh_url:base+'/saved#stripe-retry',return_url:base+'/saved#stripe-return'}});
    res.json({url:verifiedUrl(accountLink.url,['connect.stripe.com'])});
  });

  const orderById=id=>db.prepare('SELECT * FROM art_sandbox_orders WHERE id=?').get(id);
  async function reconcile(session) {
    if (!checkoutId.test(session.id||'') || !uuid.safeParse(session.metadata?.art_order).success || session.livemode!==false) return;
    await db.transaction(async ()=>{
      const row=await orderById(session.metadata.art_order);
      if (!row || row.state!=='reserved' || (row.checkout_id&&row.checkout_id!==session.id) ||
          session.client_reference_id!==row.id) return;
      if (session.status==='expired') {
        await db.prepare("UPDATE art_sandbox_orders SET state='expired',checkout_id=? WHERE id=? AND state='reserved'").run(session.id,row.id);
      }
      if (session.status==='complete' && session.payment_status==='paid' && session.currency==='usd' && session.amount_total===row.amount) {
        await db.prepare("UPDATE art_sandbox_orders SET state='paid',checkout_id=? WHERE id=? AND state='reserved'").run(session.id,row.id);
      }
    });
  }
  app.post('/api/visit-app/art-stripe/webhook',express.raw({type:'application/json',limit:'128kb',inflate:false}),async (req,res)=>{
    const signature=(req.get('Stripe-Signature')||'').split(',').map(entry=>entry.split('=',2));
    const stamp=signature.find(([key])=>key==='t')?.[1];
    if (!Buffer.isBuffer(req.body)||!/^\d+$/.test(stamp||'')||Math.abs(Date.now()/1000-Number(stamp))>300) {
      throw new IntakeError(400,'Invalid Stripe signature.');
    }
    const expected=createHmac('sha256',settings.webhook).update(stamp+'.').update(req.body).digest('hex');
    if (!signature.some(([key,value])=>key==='v1'&&value&&sameSecret(expected,value))) throw new IntakeError(400,'Invalid Stripe signature.');
    const event=JSON.parse(req.body);
    if (event.livemode===false && ['checkout.session.completed','checkout.session.expired'].includes(event.type)) {
      await reconcile(event.data.object);
    }
    res.sendStatus(204);
  });

  router.get('/art-stripe/orders',member,async (_req,res)=>{
    const rows=await db.prepare(`SELECT id,title,amount,fee,state,checkout_id FROM art_sandbox_orders WHERE buyer_id=? ORDER BY created_at DESC LIMIT 50`)
      .all(res.locals.visitor.id);
    for (const row of rows.filter(row=>row.state==='reserved' && row.checkout_id).slice(0,3)) {
      try {
        await reconcile(await stripe('checkout/sessions/'+row.checkout_id));
        row.state=(await orderById(row.id)).state;
      } catch {}
    }
    res.json(rows.map(({id,title,amount,fee,state})=>({id,title,amount,fee,artist:amount-fee,state})));
  });

  router.post('/art-stripe/checkout',member,async (req,res)=>{
    await requireRate(req,'art-sandbox-checkout',12);
    const buyer=res.locals.visitor.id;
    const {artist,work}=z.object({artist:slug,work:uuid}).parse(req.body);
    const record=await db.prepare(`SELECT p.app_id,p.data,s.stripe_account,s.visitor_id FROM publications p JOIN art_seller_accounts s
      ON p.app_id=s.application_id WHERE p.slug=?`).get(artist);
    const item=record && JSON.parse(record.data).works.find(entry=>entry.id===work && entry.seller==='artist');
    if (!item || item.price?.currency!=='USD' || record.visitor_id===buyer) throw new IntakeError(404,'This artwork is unavailable for sandbox checkout.');
    const amount=item.price.amountMinor;
    const {fee}=artSplit(amount);
    const account=await stripe('accounts/'+record.stripe_account);
    if (!account.charges_enabled || !account.payouts_enabled) throw new IntakeError(409,'The artist needs to complete Stripe sandbox onboarding.');
    const activeOrder=db.prepare(`SELECT * FROM art_sandbox_orders WHERE application_id=? AND work_id=? AND state IN ('reserved','paid')`);
    const existing=await activeOrder.get(record.app_id,work);
    if(existing?.state==='reserved' && existing.checkout_id) {
      await reconcile(await stripe('checkout/sessions/'+existing.checkout_id));
    }
    await db.prepare(`INSERT INTO art_sandbox_orders (id,application_id,work_id,buyer_id,seller_account,amount,fee,title,state,created_at)
      VALUES(?,?,?,?,?,?,?,?,'reserved',?) ON CONFLICT DO NOTHING`)
      .run(randomUUID(),record.app_id,work,buyer,record.stripe_account,amount,fee,item.title,Date.now());
    const order=await activeOrder.get(record.app_id,work);
    if(!order || order.buyer_id!==buyer || order.state==='paid') {
      throw new IntakeError(409,'This work already has an active test purchase.');
    }
    const session=order.checkout_id ? await stripe('checkout/sessions/'+order.checkout_id) :
      await stripe('checkout/sessions',{idempotency:'asw-art-sandbox-'+order.id,fields:{
        mode:'payment','payment_method_types[0]':'card',client_reference_id:order.id,
        success_url:base+'/saved#stripe-success',cancel_url:base+'/saved#stripe-canceled',
        'line_items[0][quantity]':'1','line_items[0][price_data][currency]':'usd',
        'line_items[0][price_data][unit_amount]':order.amount,'line_items[0][price_data][product_data][name]':order.title,
        'metadata[art_order]':order.id,'payment_intent_data[application_fee_amount]':order.fee,
        'payment_intent_data[transfer_data][destination]':order.seller_account,
      }});
    if (!checkoutId.test(session.id||'') || session.livemode!==false) throw new IntakeError(502,'Stripe did not return a test session.');
    await db.prepare('UPDATE art_sandbox_orders SET checkout_id=? WHERE id=? AND checkout_id IS NULL').run(session.id,order.id);
    if(session.status!=='open') {await reconcile(session);throw new IntakeError(409,'Refresh your purchases and try again.');}
    res.json({url:verifiedUrl(session.url,['checkout.stripe.com']),amount:order.amount,fee:order.fee,artist:order.amount-order.fee});
  });
}
