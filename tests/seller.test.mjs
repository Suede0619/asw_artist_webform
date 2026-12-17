import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../server/config.mjs';
import { createStore } from '../server/store.mjs';
import { createIntake } from '../server/intake.mjs';
import { DAY } from '../server/security.mjs';
import { emptyWork, POLICY_VERSION } from '../shared/intake.mjs';
import { AGREEMENT, SELLER_VERSION } from '../shared/seller.mjs';

async function example(t, status = async () => ({state:'ready', chargesEnabled:true, payoutsEnabled:true})) {
  const data = await mkdtemp(join(tmpdir(), 'asw-pilot-'));
  const email = 'sandbox-artist@example.test';
  const config = loadConfig({ DATA_DIR:data, ARTIST_PILOT_EMAILS:email, MAIL_DISABLED:'1', CATALOG_ORIGIN:'https://catalog.example.test' });
  const db = createStore(config);
  t.after(async () => {
    await db.close();
    await rm(data, { recursive:true, force:true });
  });
  const payouts = { start: async () => ({state:'needs_information',mode:'test'}), status };
  const intake = createIntake(db, config, { payouts });
  await intake.start(email,'artist-pilot',true);
  const [{id}] = await db.prepare('SELECT id FROM applications').all();
  await db.prepare('UPDATE artist_accounts SET verified_at=? WHERE app_id=?').run(Date.now(),id);
  const { draft } = await intake.view(await intake.get(id));
  async function asset(role) {
    const image = { id:randomUUID(), credit:'Test credit', alt:'Test sample' };
    await db.prepare(`INSERT INTO assets(id,app_id,request_key,role,format,width,height,bytes,created_at)
      VALUES(?,?,?,?,?,1200,800,20000,?)`).run(image.id,id,randomUUID(),role,'jpeg',Date.now());
    return role === 'portrait' ? { id:image.id, alt:image.alt } : image;
  }
  Object.assign(draft.profile, { name:'Test Artist', city:'Taos', bio:'Fictional artist.', phone:'505 555 0105',
    portrait:await asset('portrait') });
  Object.assign(draft.permissions,{review:true,publicUse:true});
  for (let i=0; i<3; i++) draft.works.push({ ...emptyWork(randomUUID()), title:'Test ' + i, story:'Test work.',
    medium:'Acrylic', height:'11', width:'13', units:'in', price:'1', availability:'available', seller:'artist',
    images:[await asset('work')], rights:true, commissionAckVersion:POLICY_VERSION });
  Object.assign(draft.works[2], { seller:'gallery', galleryName:'Sample Gallery' });
  const rev = async () => (await intake.get(id)).revision;
  const approve = async (action='accept', clearance=true) => intake.review(id, {revision:await rev(),action,clearance,note:'Test clearance'});
  const seller = async (action, details={}) => intake.seller(id, {action,revision:await rev(),...details});
  const agree = async (works=draft.works.map(w=>w.id)) => seller('agree',{version:SELLER_VERSION,works});
  const live = async () => JSON.parse((await db.prepare('SELECT data FROM publications WHERE app_id=?').get(id))?.data || 'null');
  await assert.rejects(intake.save(id,await rev(),{...draft,profile:{...draft.profile,email:'other@example.test'}}), {status:403});
  await intake.save(id,await rev(),draft);
  await intake.submit(id,await rev());
  return { id, db, config, intake, draft, rev, agree, approve, seller, live };
}

test('approval, per-work agreement and Stripe readiness gate publication and issue separate private records', async t => {
  const { id, db, draft, seller, agree, approve, live, intake } = await example(t);
  await assert.rejects(approve('publish'), {status:409});
  await assert.rejects(approve('accept',false), {status:422});
  await assert.rejects(agree(), {status:409});
  const accepted = await approve();
  assert.ok(accepted.seller.acceptedAt);
  assert.equal(accepted.status,'submitted');
  assert.equal((await intake.previewArtists())[0].published, false);
  assert.equal((await intake.overview()).applications[0].accepted_at,accepted.seller.acceptedAt);
  await assert.rejects(approve(), {status:409});
  await assert.rejects(seller('onboard',{mode:'test'}), {status:409});
  await assert.rejects(agree([draft.works[0].id]), {status:422});
  await assert.rejects(agree(Array(3).fill(draft.works[0].id)), {status:422});
  const signed = await agree();
  assert.deepEqual(signed.seller.agreement.terms, AGREEMENT);
  assert.deepEqual(signed.seller.agreement.works.map(w=>w.amount),[100,100,100]);
  assert.equal((await seller('onboard',{mode:'test'})).stripe.state,'needs_information');
  assert.equal(await live(),null);
  const publication = await seller('status');
  assert.equal(publication.status,'published');
  assert.equal((await intake.previewArtists())[0].published, true);
  assert.ok(publication.seller.readyAt);
  assert.equal((await live()).works.length,3);
  assert.doesNotMatch(JSON.stringify(await live()),/agreedAt|@|commission|sandbox-artist/);
  assert.equal((await seller('status')).revision,publication.revision);
  const events = (await db.prepare('SELECT kind FROM outbox WHERE app_id=?').all(id)).map(e=>e.kind);
  for(const kind of ['receipt','accepted','agreement','ready','publication']) assert.equal(events.filter(k=>k===kind).length,1);
});

