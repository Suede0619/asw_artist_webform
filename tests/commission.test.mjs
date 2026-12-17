import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/store.mjs';
import { createCommissionService } from '../server/commission.mjs';

async function fixture(t) {
  const config = { dataDir: await mkdtemp(join(tmpdir(), 'asw-commission-')),
    publicUrl: 'https://artist.example.test', artistPilot: true, artStripe: { key: 'sk_test_fixture' } };
  const db = createStore(config);
  t.after(async () => {
    await db.close();
    await rm(config.dataDir, { recursive: true, force: true });
  });
  const appId = randomUUID();
  const other = randomUUID();
  for (const id of [appId, other]) {
    await db.prepare(`INSERT INTO applications(id,campaign,status,revision,draft,created_at,updated_at)
      VALUES(?,'artist-pilot','published',1,'{}',1,1)`).run(id);
  }
  async function report(amount, artist = appId) {
    const work = randomUUID();
    await db.prepare(`INSERT INTO artist_direct_sales(app_id,work_id,title,amount,fee,reported_at)
      VALUES(?,?,?,?,?,?)`).run(artist, work, 'Artwork ' + work, amount, Math.round(amount/5), Date.now());
    return work;
  }
  const sessions = [];
  const posts = [];
  let disconnect = false;
  async function fetcher(url, options) {
    let session;
    if (url.includes('/checkout/sessions?limit=100&created[gte]=')) {
      return Response.json({ object: 'list', has_more: sessions.length > 100, data: sessions.slice(0,100) });
    }
    if (options.method === 'POST') {
      const key = options.headers['Idempotency-Key'];
      const fields = Object.fromEntries(options.body);
      posts.push({ fields, key });
      session = sessions.find(item => item.client_reference_id === fields.client_reference_id);
      if (!session) {
        const amount = Object.entries(fields).filter(([k]) => k.endsWith('[unit_amount]'))
          .reduce((sum,[,value]) => sum + Number(value),0);
        session = { id: 'cs_test_fixture' + sessions.length, mode: fields.mode, livemode: false,
          url: 'https://checkout.stripe.com/test/' + sessions.length, status: 'open', payment_status: 'unpaid',
          amount_total: amount, amount_subtotal: amount, currency: 'usd', client_reference_id: fields.client_reference_id,
          metadata: { art_commission: fields['metadata[art_commission]'] } };
        sessions.push(session);
      }
    } else session = sessions.find(item => url.endsWith('/checkout/sessions/' + item.id));
    if (disconnect) {
      disconnect = false;
      throw new Error('lost response');
    }
    return Response.json(session);
  }
  const service = overrides => createCommissionService({ db, config: { ...config, ...overrides }, fetcher });
  const pay = session => Object.assign(session, { status: 'complete', payment_status: 'paid' });
  return { db, appId, other, report, sessions, posts, pay, service, loseResponse: () => { disconnect = true; }, ...service() };
}

test('an artist can settle three $1 sales in a single 60¢ payment, without including another artist', async t => {
  const { appId, other, report, checkout, summary, sessions, posts, pay, refresh } = await fixture(t);
  const foreign = await report(100, other);
  await assert.rejects(checkout(appId, foreign), { status: 404 });
  const first = await report(100);
  const second = await report(100);
  assert.equal(await checkout(appId, first), null);
  assert.equal((await summary(appId))[0].commission_status, 'below_minimum');
  assert.equal((await summary(appId))[0].commission_total, 40);
  assert.equal(posts.length, 0);
  const third = await report(100);
  const urls = await Promise.all([checkout(appId, third),checkout(appId, second)]);
  assert.equal(sessions.length, 1);
  assert.deepEqual(urls, [{url: sessions[0].url}, {url: sessions[0].url}]);
  assert.equal(sessions[0].amount_total, 60);
  const {fields} = posts[0];
  assert.equal(fields.success_url, 'https://artist.example.test/apply?manage=1&commission=returned');
  assert.equal(fields.cancel_url, 'https://artist.example.test/apply?manage=1&commission=canceled');
  for (let i=0; i<3; i++) assert.equal(fields['line_items['+i+'][price_data][unit_amount]'], '20');
  for (const work of [first,second,third]) assert.ok(JSON.stringify(fields).includes(work));
  assert.ok(!JSON.stringify(fields).includes(foreign));
  assert.equal((await summary(appId)).filter(row => row.commission_status === 'due' &&
    row.commission_total === 60 && row.commission_group === sessions[0].metadata.art_commission).length, 3);
  pay(sessions[0]);
  await refresh(other);
  assert.equal((await summary(appId))[0].commission_status, 'due');
  await refresh(appId);
  assert.equal((await summary(appId)).filter(row => row.commission_status === 'paid' && row.paid_at).length, 3);
  assert.equal((await summary(other))[0].commission_status, 'below_minimum');
  assert.equal(await checkout(appId, first), null);
  assert.equal(sessions.length, 1);
});

