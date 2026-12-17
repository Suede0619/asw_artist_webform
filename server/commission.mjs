import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { COMMISSION_MIN_CENTS } from '../shared/seller.mjs';
import { sandboxClient } from './art-payouts.mjs';
import { HOUR } from './security.mjs';
import { IntakeError } from './errors.mjs';

const checkoutId = /^cs_test_[A-Za-z0-9_]+$/;
const unavailable = () => new IntakeError(502, 'We couldn’t confirm the commission payment with Stripe. Check your dashboard and try again.');

// The artist's authenticated sale report is already committed. Only the stored
// commission can be charged, including on a retry or a return from Checkout.
export function createCommissionService({ db, config, fetcher = fetch }) {
  const origin = config.artistPublicUrl || config.publicUrl;
  const enabled = config.artistPilot && /^sk_test_/.test(config.artStripe?.key || '') &&
    ![origin, config.publicUrl, config.catalogOrigin].some(url =>
      url === 'https://artsouthwest.com' || url === 'https://artist.artsouthwest.com');
  const stripe = enabled && sandboxClient(config.artStripe, fetcher);

  async function summary(appId) {
    const rows = await db.prepare(`SELECT s.work_id,s.title,s.amount,s.fee,s.reported_at,
      p.id AS commission_group,p.amount AS commission_total,p.paid_at
      FROM artist_direct_sales s
      LEFT JOIN artist_commission_items i ON i.app_id=s.app_id AND i.work_id=s.work_id
      LEFT JOIN artist_commission_payments p ON p.app_id=i.app_id AND p.id=i.payment_id
      WHERE s.app_id=? ORDER BY s.reported_at DESC,s.work_id`).all(appId);
    const small = rows.reduce((sum, row) =>
      !row.commission_group && row.fee < COMMISSION_MIN_CENTS ? sum + row.fee : sum, 0);
    return rows.map(row => {
      const total = row.commission_total ?? (small + (row.fee >= COMMISSION_MIN_CENTS ? row.fee : 0));
      return { ...row, commission_total: total,
        commission_status: row.paid_at ? 'paid' : total < COMMISSION_MIN_CENTS ? 'below_minimum' : 'due' };
    });
  }

  const payment = id => db.prepare('SELECT * FROM artist_commission_payments WHERE id=?').get(id);

  async function reserve(appId, workId) {
    return db.transaction(async () => {
      const sales = await summary(appId);
      const sale = sales.find(row => row.work_id === workId);
      if (!sale) throw new IntakeError(404, 'We couldn’t find this reported sale.');
      if (sale.commission_status !== 'due') return null;
      if (!stripe) throw new IntakeError(503, 'Stripe test payments are unavailable.');
      const id = sale.commission_group || randomUUID();
      const items = sales.filter(row => sale.commission_group ? row.commission_group === id :
        !row.commission_group && (row === sale || row.fee < COMMISSION_MIN_CENTS));
      if (!sale.commission_group) {
        await db.prepare(`INSERT INTO artist_commission_payments(id,app_id,amount,attempt,created_at)
          VALUES(?,?,?,?,?)`).run(id, appId, sale.commission_total, randomUUID(), Date.now());
        for (const row of items) {
          await db.prepare('INSERT INTO artist_commission_items(app_id,work_id,payment_id) VALUES(?,?,?)')
            .run(appId, row.work_id, id);
        }
      }
      return { order: await payment(id), items };
    });
  }

  // Called with a verified Stripe event or a server-fetched Checkout Session.
  // A redirect or a browser-supplied status can never settle the balance.
  async function reconcile(session, expected) {
    const id = session?.metadata?.art_commission;
    if (!stripe || !z.uuid().safeParse(id).success || !checkoutId.test(session.id) ||
        session.livemode !== false || session.mode !== 'payment' || session.currency !== 'usd' ||
        (expected && (id !== expected.id || session.client_reference_id !== expected.attempt))) return;
    return db.transaction(async () => {
      const row = await payment(id);
      if (!row || row.attempt !== session.client_reference_id ||
          (row.checkout_id ? row.checkout_id !== session.id : !expected) ||
          session.amount_total !== row.amount || session.amount_subtotal !== row.amount) return;
      if (row.paid_at) return 'paid';
      if (session.status === 'complete' && session.payment_status === 'paid') {
        await db.prepare('UPDATE artist_commission_payments SET checkout_id=?,paid_at=? WHERE id=?')
          .run(session.id, Date.now(), id);
        return 'paid';
      }
      if (session.status === 'expired' && session.payment_status === 'unpaid') {
        // Only a confirmed expiration permits replacing a checkout. Cancellation
        // and network failure keep the same attempt and Stripe idempotency key.
        await db.prepare('UPDATE artist_commission_payments SET checkout_id=NULL,attempt=?,created_at=? WHERE id=?')
          .run(randomUUID(), Date.now(), id);
        return 'expired';
      }
      if (session.status === 'open' && session.payment_status === 'unpaid') {
        if (!row.checkout_id) await db.prepare('UPDATE artist_commission_payments SET checkout_id=? WHERE id=?').run(session.id,id);
        return 'open';
      }
    });
  }

  // Stripe can forget an idempotency key after 24 hours. If the initial POST
  // response went missing, recover that attempt before risking another charge.
  // created_at is the start of the current attempt, reset only on rotation.
  async function recover(order) {
    const from = Math.floor(order.created_at / 1000) - 300;
    const to = Math.ceil((order.created_at + 24 * HOUR) / 1000);
    const list = await stripe('checkout/sessions?limit=100&created[gte]=' + from + '&created[lte]=' + to)
      .catch(() => { throw unavailable(); });
    const matches = list.data?.filter(session => session.client_reference_id === order.attempt);
    if (list.object !== 'list' || list.has_more !== false || !matches || matches.length > 1) {
      throw new IntakeError(409, 'Please contact ArtSouthwest so we can check the earlier payment before you try again.');
    }
    if (matches.length) return matches[0];
    // No session was created. A concurrent recovery or late confirmation wins.
    await db.prepare(`UPDATE artist_commission_payments SET attempt=?,created_at=?
      WHERE id=? AND attempt=? AND checkout_id IS NULL AND paid_at IS NULL`)
      .run(randomUUID(), Date.now(), order.id, order.attempt);
    return null;
  }

  async function checkout(appId, workId) {
    for (let pass = 0; pass < 2; pass++) {
      const batch = await reserve(appId, workId);
      if (!batch) return null;
      const { order, items } = batch;
      const page = origin + '/apply?manage=1&commission=';
      const fields = {
        mode: 'payment', 'allowed_payment_method_types[0]': 'card',
        client_reference_id: order.attempt, 'metadata[art_commission]': order.id,
        success_url: page + 'returned', cancel_url: page + 'canceled',
      };
      items.forEach((item, index) => {
        const key = 'line_items[' + index + ']';
        fields[key + '[quantity]'] = 1;
        fields[key + '[price_data][currency]'] = 'usd';
        fields[key + '[price_data][unit_amount]'] = item.fee;
        fields[key + '[price_data][product_data][name]'] = 'ArtSouthwest commission · ' + item.title;
      });
      if (order.checkout_id && !checkoutId.test(order.checkout_id)) throw unavailable();
      let session;
      if (!order.checkout_id && Date.now() - order.created_at >= 23 * HOUR) {
        session = await recover(order);
        if (!session) continue;
      } else {
        const request = order.checkout_id ? stripe('checkout/sessions/' + order.checkout_id) :
          stripe('checkout/sessions', { fields, idempotency: 'asw-commission-' + order.attempt });
        session = await request.catch(() => { throw unavailable(); });
      }
      const state = await reconcile(session, order);
      if (state === 'expired') continue;
      if (state === 'paid') return null;
      if (state === 'open' && URL.canParse(session.url)) {
        const url = new URL(session.url);
        if (url.protocol === 'https:' && url.host === 'checkout.stripe.com' && !url.username && !url.password) {
          return { url: url.href };
        }
      }
      throw unavailable();
    }
    throw unavailable();
  }

  async function refresh(appId) {
    if (!stripe) return;
    const rows = await db.prepare(`SELECT * FROM artist_commission_payments
      WHERE app_id=? AND paid_at IS NULL AND checkout_id IS NOT NULL ORDER BY created_at DESC LIMIT 10`).all(appId);
    await Promise.all(rows.filter(row => checkoutId.test(row.checkout_id)).map(async row => {
      const session = await stripe('checkout/sessions/' + row.checkout_id).catch(() => null);
      if (session) await reconcile(session, row);
    }));
  }
  return { summary, checkout, refresh, reconcile };
}
