import { randomUUID } from 'node:crypto';
import {
  checkDraft, cleanEmail, emptyDraft, trustedLink, cents, POLICY_VERSION, campaignId, normalPhone, catalogMarket, artistCatalogUrl, publicVisit,
} from '../shared/intake.mjs';
import { isPilot, checkIdentity, createSellerService } from './seller.mjs';
import { IntakeError } from './errors.mjs';
import { updateSuppliedCredit } from './photo-credits.mjs';
import { parsePublication } from './publications.mjs';
import { artworkClassification } from '../shared/artwork-taxonomy.mjs';
import { syncArtworkTaxonomy } from './artwork-taxonomy.mjs';
import { draftLinkRecipient, queueDraftLink, queuePublicationNotice, queueReceipt, queueReviewNotification, queueSellerNotice } from './mail.mjs';
import { DAY, HOUR, digest, rateLimit, secret } from './security.mjs';

export const editable = (status) => ['draft', 'changes_requested'].includes(status);

async function activity(db, kind, id, actor, action, note, now) {
  await db.prepare(`INSERT INTO audit(subject_kind,subject_id,actor,action,note,created_at)
    VALUES(?,?,?,?,?,?)`).run(kind, id, actor, action, note, now);
}

async function versionRecord(db, application, kind, now) {
  await db.prepare(`INSERT INTO versions(app_id,revision,kind,data,policy_version,created_at)
    VALUES(?,?,?,?,?,?)`).run(application.id, application.revision, kind, application.draft, application.policy_version, now);
}

function assetView(row) {
  return { id: row.id, role: row.role, width: row.width, height: row.height, bytes: row.bytes };
}

async function checkAssets(db, appId, draft) {
  const assets = new Map((await db.prepare('SELECT id,role FROM assets WHERE app_id=?').all(appId)).map((row) => [row.id, row.role]));
  if ((draft.profile.portrait && assets.get(draft.profile.portrait.id) !== 'portrait') ||
      draft.works.some((work) => work.images.some((image) => assets.get(image.id) !== 'work'))) {
    throw new IntakeError(422, 'A photo is unavailable. Please upload it again.');
  }
}

function checkComplete(draft, options) {
  const issues = checkDraft(draft, options);
  if (Object.keys(issues).length) throw new IntakeError(422, 'Review the highlighted details and try again.', issues);
}

function blockedIfStale(app, revision) {
  if (app.revision !== revision) {
    throw new IntakeError(409, 'A newer version of this submission is saved. Review it before you continue.');
  }
}

function reference(id) {
  return id.slice(0, 8).toUpperCase();
}

export function publicProjection(application, timestamp, slug) {
  const { profile: p, works } = JSON.parse(application.draft);
  const visit = publicVisit(p);
  const asset = ({ id, alt }, defaultAlt) => ({
    id, src: '/api/catalog/media/' + id, alt: alt?.trim() || defaultAlt,
  });
  return {
    slug, name: p.name.trim(), city: p.city.trim(), market:catalogMarket(p.city), region: p.region.trim(), bio: p.bio.trim(),
    pronouns: p.pronouns.trim() || null, website: trustedLink(p.website) || null,
    contactLink: trustedLink(p.contactLink) || null, portrait: asset(p.portrait, 'Portrait of ' + p.name.trim()),
    ...(visit && { visit }),
    updatedAt: new Date(timestamp).toISOString(),
    works: works.filter((work) => work.availability === 'available').map((w) => ({
      id: w.id, title: w.title.trim(), story: w.story.trim(), medium: w.medium.trim(),
      ...artworkClassification(w),
      viewAt: (w.viewAt ?? []).filter(place => visit?.[place]),
      year: w.year.trim() || null, edition: w.edition.trim() || null,
      dimensions: { height: Number(w.height), width: Number(w.width), depth: w.depth.trim() ? Number(w.depth) : null, unit: w.units },
      price: { amountMinor: cents(w.price), currency: w.currency },
      availability: 'available', verifiedAt: new Date(timestamp).toISOString(),
      seller:w.seller, galleryName:w.seller==='gallery' ? w.galleryName.trim() : null,
      images: w.images.map((image) => ({ ...asset(image, w.title.trim()), credit: image.credit.trim() })),
    })),
  };
}

