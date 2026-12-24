import { createHmac, randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import express from 'express';
import { z } from 'zod';
import { MAX_BYTES, cleanEmail } from '../shared/intake.mjs';
import { IntakeError } from './errors.mjs';
import { recordUpload } from './photo-credits.mjs';
import { assetDirectory, mediaPath, prepareImage, writeAsset } from './media.mjs';
import { installArtStripe } from './art-stripe.mjs';
import { authResult, visitorIdentity } from './visit-account.mjs';
import { itineraryCity, itineraryStart, points } from './itinerary.mjs';

const uuid = z.uuid();
const short = z.string().trim().max(120);
const note = z.string().trim().min(1).max(1000);
const money = z.number().int().min(100).max(10_000_000);
const point = z.tuple([z.number().min(35).max(37), z.number().min(-107).max(-105)]);
const routeCategory = z.enum(['art','galleries','experiences','events','food','lodging']);
const listingPath = z.string().max(260).regex(/^\/(?:taos|santa-fe)\/(?:(?:whats-on|galleries|experiences|food|lodging)\/[a-z0-9-]+|artists\/[a-z0-9-]+(?:\/[a-z0-9-]+)?)$/i);
const route = z.object({
  mode:z.enum(['suggested','ai']), note:z.string().max(400), origin:z.string().max(120).optional(),
  originPoint:point.optional(),
  map:z.url().refine(value=>value.startsWith('https://www.google.com/maps/dir/')).optional(),
  stops:z.array(z.object({
    id:z.string().max(40), href:listingPath.optional(), kind:routeCategory.optional(),
    name:z.string().max(260), street:z.string().max(260), source:z.url().refine(value=>value.startsWith('https://')),
    time:z.string().regex(/^\d{2}:\d{2}$/), endTime:z.string().regex(/^\d{2}:\d{2}$/),
    point:point.optional(), duration:z.number().int(), travelMinutes:z.number().int(), wait:z.number().int(),
    reason:z.string().max(500), availability:z.string().max(500),
  })).max(8),
}).transform(plan=>{
  if (plan.origin !== 'Your location' && plan.origin !== 'Your original starting point') return plan;
  const { map,originPoint, ...withoutLocation }=plan;
  return { ...withoutLocation, origin:'Your original starting point' };
});
// Manual stops on either kind of route use current approved listings for addresses.
const manualStops=z.array(z.object({
  day:z.iso.date(),href:listingPath,duration:z.number().int().min(5).max(720).optional(),
  destination:z.union([z.enum(['studio','gallery']),z.string().max(260).regex(/^\/(?:taos|santa-fe)\/galleries\/[a-z0-9-]+$/)]).optional(),
})).max(60);
const preference = z.object({
  version: z.number().int().nonnegative(), state: z.object({
    decisions: z.record(z.string().max(260), z.enum(['saved','passed'])).default({}),
    following:z.array(z.string().regex(/^[a-f0-9]{24}$/)).max(100).optional(),
    profile:z.object({
      name:short, city:itineraryCity, interests:z.array(z.enum(['Gallery','Experience','Dining','Lodging','Event','Exhibition','Artwork'])).max(7),
    }).optional(),
    trips:z.array(z.object({
      id:uuid,name:short.min(1),stops:manualStops,
    })).max(24).optional(),
    plans: z.array(z.object({
      id: uuid, name: short, input: z.object({
        date:z.iso.date(), startTime:z.string().max(5), start:itineraryStart, city:itineraryCity.optional(),
        interests:z.array(routeCategory).max(6).optional(),
        hours:z.string().max(3), interest:z.enum(['mixed','art','history']), transport:z.enum(['walk','drive']),
      }), plan: route, tomorrow: route.optional(), extraStops: manualStops.optional(),
    })).max(12).default([]),
  }),
});
const work = z.object({
  title: short.min(1), artist: short.default(''), medium: short.default(''), size: short.default(''),
  year: z.string().trim().max(12).default(''), notes: z.string().max(1000).default(''),
  acquired:z.union([z.iso.date(),z.literal('')]).optional(), provenance:short.optional(),
  cost:z.number().int().nonnegative().max(1_000_000_000).nullable().optional(),
  alt: short.default(''), photoIds: z.array(uuid).max(8).default([]),
  visibility: z.enum(['private','public','sale']).default('private'),
  price: money.nullable().default(null), clearance: z.boolean().default(false),
}).superRefine((item, ctx) => {
  const issue = (path,message) => ctx.addIssue({ code:'custom',path:[path],message });
  if (item.visibility !== 'private' && !item.clearance) issue('clearance','Confirm permission to publish the artwork and photos.');
  if (item.visibility === 'sale' && !item.price) issue('price','Enter a price for the listing.');
  if (item.visibility !== 'private' && item.photoIds.length && !item.alt) issue('alt','Describe the artwork for screen readers.');
});
const emailRequest = z.object({ email:cleanEmail });
const signIn = emailRequest.extend({ otp:z.string().regex(/^\d{6}$/) });
const offerStart = z.object({ workId:uuid, amount:money.optional(), message:note, id:uuid });
const offerAction = z.object({
  id:uuid, action:z.enum(['message','counter','accept','decline','withdraw','link','paid','received']),
  message:note.optional(), amount:money.optional(), url:z.string().max(500).optional(),
});
const studio = z.object({
  name:short.min(1), practice:short, area:short, visitingHours:short.default(''), open:z.boolean().default(false), bio:z.string().max(1500),
  website:z.url().refine(value=>value.startsWith('https://')).or(z.literal('')).default(''),
  galleries:z.array(z.object({ name:short.min(1), note:short })).max(12),
  portrait:uuid.nullable().default(null), workIds:z.array(uuid).max(30).default([]),
});

function sandboxPayment(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (url.hostname === 'buy.stripe.com' && /^\/test_[a-z0-9]+$/i.test(url.pathname)) return url.href;
    if (url.hostname === 'sandbox.square.link' && /^\/u\/[a-z0-9]+$/i.test(url.pathname)) return url.href;
    if (url.hostname === 'www.sandbox.paypal.com' && ['/checkoutnow','/cgi-bin/webscr'].includes(url.pathname)) return url.href;
  } catch {}
  return null;
}