test('a correction while Stripe is checking cancels publication and requires fresh approval and agreement', async t => {
  let check, started;
  const waiting = new Promise(done=>{started=done;});
  const { id, seller, agree, approve, live, intake, rev } = await example(t, async () => {
    started();
    return new Promise(done=>{check=done;});
  });
  await approve();
  await agree();
  const pending = seller('status');
  await waiting;
  await approve('changes');
  check({state:'ready', chargesEnabled:true, payoutsEnabled:true});
  await assert.rejects(pending,{status:409});
  assert.equal(await live(),null);
  await intake.submit(id,await rev());
  await approve();
  await assert.rejects(seller('status'),{status:409});
  assert.ok((await agree()).seller.agreedAt);
});

test('notice starts at the request, does not reset, and expires only that work and media', async t => {
  const { id, seller, agree, approve, draft, live, db, intake } = await example(t);
  await approve();
  await agree();
  await seller('status');
  const workId = draft.works[0].id;
  await assert.rejects(seller('delist',{workId:randomUUID()}), {status:409});
  const notice = (await seller('delist',{workId})).seller.delistings[0];
  assert.equal(notice.due_at - notice.requested_at,90*DAY);
  assert.equal((await seller('delist',{workId})).seller.delistings[0].due_at,notice.due_at);
  assert.equal(await intake.expireDelistings(),false);
  assert.equal((await live()).works.length,3);
  await db.prepare('UPDATE artist_delistings SET due_at=? WHERE app_id=?').run(Date.now()-1,id);
  assert.equal(await intake.expireDelistings(),true);
  assert.equal(await intake.expireDelistings(),false);
  assert.equal((await live()).works.length,2);
  assert.equal(await db.prepare('SELECT 1 FROM public_assets WHERE asset_id=?').get(draft.works[0].images[0].id),undefined);
  await assert.rejects(intake.report(id,{kind:'sale',key:randomUUID(),workId:draft.works[1].id}),{status:422});
  const direct = {kind:'sale',key:randomUUID(),workId:draft.works[1].id,salePrice:'1'};
  const sale = await intake.report(id,direct);
  assert.equal(sale.seller.directSales[0].fee,20);
  assert.equal((await intake.report(id,direct)).seller.directSales.length,1);
  assert.equal((await live()).works.length,1);
  await assert.rejects(intake.report(id,{kind:'withdrawal', key:randomUUID()}),{status:409});
  assert.equal((await live()).works.length,1);
});

test('a gallery sale during notice removes only that listing and preserves the 20% balance across checkout failures', async t => {
  const { seller, approve, agree, draft, live, db, id, rev, intake } = await example(t);
  await approve();
  await agree();
  await seller('status');
  const workId=draft.works[2].id;
  await seller('delist',{workId});
  const key=randomUUID();
  const sale={action:'sold',key,workId,revision:await rev(),salePrice:'100.01'};
  for (const salePrice of ['0','0.02','100000.01','NaN','-50']) {
    await assert.rejects(intake.seller(id,{...sale,salePrice}),{status:422});
  }
  assert.equal((await live()).works.length,3);
  const updated=await intake.seller(id,sale);
  assert.equal(updated.commissionUnavailable,true);
  assert.equal(updated.seller.directSales[0].amount,10001);
  assert.equal(updated.seller.directSales[0].fee,2000);
  assert.equal(updated.seller.directSales[0].commission_status,'due');
  assert.ok(updated.seller.delistings[0].removed_at);
  assert.equal((await live()).works.length,2);
  assert.equal((await intake.seller(id,sale)).seller.directSales.length,1);
  await assert.rejects(seller('sold',{...sale,revision:await rev(),key:randomUUID()}),{status:409});
  await assert.rejects(seller('commission',{workId:randomUUID()}),{status:404});
  await assert.rejects(seller('commission',{workId}),{status:503});
  assert.equal((await db.prepare("select count(*) as n from reports where kind='sale'").get()).n,1);
});

test('a prior agreement stays on file and cannot authorize new payout terms',async t=>{
  const {seller,approve,agree,db,id,intake}=await example(t);
  await approve();
  const original=await agree();
  const previous={...original.seller.agreement,version:'old',terms:['Prior fee assignment']};
  await db.prepare('UPDATE artist_approvals SET agreement=? WHERE app_id=?').run(JSON.stringify(previous),id);
  const review=await intake.view(await intake.get(id));
  assert.equal(review.seller.agreedAt,null);
  assert.equal(review.seller.needsRenewal,true);
  await assert.rejects(seller('status'),{status:409});
  assert.equal((await agree()).seller.agreement.version,SELLER_VERSION);
  const history=await db.prepare('SELECT agreement FROM artist_approvals WHERE app_id=? AND superseded_at IS NOT NULL').get(id);
  assert.deepEqual(JSON.parse(history.agreement),previous);
  assert.equal((await seller('status')).status,'published');
});
