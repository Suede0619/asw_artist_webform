import { settledOrder, verifyCredit } from './art-settlements.mjs';
import { IntakeError } from './errors.mjs';

const accountPattern=/^acct_[a-zA-Z0-9]+$/;
const checkoutPattern=/^cs_test_[a-zA-Z0-9_]+$/;

export function sandboxClient(settings,fetcher=fetch) {
  if (!/^sk_test_/.test(settings?.key || '')) throw new IntakeError(503,'Stripe test mode is unavailable.');
  return async (path,{fields,idempotency,account,v2=false}={})=>{
    if (account&&!accountPattern.test(account)) throw new IntakeError(502,'Invalid Stripe test account.');
    const response=await fetcher('https://api.stripe.com/'+(v2?'v2/core/':'v1/')+path,{
      method:fields?'POST':'GET',headers:{Authorization:'Bearer '+settings.key,
        'Stripe-Version':'2026-11-18.endive',
        ...(fields?{'Content-Type':v2?'application/json':'application/x-www-form-urlencoded'}:{}),
        ...(account?{'Stripe-Account':account}:{}),
        ...(idempotency?{'Idempotency-Key':idempotency}:{})},
      body:fields&&(v2?JSON.stringify(fields):new URLSearchParams(fields)),signal:AbortSignal.timeout(13000),redirect:'error',
    });
    if (!response.ok) throw new IntakeError(502,'Stripe sandbox could not complete the request. Try again.');
    const result=await response.json();
    if (result.livemode===true) throw new IntakeError(502,'Stripe returned an unexpected live response.');
    return result;
  };
}

// Only used on explicit request in the isolated pilot. The test API supplies the bank,
// identity and verification outcomes. No applicant contact data is sent in this mode.
// https://docs.stripe.com/connect/testing and /connect/testing-verification
function sellerFields(app,fixture) {
  const email=fixture?'fixture-'+app.id+'@example.test':app.email;
  const fields={
    dashboard:fixture?'none':'express',
    contact_email:email,
    configuration:{
      merchant:{capabilities:{card_payments:{requested:true}}},
      recipient:{capabilities:{stripe_balance:{stripe_transfers:{requested:true}}}},
    },
    defaults:{currency:'usd',responsibilities:{losses_collector:'application',fees_collector:'application'}},
    identity:{country:'US'},metadata:{fixture:fixture?'artist-pilot':'artist-pilot-hosted',application:app.id},
  };
  if (fixture) {
    fields.configuration.merchant.mcc='5971';
    fields.defaults.profile={business_url:'https://accessible.stripe.com',product_description:'Fictional original artwork for Stripe sandbox trials'};
    fields.identity.entity_type='individual';
    fields.identity.individual={
      given_name:'Test',surname:'Artist',email,phone:'0000000000',id_numbers:[{type:'us_ssn',value:'222222222'}],
      address:{country:'US',line1:'address_full_match',city:'Taos',postal_code:'87571',state:'NM'},
      date_of_birth:{day:1,month:1,year:1902},
    };
    // Simulated acceptance for a test-only fixture, using reserved documentation IP.
    fields.identity.attestations={terms_of_service:{account:{ip:'192.0.2.1',date:new Date(app.first_submitted_at).toISOString()}}};
  }
  return fields;
}

const amountAt=rows=>rows?.find(item=>item.currency==='usd')?.amount??null;
const infoOf=entry=>entry.visitor_id.startsWith('pilot-test:')?'test':'hosted';
const orderForArtist=row=>({
  id:row.id,workId:row.work_id,title:row.title,amount:row.amount,fee:row.fee,
  artist:row.amount-row.fee,tax:row.tax,total:row.tax==null?null:row.amount+row.tax,state:row.state,createdAt:row.created_at,
  processingFee:null,platformNet:null,transferred:null,verified:false,
});

async function paymentDetail(stripe,row) {
  const receipt=orderForArtist(row);
  if (row.state!=='paid'||!checkoutPattern.test(row.checkout_id)) return receipt;
  if (row.order_id) return verifyCredit(stripe,row,receipt);
  // Older orders used destination charges and the platform paid processing.
  // Verify each side independently; the platform charge's net excludes processor fees
  // but still includes the seller's share. The destination charge proves their credit.
  const session=await stripe('checkout/sessions/'+row.checkout_id+'?expand[]=payment_intent');
  if(session.livemode!==false||session.id!==row.checkout_id||session.status!=='complete'||
      session.payment_status!=='paid'||session.currency!=='usd'||session.client_reference_id!==row.id||
      session.metadata?.art_order!==row.id||session.amount_total!==row.amount||
      !/^ch_[a-zA-Z0-9]+$/.test(session.payment_intent?.latest_charge||'')) return receipt;
  const charge=await stripe('charges/'+session.payment_intent.latest_charge+
    '?expand[]=balance_transaction&expand[]=transfer&expand[]=application_fee');
  const {transfer,application_fee:fee,balance_transaction:balance}=charge;
  if(charge.livemode!==false||!charge.paid||charge.amount_refunded||charge.disputed||charge.amount!==row.amount||
     charge.currency!=='usd'||!Number.isInteger(balance?.fee)||balance.currency!=='usd'||
     transfer?.destination!==row.seller_account||transfer.amount!==row.amount||transfer.amount_reversed||
     !/^py_[a-zA-Z0-9]+$/.test(transfer.destination_payment||'')||
     fee?.account!==row.seller_account||fee.amount!==row.fee||fee.amount_refunded) return receipt;
  const credit=await stripe('charges/'+transfer.destination_payment+'?expand[]=balance_transaction',{account:row.seller_account});
  const ledger=credit.balance_transaction;
  if(credit.livemode!==false||!credit.paid||credit.amount_refunded||credit.amount!==row.amount||
     !ledger||ledger.currency!=='usd'||ledger.net!==receipt.artist||ledger.fee!==row.fee) return receipt;
  return {...receipt,verified:true,processingFee:balance.fee,platformNet:row.fee-balance.fee,
    transferred:ledger.net,availability:ledger.status,availableAt:ledger.available_on*1000};
}

