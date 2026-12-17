import { createHmac, randomUUID } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { IntakeError } from './errors.mjs';
import { cookie, digest, HOUR, sameSecret, secret } from './security.mjs';
import { artistCatalogUrl } from '../shared/intake.mjs';
import { sandboxClient } from './art-payouts.mjs';
import { paidAmounts, settleOrder, settledOrder } from './art-settlements.mjs';
import { createCommissionService } from './commission.mjs';
import { SELLER_VERSION } from '../shared/seller.mjs';
import { queueSaleNotice } from './mail.mjs';
export { createArtistPayouts } from './art-payouts.mjs';

const uuid=z.uuid();
const slug=z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(110);
const stripeAccount=/^acct_[A-Za-z0-9]+$/;
const checkoutId=/^cs_test_[A-Za-z0-9_]+$/;
const checkoutInput=z.object({artist:slug,work:uuid,amount:z.number().int().optional()});
const guestCookie='asw_art_checkout';

export const artSplit=amount=>{
  if(!Number.isInteger(amount)||amount<100||amount>10000000) throw new IntakeError(422,'The approved price is outside the test range.');
  const fee=Math.round(amount/5);
  return {fee,artist:amount-fee};
};

export function installArtStripe({ app, router, config, db, member, identity, requireRate, onInventoryChange, fetcher=fetch }) {
  const settings=config.artStripe;
  if (!settings || config.publicUrl === 'https://artsouthwest.com') return;
  const base=config.publicUrl;
  const commissions=config.artistPilot && createCommissionService({db,config,fetcher});
  const totals=row=>row.tax==null ? {} : {tax:row.tax,total:row.amount+row.tax};
  const stripe=sandboxClient(settings,fetcher);
  function verifiedUrl(value,hosts) {
    try {
      const url=new URL(value);
      if (url.protocol==='https:' && !url.username && !url.password && hosts.includes(url.host)) return url.href;
    } catch {}
    throw new IntakeError(502,'Stripe did not return a sandbox link.');
  }
  const sellerByOwner=owner=>db.prepare('SELECT * FROM art_seller_accounts WHERE visitor_id=?').get(owner);
  const guestId=token=>token ? 'guest:'+digest(token) : null;
  async function buyer(req,res,create=false) {
    const user=await identity(req,res,true);
    let token=cookie(req,guestCookie);
    if (!user && !token && create) {
      token=secret();
      res.cookie(guestCookie,token,{httpOnly:true,secure:config.secureCookie,sameSite:'lax',path:'/',maxAge:7*24*HOUR});
    }
    return { user, guest:guestId(token), id:user?.id || guestId(token) };
  }
  const owns=(owner,order)=>Boolean(order && (order.buyer_id===owner.id || order.buyer_id===owner.guest));
  router.get('/art-stripe/status',member,async (_req,res)=>{
    const entry=await sellerByOwner(res.locals.visitor.id);
    if(!entry)return res.json({state:'not_started'});
    const account=await stripe('accounts/'+entry.stripe_account);
    res.json({state:account.charges_enabled && account.payouts_enabled?'ready':'needs_information'});
  });
  router.post('/art-stripe/onboard',member,async (req,res)=>{
    await requireRate(req,'art-sandbox-onboarding',8);
    if(config.artistPilot) throw new IntakeError(409,'Complete test payouts from your artist dashboard.');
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

  const orderById=id=>db.prepare(settledOrder+' WHERE o.id=?').get(id);
  const activeOrder=db.prepare(`SELECT * FROM art_sandbox_orders WHERE application_id=? AND work_id=? AND state IN ('reserved','paid')`);
  const sellerListing=db.prepare(`SELECT p.app_id,p.data,s.stripe_account,s.visitor_id FROM publications p JOIN art_seller_accounts s
    ON p.app_id=s.application_id WHERE p.slug=?`);
  async function listing(artist,work) {
    const record=await sellerListing.get(artist);
    const profile=record && JSON.parse(record.data);
    const item=profile?.works.find(entry=>entry.id===work && entry.seller==='artist' && entry.availability!=='sold');
    if (!item || item.price?.currency!=='USD' || !Number.isInteger(item.price.amountMinor) ||
        item.price.amountMinor<100 || item.price.amountMinor>10000000) return null;
    if (config.artistPilot) {
      // A draft edit must not change the signed terms of the active publication.
      const signed=await db.prepare(`SELECT agreement FROM artist_approvals WHERE app_id=? AND published_at IS NOT NULL
        ORDER BY revision DESC LIMIT 1`).get(record.app_id);
      const agreement=signed?.agreement && JSON.parse(signed.agreement);
      if (agreement?.version!==SELLER_VERSION || !agreement.works.some(w=>w.id===work && w.seller==='artist' &&
          w.amount===item.price.amountMinor)) return null;
      const notice=await db.prepare('SELECT due_at FROM artist_delistings WHERE app_id=? AND work_id=?').get(record.app_id,work);
      if (notice) {
        if (notice.due_at<=Date.now()) return null;
        record.due=notice.due_at;
      }
    }
    return {record,profile,item};
  }
  async function sellerReady(record) {
    const account=await stripe('accounts/'+record.stripe_account);
    return Boolean(account.charges_enabled && account.payouts_enabled);
  }
  async function reconcile(session) {
    if (!checkoutId.test(session.id||'') || !uuid.safeParse(session.metadata?.art_order).success || session.livemode!==false) return;
    const sold=await db.transaction(async ()=>{
      const row=await orderById(session.metadata.art_order);
      if (!row || row.state!=='reserved' || (row.checkout_id&&row.checkout_id!==session.id) ||
          session.client_reference_id!==row.id) return;
      if (session.status==='expired') {
        await db.prepare("UPDATE art_sandbox_orders SET state='expired',checkout_id=? WHERE id=? AND state='reserved'").run(session.id,row.id);
      }
      const amounts=paidAmounts(session,row);
      if (amounts) {
        const changed=await db.prepare("UPDATE art_sandbox_orders SET state='paid',checkout_id=? WHERE id=? AND state='reserved'").run(session.id,row.id);
        if (!changed.changes) return false;
        if (row.order_id) await db.prepare('UPDATE art_settlements SET tax=?,updated_at=? WHERE order_id=?')
          .run(amounts.tax,Date.now(),row.id);
        if (config.artistPilot) await db.prepare('UPDATE artist_delistings SET removed_at=? WHERE app_id=? AND work_id=? AND removed_at IS NULL')
          .run(Date.now(),row.application_id,row.work_id);
        if (config.artistPilot) await queueSaleNotice(db,config,{applicationId:row.application_id,orderId:row.id,workId:row.work_id,
          title:row.title,amount:row.amount,fee:row.fee,tax:amounts.tax,
          buyerEmail:session.customer_details?.email||session.customer_email},Date.now());
        return true;
      }
    });
    if (sold) {
      await onInventoryChange?.();
      await settleOrder(db,stripe,session.metadata.art_order).catch(() => console.error('Test transfer pending reconciliation.'));
    }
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
      if (commissions && event.data.object.metadata?.art_commission) await commissions.reconcile(event.data.object);
      else await reconcile(event.data.object);
    }
    res.sendStatus(204);
  });

  router.get('/art-stripe/orders',member,async (_req,res)=>{
    const rows=await db.prepare(`SELECT o.id,o.title,o.amount,o.fee,o.state,o.checkout_id,s.tax FROM art_sandbox_orders o LEFT JOIN art_settlements s ON s.order_id=o.id WHERE buyer_id=? ORDER BY created_at DESC LIMIT 50`)
      .all(res.locals.visitor.id);
    for (const row of rows.filter(row=>row.state==='reserved' && row.checkout_id).slice(0,3)) {
      try {
        await reconcile(await stripe('checkout/sessions/'+row.checkout_id));
        Object.assign(row,await orderById(row.id));
      } catch {}
    }
    res.json(rows.map(row=>({id:row.id,title:row.title,amount:row.amount,state:row.state,...totals(row)})));
  });

  router.get('/art-stripe/availability/:artist/:work',async (req,res)=>{
    await requireRate(req,'art-sandbox-availability',45);
    const {artist,work}=checkoutInput.parse(req.params);
    const offer=await listing(artist,work);
    if (!offer) return res.json({state:'unavailable'});
    const owner=await buyer(req,res);
    let hold=await activeOrder.get(offer.record.app_id,work);
    if (hold?.state==='reserved' && hold.checkout_id && hold.created_at+HOUR<Date.now()) {
      await reconcile(await stripe('checkout/sessions/'+hold.checkout_id));
      hold=await activeOrder.get(offer.record.app_id,work);
    }
    if (hold?.state==='paid') return res.json({state:'sold'});
    if (offer.record.visitor_id===owner.user?.id || !await sellerReady(offer.record)) return res.json({state:'unavailable'});
    if (owns(owner,hold)) return res.json({state:'resume',amount:hold.amount});
    if (hold) return res.json({state:'reserved'});
    if (offer.record.due && offer.record.due<Date.now()+31*60_000) return res.json({state:'unavailable'});
    res.json({state:'ready',amount:offer.item.price.amountMinor});
  });

  router.get('/art-stripe/return/:id',async (req,res)=>{
    await requireRate(req,'art-sandbox-order-return',60);
    const owner=await buyer(req,res);
    let order=await orderById(uuid.parse(req.params.id));
    if (!owner.id || !order || !owns(owner,order)) throw new IntakeError(404,'We couldn’t find this order on this device.');
    if (order.state==='reserved' && order.checkout_id) {
      await reconcile(await stripe('checkout/sessions/'+order.checkout_id));
      order=await orderById(order.id);
    }
    res.json({state:order.state,reference:order.id.slice(0,8).toUpperCase(),amount:order.amount,workId:order.work_id,
      title:order.title,currency:'usd',...totals(order)});
  });

  router.post('/art-stripe/release/:id',async (req,res)=>{
    await requireRate(req,'art-sandbox-release',12);
    const owner=await buyer(req,res);
    const order=await orderById(uuid.parse(req.params.id));
    if (!owner.id||!owns(owner,order)) throw new IntakeError(404,'We couldn’t find this order on this device.');
    if(order.state==='reserved' && order.checkout_id) {
      const checkout='checkout/sessions/'+order.checkout_id;
      const session=await stripe(checkout);
      await reconcile(session.status==='open'?await stripe(checkout+'/expire',{fields:{}}):session);
    }
    res.json({state:(await orderById(order.id)).state});
  });

  router.post('/art-stripe/checkout',async (req,res)=>{
    await requireRate(req,'art-sandbox-checkout',12);
    const owner=await buyer(req,res,true);
    const {artist,work,amount:accepted}=checkoutInput.parse(req.body);
    const offer=await listing(artist,work);
    if (!offer || offer.record.visitor_id===owner.user?.id) throw new IntakeError(404,'This artwork is unavailable for sandbox checkout.');
    if (!await sellerReady(offer.record)) throw new IntakeError(409,'The artist needs to complete Stripe sandbox onboarding.');
    const existing=await activeOrder.get(offer.record.app_id,work);
    if(existing?.state==='reserved' && existing.checkout_id) {
      await reconcile(await stripe('checkout/sessions/'+existing.checkout_id));
    }
    const order=await db.transaction(async ()=>{
      const current=await listing(artist,work);
      if (!current || current.record.stripe_account!==offer.record.stripe_account) throw new IntakeError(409,'This artwork is no longer available.');
      const hold=await activeOrder.get(current.record.app_id,work);
      if (hold && (hold.state==='paid' || !owns(owner,hold))) throw new IntakeError(409,'This work already has an active test purchase.');
      const amount=hold?.amount ?? current.item.price.amountMinor;
      if (accepted!==undefined && accepted!==amount) throw new IntakeError(409,'The price has changed. Reload to review the current total.');
      if (hold) return hold;
      if (current.record.due && current.record.due<Date.now()+31*60_000) throw new IntakeError(409,'This listing is ending too soon to start checkout.');
      const id=randomUUID();
      await db.prepare(`INSERT INTO art_sandbox_orders (id,application_id,work_id,buyer_id,seller_account,amount,fee,title,state,created_at)
        VALUES(?,?,?,?,?,?,?,?,'reserved',?)`).run(id,current.record.app_id,work,owner.id,current.record.stripe_account,amount,artSplit(amount).fee,current.item.title,Date.now());
      await db.prepare('INSERT INTO art_settlements(order_id,updated_at) VALUES(?,?)').run(id,Date.now());
      return orderById(id);
    });
    const returnPage=artistCatalogUrl(base,offer.profile)+'/'+work+'?order='+order.id;
    const expiresAt=Math.floor(Math.min(order.created_at+HOUR,offer.record.due||Infinity)/1000);
    if (!order.checkout_id && expiresAt<Math.floor(Date.now()/1000)+31*60) {
      throw new IntakeError(409,'This sandbox reservation needs review. Contact the ArtSouthwest team.');
    }
    const session=order.checkout_id ? await stripe('checkout/sessions/'+order.checkout_id) :
      await stripe('checkout/sessions',{idempotency:'asw-art-sandbox-'+order.id,fields:{
        mode:'payment','allowed_payment_method_types[0]':'card',client_reference_id:order.id,
        success_url:returnPage+'&checkout=returned',cancel_url:returnPage+'&checkout=canceled',
        expires_at:expiresAt,
        'line_items[0][quantity]':'1','line_items[0][price_data][currency]':'usd',
        'line_items[0][price_data][unit_amount]':order.amount,'line_items[0][price_data][product_data][name]':order.title,
        'metadata[art_order]':order.id, 'payment_intent_data[transfer_group]':'art_'+order.id,
        'automatic_tax[enabled]':'true', billing_address_collection:'required',
        'line_items[0][price_data][tax_behavior]':'exclusive',
        'line_items[0][price_data][product_data][tax_code]':'txcd_99999999',
      }});
    if (!checkoutId.test(session.id||'') || session.livemode!==false) throw new IntakeError(502,'Stripe did not return a test session.');
    await db.prepare('UPDATE art_sandbox_orders SET checkout_id=? WHERE id=? AND checkout_id IS NULL').run(session.id,order.id);
    if(session.status!=='open') {await reconcile(session);throw new IntakeError(409,'Refresh the page to check the purchase status.');}
    res.json({url:verifiedUrl(session.url,['checkout.stripe.com']),amount:order.amount,fee:order.fee,artist:order.amount-order.fee});
  });
}