test('a lost response and a canceled checkout reuse the same payment, expiration rotates the attempt', async t => {
  const { appId, report, checkout, summary, sessions, posts, pay, reconcile, loseResponse } = await fixture(t);
  const small = await report(100);
  const work = await report(2499);
  loseResponse();
  await assert.rejects(checkout(appId, work), { status: 502 });
  assert.equal((await summary(appId))[0].commission_status, 'due');
  const again = await checkout(appId, small);
  assert.deepEqual(posts[1], posts[0]);
  assert.equal(again.url, sessions[0].url);
  assert.equal(sessions[0].amount_total, 520);
  assert.deepEqual(await checkout(appId,work), again);
  assert.equal(posts.length, 2);
  sessions[0].status = 'expired';
  assert.equal((await checkout(appId, work)).url, sessions[1].url);
  assert.equal(sessions[1].amount_total, 520);
  assert.notEqual(posts[2].key, posts[1].key);
  await reconcile(pay(sessions[0]));
  assert.equal((await summary(appId))[0].commission_status, 'due');
  pay(sessions[1]);
  assert.equal(await checkout(appId, work), null);
  assert.equal((await summary(appId))[0].commission_status, 'paid');
  assert.equal(sessions.length, 2);
});

test('only a complete, paid, matching test checkout settles its own amount once', async t => {
  const { appId, report, checkout, summary, sessions, pay, reconcile } = await fixture(t);
  const work = await report(250);
  const next = await report(50000);
  await checkout(appId, work);
  await checkout(appId, next);
  assert.equal(sessions[0].amount_total, 50);
  assert.equal(sessions[1].amount_total, 10000);
  const session = pay(sessions[0]);
  for (const overrides of [
    {amount_total: 49}, {amount_subtotal: 51}, {mode: 'setup'}, {currency: 'eur'},
    {status: 'open'}, {payment_status: 'unpaid'}, {livemode: true}, {client_reference_id: randomUUID()},
    {id: 'cs_test_other'}, {metadata: {}}, {metadata: sessions[1].metadata},
  ]) await reconcile({...session, ...overrides});
  assert.ok((await summary(appId)).every(row => !row.paid_at));
  await reconcile(session);
  const settled = await summary(appId);
  assert.ok(settled.find(row => row.work_id === work).paid_at);
  assert.equal(settled.find(row => row.work_id === next).commission_status, 'due');
  await reconcile(session);
  await reconcile({...session, status: 'expired', payment_status: 'unpaid'});
  assert.deepEqual(await summary(appId), settled);
  assert.doesNotMatch(JSON.stringify(settled), /cs_test_|checkout\.stripe\.com/);
});

test('live credentials, production hosts and unsafe redirect links cannot collect a test commission', async t => {
  const { appId, report, checkout, summary, sessions, service } = await fixture(t);
  const work = await report(1000);
  for (const config of [{ artistPilot: false }, { artStripe: { key: 'sk_live_fixture' } },
    { publicUrl: 'https://artist.artsouthwest.com' }, { catalogOrigin: 'https://artsouthwest.com' }]) {
    await assert.rejects(service(config).checkout(appId, work), { status: 503 });
  }
  assert.equal(sessions.length, 0);
  await checkout(appId, work);
  sessions[0].url = 'https://checkout.stripe.com@example.test/';
  await assert.rejects(checkout(appId, work), { status: 502 });
  assert.equal((await summary(appId))[0].commission_status, 'due');
});

test('an unbound attempt past Stripe’s idempotency window requires a conclusive lookup before retry', async t => {
  const { db, appId, report, checkout, summary, sessions, posts, pay, loseResponse } = await fixture(t);
  const age = () => db.prepare('UPDATE artist_commission_payments SET created_at=? WHERE checkout_id IS NULL')
    .run(Date.now() - 26 * 3600000);
  const work = await report(900);
  loseResponse();
  await assert.rejects(checkout(appId, work), {status: 502});
  pay(sessions[0]);
  await age();
  assert.equal(await checkout(appId, work), null);
  assert.equal(posts.length, 1);
  assert.equal((await summary(appId))[0].commission_status, 'paid');

  const second = await report(1200);
  loseResponse();
  await assert.rejects(checkout(appId, second), {status: 502});
  sessions.pop(); // Simulate a request that never reached Stripe.
  await age();
  sessions.push(...Array(100).fill({}));
  await assert.rejects(checkout(appId, second), {status: 409});
  assert.equal(posts.length, 2);
  sessions.splice(1);
  assert.equal((await checkout(appId, second)).url, sessions[1].url);
  assert.notEqual(posts[1].key, posts[2].key);
});