// The caller checks the authenticated artist, acceptance and work-specific agreement.
export function createArtistPayouts({db,config,fetcher=fetch}) {
  const off={state:'unavailable',mode:null,orders:[],currency:'usd',available:null,pending:null};
  if(!config.artistPilot||!/^sk_test_/.test(config.artStripe?.key||'')||
     [config.publicUrl,config.catalogOrigin].includes('https://artsouthwest.com')||
     config.publicUrl==='https://artist.artsouthwest.com') {
    return {status:async()=>off,start:async()=>{throw new IntakeError(503,'Stripe test setup is unavailable.');}};
  }
  const stripe=sandboxClient(config.artStripe,fetcher);
  const getEntry=id=>db.prepare('SELECT * FROM art_seller_accounts WHERE application_id=?').get(id);
  async function status(appId) {
    const entry=await getEntry(appId);
    if (!entry) return {...off,state:'not_started'};
    const mode=infoOf(entry);
    if (!accountPattern.test(entry.stripe_account)) return off;
    const rows=await db.prepare(settledOrder+' WHERE o.application_id=? ORDER BY o.created_at DESC LIMIT 50').all(appId);
    const orders=rows.map(orderForArtist);
    const [account,balance]=await Promise.all([
      stripe('accounts/'+entry.stripe_account).catch(()=>null),
      stripe('balance',{account:entry.stripe_account}).catch(()=>null),
    ]);
    if(!account||account.id!==entry.stripe_account) return {...off,mode,orders};
    await Promise.all(rows.filter(row=>row.state==='paid').slice(0,5).map(async row=>{
      orders[rows.indexOf(row)]=await paymentDetail(stripe,row).catch(()=>orderForArtist(row));
    }));
    return {mode,state:account.charges_enabled&&account.payouts_enabled?'ready':'needs_information',
      detailsSubmitted:Boolean(account.details_submitted),chargesEnabled:Boolean(account.charges_enabled),
      payoutsEnabled:Boolean(account.payouts_enabled),currency:'usd',available:amountAt(balance?.available),
      pending:amountAt(balance?.pending),orders};
  }
  async function start(appId,{mode='hosted'}={}) {
    if(!['test','hosted'].includes(mode)) throw new IntakeError(422,'Choose a sandbox setup method.');
    const app=await db.prepare('SELECT id,email,first_submitted_at,status FROM applications WHERE id=?').get(appId);
    if(!app?.email||!app.first_submitted_at||app.status==='withdrawn') throw new IntakeError(403,'Verify your artist email and submit your work first.');
    let entry=await getEntry(app.id);
    if(!entry) {
      const fixture=mode==='test';
      const account=await stripe('accounts',{v2:true,idempotency:'asw-pilot-seller-'+app.id,fields:sellerFields(app,fixture)});
      if(!accountPattern.test(account.id)) throw new IntakeError(502,'Stripe did not return a connected account.');
      await db.prepare(`INSERT INTO art_seller_accounts(application_id,visitor_id,stripe_account) VALUES(?,?,?)
        ON CONFLICT(application_id) DO NOTHING`).run(app.id,'pilot-'+mode+':'+app.id,account.id);
      entry=await getEntry(app.id);
    }
    if(infoOf(entry)!==mode) throw new IntakeError(409,'Continue with the Stripe setup method you started.');
    if(mode==='test') {
      await stripe('accounts/'+entry.stripe_account+'/external_accounts',{
        fields:{external_account:'btok_us'},idempotency:'asw-test-bank-'+app.id,
      });
      return status(appId);
    }
    const origin=config.artistPublicUrl||config.publicUrl;
    const link=await stripe('account_links',{v2:true,fields:{account:entry.stripe_account,
      use_case:{type:'account_onboarding',account_onboarding:{
        refresh_url:origin+'/apply?manage=1&stripe=retry',return_url:origin+'/apply?manage=1&stripe=return'}}}});
    const url=new URL(link.url);
    if(url.protocol!=='https:'||!['connect.stripe.com','accounts.stripe.com'].includes(url.host)||url.username||url.password)
      throw new IntakeError(502,'Stripe did not return a valid account link.');
    return {url:url.href,mode,state:'needs_information'};
  }
  return {start,status};
}