function projectWork(row, owner) {
  const { notes, clearance, acquired, provenance, cost, ...body } = JSON.parse(row.body);
  return { ...body, id:row.id, visibility:row.visibility, mine: row.owner_id === owner,
    ...(row.owner_id === owner ? { notes, clearance, acquired, provenance, cost } : {}) };
}

export function installVisit({ api, app, db, config, media, requireRate, onInventoryChange, auth = visitorIdentity(config) }) {
  const router = express.Router();
  api.use('/visit-app', router);

  async function identity(req,res,optional=false) {
    if (auth) {
      const result = await auth(req,res).getSession();
      const user = result.data?.user;
      const id = user?.emailVerified && typeof user.id === 'string' && user.id.length <= 160 && user.id;
      if (id) return { id, email:typeof user.email==='string'?user.email.toLowerCase():null, name: String(user.name || 'Collector').slice(0,120) };
      if (result.error && !optional) throw new IntakeError(503,'We couldn’t verify your sign-in. Try again.');
    }
    if (!optional) throw new IntakeError(401,'Sign in first.');
    return null;
  }
  const member = async (req,res,next) => { res.locals.visitor = await identity(req,res); next(); };
  installArtStripe({ app,router,config,db,member,identity,requireRate,onInventoryChange });
  router.get('/session', async (req,res) => {
    const user=await identity(req,res,true);
    res.json({ user:user?{id:user.id,name:user.name}:null, signInAvailable:Boolean(auth), demo:config.mobileDemo, waypoints:points,
      ...(config.mapsEmbedKey ? {mapsEmbedKey:config.mapsEmbedKey} : {}),
      ...(config.itineraryKey ? {aiAvailable:true} : {}),
      ...(config.artStripe?{artStripe:true}:{}) });
  });
  router.post('/sign-in/code', async (req,res) => {
    if (!auth) throw new IntakeError(503,'Account sign-in is unavailable.');
    await requireRate(req,'visit-auth-code',6);
    const {email} = emailRequest.parse(req.body);
    authResult(await auth(req,res).emailOtp.sendVerificationOtp({email,type:'sign-in'}),503,'We couldn’t send a code.');
    res.sendStatus(204);
  });
  router.post('/sign-in', async (req,res) => {
    if (!auth) throw new IntakeError(503,'Account sign-in is unavailable.');
    await requireRate(req,'visit-auth',15);
    const {email,otp} = signIn.parse(req.body);
    authResult(await auth(req,res).signIn.emailOtp({email,otp,name:'Collector'}),422,'Check your sign-in code and try again.');
    res.sendStatus(204);
  });
  router.post('/sign-out', async (req,res) => {
    if (auth) authResult(await auth(req,res).signOut(),503,'Try signing out again.');
    res.sendStatus(204);
  });

  router.get('/state',member, async (_req,res) => {
    const row = await db.prepare('SELECT data,version FROM visit_preferences WHERE owner_id=?').get(res.locals.visitor.id);
    res.json(row ? { version:row.version,state:JSON.parse(row.data) } : { version:0,state:{ decisions:{},plans:[] } });
  });
  router.put('/state',member, async (req,res) => {
    if (req.body?.viewer && req.body.viewer!==res.locals.visitor.id) throw new IntakeError(401,'Your sign-in has changed. Reload this page.');
    const {version,state} = preference.parse(req.body);
    if (Object.keys(state.decisions).length > 400) throw new IntakeError(422,'Remove older choices before saving more.');
    const {id} = res.locals.visitor;
    const changed = await db.transaction(async () => {
      const row = await db.prepare('SELECT version FROM visit_preferences WHERE owner_id=?').get(id);
      if ((row?.version ?? 0) !== version) return false;
      await db.prepare(`INSERT INTO visit_preferences (owner_id,version,data,updated_at) VALUES (?,?,?,?)
        ON CONFLICT(owner_id) DO UPDATE SET version=excluded.version,data=excluded.data,updated_at=excluded.updated_at`)
        .run(id,version+1,JSON.stringify(state),Date.now());
      return true;
    });
    if (!changed) throw new IntakeError(409,'Your collection changed on another device. Refresh and try again.');
    res.json({ version:version+1 });
  });

  const ownsMedia = async (owner,ids) => {
    for (const id of new Set(ids)) {
      if (!await db.prepare('SELECT id FROM visit_media WHERE id=? AND owner_id=?').get(id,owner)) {
        throw new IntakeError(422,'Upload your own photos before attaching them.');
      }
    }
  };
  const activeUploads = new Set();
  router.post('/photos',member, async (req,res,next) => {
    const owner = res.locals.visitor.id;
    await requireRate(req,'visit-photos',18);
    if (activeUploads.has(owner) || activeUploads.size >= 3) throw new IntakeError(429,'Wait for the active upload to finish.');
    activeUploads.add(owner);
    let released = false;
    const done = () => {
      if (!released) {released=true;activeUploads.delete(owner);}
    };
    res.once('finish',done);
    res.once('close',done);
    next();
  }, express.raw({type:'application/octet-stream',limit:MAX_BYTES,inflate:false}), async (req,res) => {
    const owner = res.locals.visitor.id;
    const count = await db.prepare('SELECT COUNT(*) AS count FROM visit_media WHERE owner_id=?').get(owner);
    if (Number(count.count) >= 120) throw new IntakeError(422,'This collection has reached its photo limit.');
    const prepared = await prepareImage(req.body);
    const id = media ? await media.write(req.body,prepared) : await writeAsset(config.dataDir,req.body,prepared);
    try {
      await db.transaction(async()=>{
        await db.prepare('INSERT INTO visit_media(id,owner_id,created_at) VALUES(?,?,?)').run(id,owner,Date.now());
        await recordUpload(db,{id,kind:'collection',embedded:prepared.embedded});
      });
    } catch (error) {
      await (media ? media.remove(id) : rm(assetDirectory(config.dataDir,id),{recursive:true,force:true})).catch(()=>{});
      throw error;
    }
    res.status(201).json({ id });
  });
  router.get('/photos/:id',member, async (req,res) => {
    const id = uuid.parse(req.params.id);
    const owner = res.locals.visitor.id;
    const row = await db.prepare(`SELECT m.id FROM visit_media m WHERE m.id=? AND (m.owner_id=? OR EXISTS (
      SELECT 1 FROM visit_work_media wm JOIN visit_works w ON w.id=wm.work_id
      WHERE wm.media_id=m.id AND (w.owner_id=? OR w.visibility IN ('public','sale'))
    ))`).get(id,owner,owner);
    if (!row) throw new IntakeError(404,'Photo unavailable.');
    const bytes = media ? await media.get(id,'preview.jpg') : await readFile(mediaPath(config.dataDir,id));
    res.type('jpeg').send(bytes);
  });

  router.get('/works',member, async (_req,res) => {
    const owner = res.locals.visitor.id;
    const mine = await db.prepare('SELECT id,owner_id,body,visibility FROM visit_works WHERE owner_id=? ORDER BY updated_at DESC LIMIT 120').all(owner);
    const others = await db.prepare(`SELECT id,owner_id,body,visibility FROM visit_works
      WHERE owner_id<>? AND visibility IN ('public','sale') ORDER BY updated_at DESC LIMIT 100`).all(owner);
    // A public collection gets a stable pseudonym. Never expose an auth ID, email or private profile.
    const shared=others.map(row=>({
      ...projectWork(row,owner),
      collector:createHmac('sha256',config.mailKey).update('collector:'+row.owner_id).digest('hex').slice(0,24),
    }));
    res.json({ mine:mine.map(row=>projectWork(row,owner)),others:shared });
  });
  router.put('/works/:id', member, async (req,res) => {
    const id = uuid.parse(req.params.id);
    const owner = res.locals.visitor.id;
    const item = work.parse(req.body);
    await db.transaction(async () => {
      const previous = await db.prepare('SELECT owner_id,body FROM visit_works WHERE id=?').get(id);
      if (previous && previous.owner_id !== owner) throw new IntakeError(404,'Artwork unavailable.');
      const active = await db.prepare("SELECT id FROM visit_offers WHERE work_id=? AND state IN ('agreed','paid')").get(id);
      if (active) throw new IntakeError(409,'Finish or withdraw the active offer before editing this work.');
      if (!previous) {
        const count = await db.prepare('SELECT COUNT(*) AS count FROM visit_works WHERE owner_id=?').get(owner);
        if (Number(count.count) >= 120) throw new IntakeError(422,'This collection has reached its artwork limit.');
      }
      const carried = new Set(previous ? JSON.parse(previous.body).photoIds : []);
      await ownsMedia(owner,item.photoIds.filter(photo=>!carried.has(photo)));
      const now = Date.now();
      await db.prepare(`INSERT INTO visit_works (id,owner_id,body,visibility,created_at,updated_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET body=excluded.body,visibility=excluded.visibility,updated_at=excluded.updated_at`)
        .run(id,owner,JSON.stringify(item),item.visibility,now,now);
      await db.prepare('DELETE FROM visit_work_media WHERE work_id=?').run(id);
      for (const photo of new Set(item.photoIds)) await db.prepare('INSERT INTO visit_work_media(work_id,media_id) VALUES(?,?)').run(id,photo);
      if (item.visibility !== 'sale') await db.prepare(
        "UPDATE visit_offers SET state='declined',updated_at=? WHERE work_id=? AND state IN ('open','countered')").run(now,id);
    });
    res.json({ id });
  });

  router.get('/studio',member,async (_req,res) => {
    const row = await db.prepare('SELECT body FROM visit_studios WHERE owner_id=?').get(res.locals.visitor.id);
    res.json(row ? JSON.parse(row.body) : null);
  });
  router.put('/studio',member,async (req,res) => {
    const owner = res.locals.visitor.id;
    const draft = studio.parse(req.body);
    await db.transaction(async () => {
      if (draft.portrait) await ownsMedia(owner,[draft.portrait]);
      for (const id of new Set(draft.workIds)) {
        if (!await db.prepare('SELECT id FROM visit_works WHERE id=? AND owner_id=?').get(id,owner)) {
          throw new IntakeError(422,'Attach artwork from your own collection.');
        }
      }
      await db.prepare(`INSERT INTO visit_studios(owner_id,body,updated_at) VALUES(?,?,?)
        ON CONFLICT(owner_id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at`)
        .run(owner,JSON.stringify(draft),Date.now());
    });
    res.sendStatus(204);
  });

  router.get('/offers',member,async (_req,res) => {
    const owner = res.locals.visitor.id;
    const rows = await db.prepare(`SELECT o.id,o.work_id,o.state,o.amount,o.payment_url,o.turn_id,
      o.buyer_id,o.seller_id,o.updated_at,w.body FROM visit_offers o
      JOIN visit_works w ON w.id=o.work_id WHERE o.buyer_id=? OR o.seller_id=? ORDER BY o.updated_at DESC LIMIT 60`).all(owner,owner);
    res.json(rows.map(row=>({
      id:row.id,workId:row.work_id,title:JSON.parse(row.body).title,state:row.state,amount:row.amount,
      paymentUrl:row.payment_url, role:row.buyer_id===owner?'buyer':'seller',turn:row.turn_id===owner, updated:row.updated_at,
    })));
  });
  router.get('/offers/:id/messages',member,async (req,res) => {
    const owner = res.locals.visitor.id;
    const id = uuid.parse(req.params.id);
    const offer = await db.prepare('SELECT buyer_id,seller_id FROM visit_offers WHERE id=? AND (buyer_id=? OR seller_id=?)').get(id,owner,owner);
    if (!offer) throw new IntakeError(404,'Conversation unavailable.');
    const rows = await db.prepare('SELECT author_id,body,created_at FROM visit_offer_messages WHERE offer_id=? ORDER BY created_at DESC LIMIT 140').all(id);
    res.json(rows.reverse().map(row=>({ mine:row.author_id===owner, message:row.body, time:row.created_at })));
  });
  router.post('/offers',member,async (req,res) => {
    await requireRate(req,'visit-offer',12);
    const buyer = res.locals.visitor.id;
    const body = offerStart.parse(req.body);
    const id = await db.transaction(async () => {
      const retry = await db.prepare('SELECT id,buyer_id,work_id FROM visit_offers WHERE id=?').get(body.id);
      if (retry && retry.buyer_id===buyer && retry.work_id===body.workId) return retry.id;
      const item = await db.prepare("SELECT owner_id FROM visit_works WHERE id=? AND visibility='sale'").get(body.workId);
      if (!item || item.owner_id===buyer) throw new IntakeError(404,'This work is unavailable for offers.');
      const existing = await db.prepare(`SELECT id FROM visit_offers WHERE buyer_id=? AND work_id=?
        AND state IN ('open','countered','agreed','paid')`).get(buyer,body.workId);
      if (existing) return existing.id;
      const now = Date.now();
      await db.prepare(`INSERT INTO visit_offers(id,work_id,buyer_id,seller_id,state,turn_id,amount,started_at,updated_at)
        VALUES(?,?,?,?,'open',?,?,?,?)`).run(body.id,body.workId,buyer,item.owner_id,item.owner_id,body.amount ?? 0,now,now);
      await db.prepare('INSERT INTO visit_offer_messages(id,offer_id,author_id,body,created_at) VALUES(?,?,?,?,?)')
        .run(randomUUID(),body.id,buyer,body.message,now);
      return body.id;
    });
    res.status(201).json({ id });
  });
  router.post('/offers/:id/actions',member,async (req,res) => {
    await requireRate(req,'visit-offer-action',40);
    const owner = res.locals.visitor.id;
    const id = uuid.parse(req.params.id);
    const input = offerAction.parse(req.body);
    await db.transaction(async () => {
      const row = await db.prepare(`SELECT id,work_id,buyer_id,seller_id,state,turn_id,amount,payment_url
        FROM visit_offers WHERE id=? AND (buyer_id=? OR seller_id=?)`).get(id,owner,owner);
      if (!row) throw new IntakeError(404,'Conversation unavailable.');
      const duplicate = await db.prepare('SELECT id FROM visit_offer_messages WHERE id=? AND offer_id=? AND author_id=?').get(input.id,id,owner);
      if (duplicate) return;
      const now = Date.now();
      const buyer = owner===row.buyer_id;
      const peer = buyer ? row.seller_id : row.buyer_id;
      const negotiable = ['open','countered'].includes(row.state);
      const conflict = () => { throw new IntakeError(409,'This action is no longer available. Refresh the offer.'); };
      let state = row.state, turn = row.turn_id, price = row.amount, checkout = row.payment_url;
      let message = input.message;
      if (input.action==='counter' && negotiable && turn===owner && input.amount) {
        state='countered'; turn=peer; price=input.amount; message ||= 'Countered the offer.';
      } else if (input.action==='accept' && negotiable && turn===owner && price) {
        const item = await db.prepare("SELECT id FROM visit_works WHERE id=? AND owner_id=? AND visibility='sale'").get(row.work_id,row.seller_id);
        const hold = await db.prepare("SELECT id FROM visit_offers WHERE work_id=? AND state IN ('agreed','paid')").get(row.work_id);
        if (!item || hold) conflict();
        state='agreed'; turn=row.seller_id; message ||= 'Accepted the test offer.';
      } else if (input.action==='decline' && negotiable && !buyer) {
        state='declined'; turn=peer; message ||= 'Declined the offer.';
      } else if (input.action==='withdraw' && (negotiable && buyer || row.state==='agreed')) {
        state='withdrawn'; turn=peer; checkout=null; message ||= 'Withdrew the offer.';
      } else if (input.action==='link' && row.state==='agreed' && !buyer) {
        checkout=sandboxPayment(input.url);
        if (!checkout) throw new IntakeError(422,'Use a Stripe, Square or PayPal sandbox checkout link.');
        turn=row.buyer_id; message ||= 'Added a test payment link.';
      } else if (input.action==='paid' && row.state==='agreed' && buyer && checkout) {
        state='paid'; turn=row.seller_id; message ||= 'Marked the test payment sent.';
      } else if (input.action==='received' && row.state==='paid' && !buyer) {
        const item = await db.prepare('SELECT body FROM visit_works WHERE id=? AND owner_id=?').get(row.work_id,row.seller_id);
        if (!item) conflict();
        const body = { ...JSON.parse(item.body), visibility:'private', price:null, notes:'', clearance:false,
          acquired:new Date(now).toISOString().slice(0,10), provenance:'ArtSouthwest test marketplace', cost:price };
        await db.prepare("UPDATE visit_works SET owner_id=?, visibility='private', body=?, updated_at=? WHERE id=?")
          .run(row.buyer_id,JSON.stringify(body),now,row.work_id);
        await db.prepare("UPDATE visit_offers SET state='declined',updated_at=? WHERE work_id=? AND id<>? AND state IN ('open','countered')")
          .run(now,row.work_id,id);
        state='complete'; turn=row.buyer_id; message ||= 'Confirmed the test payment. The work moved to the buyer’s collection.';
      } else if (input.action==='message' && message) {
        if (negotiable || row.state==='agreed') turn=peer;
      } else conflict();
      const count = await db.prepare('SELECT COUNT(*) AS count FROM visit_offer_messages WHERE offer_id=?').get(id);
      if (Number(count.count) >= 500) throw new IntakeError(422,'This conversation has reached its message limit.');
      await db.prepare('UPDATE visit_offers SET state=?,turn_id=?,amount=?,payment_url=?,updated_at=? WHERE id=?')
        .run(state,turn,price,checkout,now,id);
      await db.prepare('INSERT INTO visit_offer_messages(id,offer_id,author_id,body,created_at) VALUES(?,?,?,?,?)')
        .run(input.id,id,owner,message,now);
    });
    res.sendStatus(204);
  });
}
