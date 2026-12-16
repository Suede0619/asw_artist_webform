import { AGREEMENT, NOTICE_DAYS, SELLER_VERSION, sellerActionSchema } from '../shared/seller.mjs';
import { COMMISSION, cents } from '../shared/intake.mjs';
import { DAY } from './security.mjs';
import { IntakeError } from './errors.mjs';
import { createArtistPayouts } from './art-payouts.mjs';
import { queueSellerNotice } from './mail.mjs';

const conflict = (message) => new IntakeError(409, message);
export const isPilot = (config, app) => Boolean(config.artistPilot && app.campaign === 'artist-pilot');

export function checkIdentity(config, app, draft) {
  if (isPilot(config, app) && (!app.email || draft.profile.email !== app.email)) {
    throw new IntakeError(403, 'Use the verified email address for this account.');
  }
}

export function createSellerService({db, config, get, view, publication, replacePublication, publish, activity, versionRecord,
  payouts = config.artistPilot && createArtistPayouts({db, config})}) {
  async function current(id) {
    return db.prepare('SELECT * FROM artist_approvals WHERE app_id=? AND superseded_at IS NULL').get(id);
  }
  async function supersede(id, now) {
    await db.prepare('UPDATE artist_approvals SET superseded_at=? WHERE app_id=? AND superseded_at IS NULL').run(now, id);
  }
  async function bump(app, now, action, note = '', actor = 'artist') {
    await db.prepare('UPDATE applications SET revision=revision+1,updated_at=? WHERE id=?').run(now, app.id);
    const updated = await get(app.id);
    await versionRecord(db, updated, action, now);
    await activity(db, 'application', app.id, actor, action, note, now);
    return updated;
  }
  async function summary(app) {
    const approval = await current(app.id);
    const orders = config.artStripe ? await db.prepare(`SELECT id,work_id,title,amount,fee,state,created_at FROM art_sandbox_orders
      WHERE application_id=? AND state IN ('paid','reserved') ORDER BY created_at DESC`).all(app.id) : [];
    const directSales = await db.prepare('SELECT work_id,title,amount,fee,reported_at FROM artist_direct_sales WHERE app_id=? ORDER BY reported_at DESC').all(app.id);
    const delistings = await db.prepare('SELECT work_id,title,requested_at,due_at,removed_at FROM artist_delistings WHERE app_id=? ORDER BY requested_at DESC').all(app.id);
    return {
      acceptedAt: approval?.accepted_at || null,
      agreedAt: approval?.agreed_at || null,
      readyAt: approval?.ready_at || null,
      agreement: approval?.agreement ? JSON.parse(approval.agreement) : null,
      orders, directSales, delistings,
    };
  }

  async function checkInventory(app, draft) {
    const { orders, directSales, delistings } = await summary(app);
    const paid = orders.filter(item => item.state === 'paid');
    const closed = new Set([...paid, ...directSales, ...delistings.filter(item => item.removed_at)].map(item => item.work_id));
    if (draft.works.some(w => w.availability === 'available' && closed.has(w.id))) {
      throw conflict('Remove sold or delisted work from this revision before submitting it.');
    }
    const live = await publication.get(app.id);
    if (!live) return;
    const available = new Set(draft.works.filter(w => w.availability === 'available').map(w => w.id));
    if (JSON.parse(live.data).works.some(w => !closed.has(w.id) && !available.has(w.id))) {
      throw conflict('Keep listed work in your revision. Report a sale or request delisting in your dashboard.');
    }
    if (orders.some(item => item.state === 'reserved')) {
      throw conflict('A collector is checking out. Wait for that reservation to finish before updating your listing.');
    }
  }

  async function accept(app, draft, now) {
    if (!isPilot(config, app) || app.status !== 'submitted' || await current(app.id)) {
      throw conflict('Only a submitted revision awaiting review can be approved.');
    }
    checkIdentity(config, app, draft);
    await checkInventory(app, draft);
    await db.prepare('INSERT INTO artist_approvals(app_id,revision,accepted_at) VALUES(?,?,?)').run(app.id, app.revision, now);
    await db.prepare("UPDATE applications SET revision=revision+1,updated_at=?,review_note='' WHERE id=?").run(now, app.id);
    const updated = await get(app.id);
    await versionRecord(db, updated, 'accepted', now);
    await queueSellerNotice(db, config, updated, now, 'accepted');
  }
  async function agree(app, input, now) {
    const approval = await current(app.id);
    if (app.status !== 'submitted' || !approval || approval.agreed_at) throw conflict('This agreement is no longer open.');
    const draft = JSON.parse(app.draft);
    await checkInventory(app, draft);
    const works = draft.works.filter(work => work.availability === 'available')
      .map(({id, title, seller, galleryName, price}) => ({id, title, seller, galleryName: seller === 'gallery' ? galleryName : null, amount: cents(price)}));
    if (input.works.length !== works.length || works.some(work => !input.works.includes(work.id))) {
      throw new IntakeError(422, 'Confirm the seller agreement for every approved work.');
    }
    const agreement = JSON.stringify({ version: input.version, terms: AGREEMENT, works, email: app.email });
    await db.prepare('UPDATE artist_approvals SET agreed_at=?,agreement=? WHERE app_id=? AND revision=?')
      .run(now, agreement, app.id, approval.revision);
    const updated = await bump(app, now, 'agreement', SELLER_VERSION);
    await queueSellerNotice(db, config, updated, now, 'agreement');
    return view(updated);
  }

  async function delist(app, workId, now) {
    const existing = await db.prepare('SELECT 1 FROM artist_delistings WHERE app_id=? AND work_id=?').get(app.id, workId);
    if (existing) return view(app);
    const live = await publication.get(app.id);
    const work = live && JSON.parse(live.data).works.find(w => w.id === workId);
    if (!work || (config.artStripe && await db.prepare("SELECT 1 FROM art_sandbox_orders WHERE application_id=? AND work_id=? AND state='paid'").get(app.id,workId))) {
      throw conflict('Only a listed work can be scheduled for delisting.');
    }
    const due = now + NOTICE_DAYS * DAY;
    await db.prepare('INSERT INTO artist_delistings(app_id,work_id,title,requested_at,due_at) VALUES(?,?,?,?,?)')
      .run(app.id, work.id, work.title, now, due);
    const updated = await bump(app, now, 'delisting', work.title + ' · ' + new Date(due).toISOString());
    await queueSellerNotice(db, config, updated, now, 'delisting');
    return view(updated);
  }

  async function expireDelistings() {
    if (!config.artistPilot) return false;
    const now = Date.now();
    const due = await db.prepare(`SELECT app_id,work_id FROM artist_delistings WHERE removed_at IS NULL AND due_at<=? ORDER BY due_at LIMIT 50`).all(now);
    let changed = false;
    for (const row of due) {
      await db.transaction(async () => {
        const app = await get(row.app_id);
        if (!isPilot(config, app)) return;
        const updated = await db.prepare('UPDATE artist_delistings SET removed_at=? WHERE app_id=? AND work_id=? AND removed_at IS NULL AND due_at<=?')
          .run(now, app.id, row.work_id, now);
        if (!updated.changes) return;
        const live = await publication.get(app.id);
        if (!live) return;
        const profile = JSON.parse(live.data);
        const work = profile.works.find(w => w.id === row.work_id);
        if (!work) return;
        profile.works = profile.works.filter(w => w.id !== row.work_id);
        profile.updatedAt = new Date(now).toISOString();
        const next = await bump(app, now, 'delisted', work.title, 'system');
        await replacePublication(db, next, profile, now);
        await queueSellerNotice(db, config, next, now, 'delisted');
        changed = true;
      });
    }
    return changed;
  }

  async function recordSale(app, workId, price, live, now) {
    const work = live && JSON.parse(live.data).works.find(w => w.id === workId);
    if (work) {
      const amount = cents(price || '');
      if (!amount) throw new IntakeError(422, 'Enter the final artwork sale price in US dollars.');
      const fee = Math.round(amount * COMMISSION / 100);
      await db.prepare('INSERT INTO artist_direct_sales(app_id,work_id,title,amount,fee,reported_at) VALUES(?,?,?,?,?,?)')
        .run(app.id, work.id, work.title, amount, fee, now);
      await db.prepare('UPDATE artist_delistings SET removed_at=? WHERE app_id=? AND work_id=? AND removed_at IS NULL').run(now, app.id, work.id);
    }
    // An approval cannot carry over to a smaller set that the artist has yet to publish.
    if (app.status === 'submitted') await supersede(app.id, now);
  }

  async function validate(id, input) {
    const app = await get(id);
    if (!isPilot(config,app) || app.status === 'withdrawn') throw new IntakeError(403, 'This artist account is unavailable.');
    checkIdentity(config, app, JSON.parse(app.draft));
    if (app.revision !== input.revision) throw conflict('Your submission changed. Refresh your dashboard before continuing.');
    return app;
  }
  async function seller(id, body) {
    const input = sellerActionSchema.parse(body);
    if (input.action === 'agree' || input.action === 'delist') return db.transaction(async () => {
      const app = await validate(id, input);
      return input.action === 'agree' ? agree(app, input, Date.now()) : delist(app, input.workId, Date.now());
    });
    const app = await validate(id, input);
    const approval = await current(id);
    if (!approval?.agreed_at || JSON.parse(approval.agreement).version !== SELLER_VERSION ||
        !['submitted','published'].includes(app.status)) throw conflict('Approve and accept the current agreement before setting up payouts.');
    // Keep network requests outside the writer lock. Recheck the exact revision
    // after Stripe responds, so a pause, correction or withdrawal always wins.
    const stripe = input.action === 'onboard' ? await payouts.start(id, { mode: input.mode }) : await payouts.status(id);
    if (stripe.url) return { url: stripe.url };
    return db.transaction(async () => {
      let latest = await validate(id, input);
      if (stripe.state === 'ready' && latest.status === 'submitted') {
        const now = Date.now();
        const consent = await current(id);
        if (consent?.revision !== approval.revision || !consent.agreed_at) throw conflict('This agreement has changed.');
        await checkInventory(latest, JSON.parse(latest.draft));
        await db.prepare('UPDATE artist_approvals SET ready_at=?,published_at=? WHERE app_id=? AND revision=?')
          .run(now, now, id, approval.revision);
        await queueSellerNotice(db, config, latest, now, 'ready');
        latest = await publish(latest, await publication.get(id), now);
        await activity(db, 'application', id, 'system', 'seller_ready', SELLER_VERSION, now);
      }
      return { ...await view(latest), stripe };
    });
  }
  return { summary, checkInventory, supersede, accept, recordSale, expireDelistings, seller };
}