async function replacePublication(db, app, projection, now) {
  await db.prepare(`INSERT INTO publications(app_id,slug,data,revision,published_at) VALUES(?,?,?,?,?)
    ON CONFLICT(app_id) DO UPDATE SET data=excluded.data,revision=excluded.revision,published_at=excluded.published_at`)
    .run(app.id, projection.slug, JSON.stringify(projection), app.revision, now);
  await syncArtworkTaxonomy(db, app.id, app.revision, projection.works);
  await db.prepare('DELETE FROM public_assets WHERE app_id=?').run(app.id);
  const insert = db.prepare('INSERT INTO public_assets(app_id,asset_id) VALUES(?,?)');
  await insert.run(app.id, projection.portrait.id);
  for (const work of projection.works) {
    for (const image of work.images) await insert.run(app.id, image.id);
  }
}

export function createIntake(db, config, { payouts, commissions } = {}) {
  const findApp = db.prepare('SELECT * FROM applications WHERE id=?');
  const findEmail = db.prepare('SELECT * FROM applications WHERE lower(email)=lower(?)');
  const assets = db.prepare('SELECT id,role,width,height,bytes FROM assets WHERE app_id=? ORDER BY created_at');
  const publication = db.prepare('SELECT * FROM publications WHERE app_id=?');

  const sellers = createSellerService({ db, config, get, view, publication, replacePublication, publish, activity, versionRecord, payouts, commissions, report });

  async function get(id) {
    const app = await findApp.get(id);
    if (!app) throw new IntakeError(404, 'We couldn’t find this submission.');
    return app;
  }

  async function view(app) {
    const live = await publication.get(app.id);
    const draft = JSON.parse(app.draft);
    // Saved drafts may predate the portrait-only upload.
    delete draft.profile.portraitRights;
    if (draft.profile.portrait) {
      const { id, alt } = draft.profile.portrait;
      draft.profile.portrait = { id, alt };
    }
    const profile = live && parsePublication(live.data);
    const catalogUrl = profile && artistCatalogUrl(config.catalogOrigin,profile);
    const pilot = isPilot(config,app);
    return {
      id: app.id, reference: reference(app.id), email: draft.profile.email, status: app.status, revision: app.revision,
      ...(pilot ? { artistPilot: true, seller: await sellers.summary(app) } : {}),
      draft, canEmailLink: pilot || config.mailEnabled !== false, reviewNote: app.review_note, policyVersion: app.policy_version,
      updatedAt: app.updated_at, submittedAt: app.submitted_at, assets: (await assets.all(app.id)).map(assetView),
      isPublished: Boolean(live),
      catalogUrl,
      emailVerified: Boolean(app.email),
      payoutSetupUrl: !pilot && catalogUrl && app.email && config.artStripe ? new URL('/saved',config.catalogOrigin).href : null,
      publishedWorks: profile ? profile.works.map(({ id, title, price }) => ({ id, title, ...(pilot ? { amount:price?.amountMinor } : {}), catalogUrl:catalogUrl+'/'+id })) : [],
    };
  }

  async function insertDraft(email, campaign, now) {
    const id = randomUUID();
    const draft = emptyDraft();
    draft.profile.email = email || '';
    await db.prepare(`INSERT INTO applications(id,email,campaign,status,revision,draft,created_at,updated_at)
      VALUES(?,?,?,'draft',1,?,?,?)`).run(id, email, campaign, JSON.stringify(draft), now, now);
    await activity(db, 'application', id, 'artist', 'started', '', now);
    return get(id);
  }

  async function openSession(app, now) {
    const session = secret();
    await db.prepare('INSERT INTO artist_sessions(hash,app_id,expires_at) VALUES(?,?,?)')
      .run(digest(session), app.id, now + 7 * DAY);
    return { session, application: await view(app) };
  }

  function createDraft(campaign) {
    return db.transaction(async () => {
      const now = Date.now();
      return openSession(await insertDraft(null, campaign, now), now);
    });
  }

  function start(email, campaign, create) {
    return db.transaction(async () => {
      const now = Date.now();
      let app = await findEmail.get(email);
      if (config.artistPilot && (campaign !== 'artist-pilot' || !config.pilotEmails.includes(email) ||
          (app && !isPilot(config, app)))) return;
      if (!app && create) {
        app = await insertDraft(email, campaign, now);
        if (config.artistPilot) await db.prepare('INSERT INTO artist_accounts(app_id,created_at) VALUES(?,?)').run(app.id,now);
      }
      if (app) await queueDraftLink(db, config, app, now);
    });
  }

  async function sendLink(id) {
    const recipient = draftLinkRecipient(await get(id));
    if (!recipient) throw new IntakeError(422, 'Enter a valid email address in your profile before requesting a link.');
    if (!(await rateLimit(db, config.mailKey, 'mail-email', recipient, 4, HOUR))) {
      throw new IntakeError(429, 'Please wait before requesting another link.');
    }
    return db.transaction(async () => {
      const app = await get(id);
      if (draftLinkRecipient(app) !== recipient) throw new IntakeError(409, 'Your contact details changed. Request a new link.');
      await queueDraftLink(db, config, app, Date.now());
    });
  }

  function redeem(linkToken) {
    return db.transaction(async () => {
      const now = Date.now();
      const tokenHash = digest(linkToken);
      const link = await db.prepare('SELECT * FROM resume_links WHERE hash=? AND used_at IS NULL AND expires_at>?').get(tokenHash, now);
      if (!link) throw new IntakeError(410, 'This link has expired or has already been opened. Request a new link.');
      let app = await get(link.app_id);
      if (config.artistPilot || app.campaign === 'artist-pilot') {
        if (!isPilot(config,app) || !config.pilotEmails.includes(app.email) || link.recipient !== app.email) {
          throw new IntakeError(410, 'Request a new private link for this artist account.');
        }
        const result = await db.prepare(`UPDATE artist_accounts SET verified_at=COALESCE(verified_at,?),
          last_login_at=?,login_count=login_count+1 WHERE app_id=?`).run(now,now,app.id);
        if (!result.changes) throw new IntakeError(410, 'This artist account is unavailable.');
      }
      if (link.recipient) {
        if (draftLinkRecipient(app) !== link.recipient) throw new IntakeError(410, 'Your contact details changed. Request a new link from your submission.');
        if (!app.email && !(await findEmail.get(link.recipient))) {
          await db.prepare('UPDATE applications SET email=? WHERE id=?').run(link.recipient, app.id);
          app = await get(app.id);
        }
      }
      await db.prepare('UPDATE resume_links SET used_at=? WHERE hash=?').run(now, tokenHash);
      return openSession(app, now);
    });
  }

  async function issueLink(appId, expiresAt) {
    const token = secret();
    await db.prepare('INSERT INTO resume_links(hash,app_id,expires_at) VALUES(?,?,?)')
      .run(digest(token), appId, expiresAt);
    return token;
  }

  function transferSession(session) {
    return db.transaction(async () => {
      const now = Date.now();
      const previous = await db.prepare('SELECT app_id FROM artist_sessions WHERE hash=? AND expires_at>?')
        .get(digest(session), now);
      return previous ? issueLink(previous.app_id, now + 5 * 60_000) : null;
    });
  }

  function issueSavedLink(id) {
    return db.transaction(async () => {
      const app = await get(id);
      if (app.status === 'withdrawn') throw new IntakeError(409, 'This submission has been withdrawn.');
      return config.publicUrl + '/resume#' + await issueLink(id, Date.now() + 180 * DAY);
    });
  }

  function save(id, revision, draft) {
    return db.transaction(async () => {
      const app = await get(id);
      if (!editable(app.status)) throw new IntakeError(409, 'This submission is under review. You can send a correction from its status page.');
      const previous = JSON.parse(app.draft);
      draft.profile.email ??= previous.profile.email ?? app.email ?? '';
      checkIdentity(config, app, draft);
      // Older forms omit visit choices, categories and tags. Preserve fields
      // omitted by such clients while respecting explicit opt-outs.
      if (previous.profile.visit) draft.profile.visit ??= previous.profile.visit;
      for (const work of draft.works) {
        const prior = previous.works.find(row => row.id === work.id);
        if (prior?.viewAt) work.viewAt ??= prior.viewAt;
        if (prior?.categories) work.categories ??= prior.categories;
        if (prior?.tags) work.tags ??= prior.tags;
      }
      const document = JSON.stringify(draft);
      if (document === app.draft) return { revision: app.revision, updatedAt: app.updated_at };
      blockedIfStale(app, revision);
      await checkAssets(db, id, draft);
      const now = Date.now();
      await db.prepare('UPDATE applications SET draft=?,revision=revision+1,updated_at=? WHERE id=?').run(document, now, id);
      const priorCredits = new Map(previous.works.flatMap(work=>work.images.map(image=>[image.id,image.credit])));
      for (const work of draft.works) for (const image of work.images) {
        if (image.credit!==priorCredits.get(image.id)) await updateSuppliedCredit(db,'work',image.id,image.credit);
      }
      return { revision: app.revision + 1, updatedAt: now };
    });
  }

  function submit(id, revision) {
    return db.transaction(async () => {
      const app = await get(id);
      if (['submitted', 'published'].includes(app.status)) return view(app);
      if (!editable(app.status)) throw new IntakeError(409, 'This submission has been withdrawn.');
      blockedIfStale(app, revision);
      const draft = JSON.parse(app.draft);
      checkIdentity(config, app, draft);
      checkComplete(draft, { visitGalleries: config.visitGalleries ?? [] });
      if (isPilot(config, app)) await sellers.checkInventory(app, draft);
      await checkAssets(db, id, draft);
      const now = Date.now();
      await db.prepare(`UPDATE applications SET status='submitted', revision=revision+1, updated_at=?, submitted_at=?,
        first_submitted_at=COALESCE(first_submitted_at,?), review_note='', policy_version=? WHERE id=?`)
        .run(now, now, now, POLICY_VERSION, id);
      const updated = await get(id);
      await versionRecord(db, updated, 'submitted', now);
      await activity(db, 'application', id, 'artist', 'submitted', '', now);
      if (isPilot(config, app) || config.mailEnabled !== false) await queueReceipt(db, config, updated, now);
      await queueReviewNotification(db, config, updated, now);
      return view(updated);
    });
  }

  function beginRevision(id, revision) {
    return db.transaction(async () => {
      const app = await get(id);
      if (app.status === 'changes_requested') return view(app);
      if (app.status !== 'published') throw new IntakeError(409, 'A published profile is required to start an update.');
      blockedIfStale(app, revision);
      const now = Date.now();
      const draft = { ...JSON.parse(app.draft), step: 'profile' };
      if (isPilot(config, app)) {
        const { orders, directSales, delistings } = await sellers.summary(app);
        const closed = new Set([...orders.filter(o => o.state === 'paid'), ...directSales, ...delistings.filter(d => d.removed_at)].map(w => w.work_id));
        draft.works = draft.works.filter(work => !closed.has(work.id));
        await sellers.supersede(id, now);
      }
      await db.prepare(`UPDATE applications SET status='changes_requested', draft=?, revision=revision+1,
        updated_at=?, review_note='' WHERE id=?`).run(JSON.stringify(draft), now, id);
      await activity(db, 'application', id, 'artist', 'revision_started', '', now);
      return view(await get(id));
    });
  }

  function report(id, { key, kind, workId, salePrice, note = '' }, saleRevision) {
    return db.transaction(async () => {
      const app = await get(id);
      if (await db.prepare('SELECT 1 FROM reports WHERE app_id=? AND request_key=?').get(id, key)) return view(app);
      if (app.status === 'withdrawn' || (app.status === 'draft' && kind !== 'withdrawal')) {
        throw new IntakeError(409, 'This action is unavailable for the current submission.');
      }
      if (kind === 'correction' && !note) throw new IntakeError(422, 'Tell us what needs to change.');
      const now = Date.now();
      const draft = JSON.parse(app.draft);
      const live = await publication.get(id);
      if (saleRevision !== undefined) {
        blockedIfStale(app, saleRevision);
        if (!live || !JSON.parse(live.data).works.some(work => work.id === workId)) {
          throw new IntakeError(409, 'Only a listed work can be sold through your dashboard.');
        }
      }
      if (kind === 'sale') {
        const work = draft.works.find((item) => item.id === workId);
        const publicWork = live && JSON.parse(live.data).works.some((item) => item.id === workId);
        if (!work && !publicWork) throw new IntakeError(404, 'We couldn’t find that work.');
        if (config.artStripe && await db.prepare("SELECT 1 FROM art_sandbox_orders WHERE application_id=? AND work_id=? AND state IN ('reserved','paid')").get(id,workId)) {
          throw new IntakeError(409,'This artwork has an active or completed sandbox order. Review it with the ArtSouthwest team.');
        }
        if (isPilot(config,app)) await sellers.recordSale(app,workId,salePrice,live,now);
        if (work) work.availability = 'sold';
      }
      await db.prepare('INSERT INTO reports(app_id,request_key,kind,work_id,note,created_at) VALUES(?,?,?,?,?,?)')
        .run(id, key, kind, kind === 'sale' ? workId : null, note, now);
      let status = app.status;
      if (kind === 'withdrawal') {
        status = 'withdrawn';
        if (isPilot(config,app)) {
          const { orders, directSales } = await sellers.summary(app);
          const sold = new Set(orders.filter(o => o.state === 'paid').map(o => o.work_id));
          if (live && JSON.parse(live.data).works.some(w => !sold.has(w.id))) {
            throw new IntakeError(409, 'Delist your remaining works before withdrawing your profile.');
          }
          if (directSales.some(s => s.commission_status !== 'paid')) {
            throw new IntakeError(409, 'Resolve outstanding commissions with ArtSouthwest before withdrawing your profile.');
          }
          await sellers.supersede(id, now);
        }
        await db.prepare('DELETE FROM publications WHERE app_id=?').run(id);
      }
      await db.prepare('UPDATE applications SET status=?,revision=revision+1,draft=?,updated_at=? WHERE id=?')
        .run(status, JSON.stringify(draft), now, id);
      const updated = await get(id);
      if (kind === 'sale' && live) {
        const projection = parsePublication(live.data);
        projection.works = projection.works.filter((item) => item.id !== workId);
        projection.updatedAt = new Date(now).toISOString();
        await replacePublication(db, updated, projection, now);
      }
      if (kind === 'sale' && isPilot(config,app)) await queueSellerNotice(db,config,updated,now,'sale');
      await versionRecord(db, updated, kind, now);
      await activity(db, 'application', id, 'artist', kind, (kind === 'sale' ? workId + ' ' : '') + note, now);
      return view(updated);
    });
  }

  async function validatePublication(app) {
    const draft = JSON.parse(app.draft);
    checkIdentity(config, app, draft);
    checkComplete(draft, { publishing: true, policyVersion: app.policy_version, visitGalleries: config.visitGalleries ?? [] });
    if (!catalogMarket(draft.profile.city)) {
      throw new IntakeError(422, 'Choose a Taos or Santa Fe area location before publishing.');
    }
    await checkAssets(db, app.id, draft);
    return draft;
  }

  async function publish(app, live, now) {
    await validatePublication(app);
    await db.prepare("UPDATE applications SET status='published',revision=revision+1,updated_at=?,review_note='' WHERE id=?")
      .run(now, app.id);
    const updated = await get(app.id);
    const profile = publicProjection(updated, now, live?.slug || 'artist-' + app.id);
    await replacePublication(db, updated, profile, now);
    await versionRecord(db, updated, 'published', now);
    if (isPilot(config, app) || (!live && config.mailEnabled !== false)) {
      await queuePublicationNotice(db,config,updated,profile,now);
    }
    return updated;
  }

  function review(id, { revision, action, note, clearance }) {
    return db.transaction(async () => {
      const app = await get(id);
      blockedIfStale(app, revision);
      const live = await publication.get(id);
      if (!['submitted', 'published', 'changes_requested'].includes(app.status)) {
        throw new IntakeError(409, 'This submission is unavailable for editorial review.');
      }
      const now = Date.now();
      const pilot = isPilot(config, app);
      if (action === 'publish' || action === 'accept') {
        if (pilot !== (action === 'accept')) throw new IntakeError(409, 'Review the artist agreement and payout steps before publishing.');
        if (app.status === 'changes_requested') throw new IntakeError(409, 'Wait for the artist to send the updated submission.');
        if (!clearance || !note) throw new IntakeError(422, 'Confirm clearance and record the evidence before approval.');
        if (pilot) await sellers.accept(app, await validatePublication(app), now);
        else await publish(app, live, now);
      }
      if (pilot && ['changes', 'pause'].includes(action)) await sellers.supersede(id, now);
      if (action === 'changes') {
        if (!note) throw new IntakeError(422, 'Write the changes you want the artist to make.');
        await db.prepare("UPDATE applications SET status='changes_requested',revision=revision+1,updated_at=?,review_note=? WHERE id=?")
          .run(now, note, id);
        if ((pilot || config.mailEnabled !== false) && app.email) await queueDraftLink(db, config, app, now, note);
      }
      if (action === 'pause') {
        if (!live || !note) throw new IntakeError(422, 'Record why this profile needs to come down.');
        await db.prepare('DELETE FROM publications WHERE app_id=?').run(id);
        await db.prepare('UPDATE applications SET status=?,revision=revision+1,updated_at=? WHERE id=?')
          .run(app.status === 'published' ? 'submitted' : app.status, now, id);
      }
      await activity(db, 'application', id, config.reviewerId, action, note, now);
      return view(await get(id));
    });
  }

  async function purchaseDetails(input) {
    const live = await db.prepare('SELECT app_id,data FROM publications WHERE slug=?').get(input.artist);
    const profile = live && parsePublication(live.data);
    const work = profile?.works.find(item => item.id === input.work && item.availability === 'available');
    if (!work || (config.artStripe && await db.prepare(`SELECT 1 FROM art_sandbox_orders
      WHERE application_id=? AND work_id=? AND state IN ('paid','reserved')`).get(live.app_id, work.id))) {
      throw new IntakeError(409, 'This work is no longer available. Refresh the page to check its status.');
    }
    const gallery = work.galleryName ? ' Represented by ' + work.galleryName + '.' : '';
    // Open callbacks are unique per campaign and phone. Keep separate works distinct.
    return {
      campaign: 'purchase:' + live.app_id + ':' + work.id,
      question: `Purchase inquiry for “${work.title}” by ${profile.name}.${gallery} ${artistCatalogUrl(config.catalogOrigin, profile)}/${work.id}`,
    };
  }

  function callback(input) {
    const phone = normalPhone(input.phone);
    if (!phone) throw new IntakeError(422, 'Enter a phone number with its area code.', { phone: 'Check the area code and digits.' });
    return db.transaction(async () => {
      const inquiry = input.work && await purchaseDetails(input);
      const campaign = inquiry ? inquiry.campaign : campaignId(input.campaign);
      const key = inquiry ? campaign + ':' + input.key : input.key;
      const existing = await db.prepare(`SELECT id FROM callbacks WHERE request_key=? OR
        (campaign=? AND phone=? AND status IN ('open','acknowledged'))`).get(key, campaign, phone);
      if (existing) return;
      const now = Date.now();
      const id = randomUUID();
      await db.prepare(`INSERT INTO callbacks(id,request_key,campaign,name,phone,best_time,question,consent_at,owner,status,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,'open',?)`)
        .run(id, key, campaign, input.name, phone, input.bestTime ?? '', inquiry?.question ?? input.question, now, config.callbackOwner, now);
      await activity(db, 'callback', id, inquiry ? 'collector' : 'artist', 'requested', '', now);
    });
  }

  function updateCallback(id, status, note) {
    return db.transaction(async () => {
      const previous = await db.prepare('SELECT status FROM callbacks WHERE id=?').get(id);
      if (!previous) throw new IntakeError(404, 'We couldn’t find that call request.');
      if (['closed', 'completed'].includes(previous.status)) throw new IntakeError(409, 'This request has already closed.');
      const now = Date.now();
      await db.prepare('UPDATE callbacks SET status=?,note=?,updated_at=? WHERE id=?').run(status, note, now, id);
      await activity(db, 'callback', id, config.reviewerId, status, note, now);
    });
  }

  async function previewArtists() {
    if (!config.artistPilot) return [];
    const rows = await db.prepare(`SELECT a.id,a.updated_at,a.draft,p.data AS published,a.status
      FROM applications a LEFT JOIN publications p ON a.id=p.app_id
      WHERE a.campaign='artist-pilot' AND a.status IN ('submitted','published') ORDER BY a.updated_at DESC`).all();
    const paid = config.artStripe ? await db.prepare(`SELECT application_id,work_id FROM art_sandbox_orders o
      JOIN applications a ON a.id=o.application_id WHERE a.campaign='artist-pilot' AND o.state='paid'`).all() : [];
    const sold = new Set(paid.map(row => row.application_id + '/' + row.work_id));
    return rows.map(row => {
      const published = row.status === 'published' && Boolean(row.published);
      const profile = published ? parsePublication(row.published)
        : publicProjection(row, row.updated_at, 'artist-' + row.id);
      profile.works = profile.works.filter(work => !sold.has(row.id + '/' + work.id));
      return { id: row.id, profile, published };
    });
  }

  async function detail(id) {
    const app = await get(id);
    const sandboxOrders=config.artStripe ? await db.prepare(`SELECT o.id,o.title,o.state,o.amount,o.fee,o.created_at,s.tax FROM art_sandbox_orders o LEFT JOIN art_settlements s ON s.order_id=o.id
      WHERE o.application_id=? ORDER BY o.created_at DESC LIMIT 50`).all(id) : null;
    return {
      ...await view(app),
      sandboxOrders,
      preview: Boolean(isPilot(config, app) && config.previewCatalog?.renderer),
      history: await db.prepare(`SELECT actor,action,note,created_at FROM audit
        WHERE subject_kind='application' AND subject_id=? ORDER BY id DESC LIMIT 100`).all(id),
      reports: await db.prepare('SELECT kind,work_id,created_at,note FROM reports WHERE app_id=? ORDER BY created_at DESC').all(id),
    };
  }

  async function overview() {
    const email = db.postgres ? "draft::jsonb #>> '{profile,email}'" : "json_extract(draft,'$.profile.email')";
    const name = db.postgres ? "draft::jsonb #>> '{profile,name}'" : "json_extract(draft,'$.profile.name')";
    const portraitId = db.postgres ? "draft::jsonb #>> '{profile,portrait,id}'" : "json_extract(draft,'$.profile.portrait.id')";
    const workCount = db.postgres ? "jsonb_array_length(draft::jsonb->'works')" : "json_array_length(draft,'$.works')";
    const approvals = config.artistPilot ? `campaign,
      (SELECT accepted_at FROM artist_approvals a WHERE a.app_id=applications.id AND a.superseded_at IS NULL) AS accepted_at,
      (SELECT agreed_at FROM artist_approvals a WHERE a.app_id=applications.id AND a.superseded_at IS NULL) AS agreed_at,` : '';
    const applications = await db.prepare(`SELECT id,${approvals}COALESCE(${email},email,'') AS email,status,updated_at,submitted_at,
      COALESCE(NULLIF(${name},''),'Untitled submission') AS name,
      ${portraitId} AS portrait_id,
      ${workCount} AS work_count,
      EXISTS(SELECT 1 FROM publications p WHERE p.app_id=applications.id) AS published
      FROM applications ORDER BY updated_at DESC LIMIT 250`).all();
    const callbacks = await db.prepare(`SELECT id,name,phone,best_time,question,consent_at,owner,status,note,updated_at
      FROM callbacks ORDER BY status IN ('open','acknowledged') DESC,updated_at DESC LIMIT 250`).all();
    const notifications = await db.prepare(`SELECT id,app_id,kind,state,attempts,created_at,sent_at,last_error,next_at
      FROM outbox ORDER BY state='failed' DESC,created_at DESC LIMIT 100`).all();
    const metrics = await db.prepare(`SELECT
      (SELECT count(*) FROM landing_sessions) AS visits,
      (SELECT count(*) FROM applications) AS started,
      (SELECT count(*) FROM applications WHERE first_submitted_at IS NOT NULL) AS submitted,
      (SELECT count(*) FROM callbacks) AS callback_requests,
      (SELECT count(*) FROM callbacks WHERE status='completed') AS callbacks_completed,
      (SELECT count(*) FROM assets) AS validated_assets,
      (SELECT count(*) FROM publications) AS published`).get();
    const campaignStats = db.prepare(`WITH selected_campaign AS (SELECT CAST(? AS TEXT) AS id)
      SELECT
      (SELECT count(*) FROM landing_sessions WHERE campaign=(SELECT id FROM selected_campaign)) AS visits,
      (SELECT count(*) FROM applications WHERE campaign=(SELECT id FROM selected_campaign)) AS started,
      (SELECT count(*) FROM applications WHERE campaign=(SELECT id FROM selected_campaign) AND first_submitted_at IS NOT NULL) AS submitted,
      (SELECT count(*) FROM callbacks WHERE campaign=(SELECT id FROM selected_campaign)) AS callback_requests,
      (SELECT count(*) FROM callbacks WHERE campaign=(SELECT id FROM selected_campaign) AND status='completed') AS callbacks_completed,
      (SELECT count(*) FROM assets m JOIN applications a ON a.id=m.app_id WHERE a.campaign=(SELECT id FROM selected_campaign)) AS validated_assets,
      (SELECT count(*) FROM publications p JOIN applications a ON a.id=p.app_id WHERE a.campaign=(SELECT id FROM selected_campaign)) AS published`);
    const campaignMetrics = await campaignStats.get('taos-artists');
    const pilotMetrics = config.artistPilot ? await campaignStats.get('artist-pilot') : undefined;
    return { pilotMetrics, applications: applications.map(item => ({ ...item, reference: reference(item.id) })),
      callbacks, notifications, metrics, campaignMetrics, storage: db.postgres ? 'Neon' : 'SQLite' };
  }

  return { get, view, createDraft, start, sendLink, redeem, transferSession, issueSavedLink, save, submit,
    beginRevision, report, review, detail, overview, callback, updateCallback, previewArtists,
    seller: sellers.seller, expireDelistings: sellers.expireDelistings };
}
