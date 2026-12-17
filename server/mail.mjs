import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import nodemailer from 'nodemailer';
import { artistCatalogUrl, cleanEmail, SUBMISSION_RECEIPT } from '../shared/intake.mjs';
import { DAY, digest, secret } from './security.mjs';

const MAX_ATTEMPTS = 5;
const LEASE_MS = 5 * 60_000;

function seal(key, message) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(JSON.stringify(message), 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64');
}

function unseal(key, payload) {
  const bytes = Buffer.from(payload, 'base64');
  const decoder = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decoder.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decoder.update(bytes.subarray(28)), decoder.final()]).toString('utf8'));
}

async function newLink(db, config, appId, now, recipient) {
  const token = secret();
  await db.prepare('INSERT INTO resume_links(hash,app_id,expires_at,recipient) VALUES(?,?,?,?)')
    .run(digest(token), appId, now + DAY, recipient);
  return (config.artistPublicUrl || config.publicUrl) + '/resume#' + token;
}

export function draftLinkRecipient({ email, draft }) {
  return email || cleanEmail.safeParse(JSON.parse(draft).profile.email).data;
}

async function draftMessage(db, config, application, now, note) {
  const recipient = draftLinkRecipient(application);
  const link = await newLink(db, config, application.id, now, !config.artistPilot && application.email ? null : recipient);
  if (config.artistPilot) {
    const first = !note && !(await db.prepare('SELECT verified_at FROM artist_accounts WHERE app_id=?').get(application.id))?.verified_at;
    const subject = note ? 'A note about your artwork' : first ? 'Verify your email to start your artist profile' : 'Your artist sign-in link';
    const body = note ? 'Our editors have requested an update.\n\n'+note :
      first ? 'Welcome to ArtSouthwest. Confirm this email to create your passwordless artist account. Then add your portrait, tell us about your practice and share three to five works.' :
        'Use this link to return to your artist dashboard, manage your work and check your submission.';
    return { to:recipient,subject,text:body+'\n\n'+link+'\n\nThis private link works once and expires in 24 hours. If you did not request it, you can ignore this email.\n\nArtSouthwest' };
  }
  const opening = note ? 'Our editorial team has requested an update to your submission.\n\n' + note :
    'Use the private link below to start or resume your ArtSouthwest artist submission.';
  return {
    to: recipient,
    subject: note ? 'A note on your ArtSouthwest submission' : 'Your ArtSouthwest submission link',
    text: opening + '\n\n' + link + '\n\nThis link expires in 24 hours and works once. Request a new link from your submission if needed.\n\nArtSouthwest',
  };
}

// Call queue functions within the transaction that records the associated state change.
export async function queueDraftLink(db, config, application, now, note = '') {
  const id = randomUUID();
  const message = await draftMessage(db, config, application, now, note);
  await db.prepare(`INSERT INTO outbox(id,event_key,app_id,kind,payload,state,next_at,created_at)
    VALUES(?,?,?,?,?,'pending',?,?)`).run(id, id, application.id, note ? 'changes' : 'resume',
    seal(config.mailKey, message), now, now);
}

export async function queueReceipt(db, config, { id, email, draft, revision }, now) {
  const contact = cleanEmail.parse(JSON.parse(draft).profile.email);
  if (config.artistPilot) {
    const reference = id.slice(0,8).toUpperCase();
    const {profile,works} = JSON.parse(draft);
    return queuePilotMessage(db,config,id,'receipt',revision,contact,
      'We received your work · '+reference,
      'Thank you, '+profile.name+'. We received '+works.length+' works from your studio in '+profile.city+
      '. Our editors will review your submission. We’ll email you if we have a question or select your work.\n\nSubmission '+reference+
      '\n\nSign in to manage your work\n'+artistHome(config),now);
  }
  const access = contact === email
    ? 'request a private link at ' + (config.artistPublicUrl || config.publicUrl) + '/resume.'
    : 'open your submission again in the browser you used to submit.';
  const text = SUBMISSION_RECEIPT + '\n\n' +
    'Your reference is ' + id.slice(0, 8).toUpperCase() +
    '. If a work sells or you need to make a correction, ' + access + '\n\nArtSouthwest';
  const payload = seal(config.mailKey, { to: contact, subject: 'We received your ArtSouthwest submission', text });
  await db.prepare(`INSERT INTO outbox(id,event_key,app_id,kind,payload,state,next_at,created_at)
    VALUES(?,?,?,'receipt',?,'pending',?,?) ON CONFLICT(event_key) DO NOTHING`).run(randomUUID(), 'receipt:' + id + ':' + revision, id, payload, now, now);
}

export async function queueReviewNotification(db, config, { id, revision }, now) {
  if (!config.reviewRecipient) return;
  if (config.artistPilot && !(await db.prepare("SELECT 1 FROM applications WHERE id=? AND campaign='artist-pilot'").get(id))) return;
  const link = new URL('/review', config.curatorPublicUrl || config.publicUrl);
  link.searchParams.set('application', id);
  const message = {
    to: config.reviewRecipient,
    subject: 'ArtSouthwest artist submission ready for review'+(config.artistPilot ? ' · '+id.slice(0,8).toUpperCase() : ''),
    text: 'An artist submitted content for review. Open the private curator desk to approve it for publication or return it with a note.\n\n' +
      link.href + '\n\nSign in with your curator credentials.\n\nArtSouthwest',
  };
  await db.prepare(`INSERT INTO outbox(id,event_key,app_id,kind,payload,state,next_at,created_at)
    VALUES(?,?,?,'curator_review',?,'pending',?,?) ON CONFLICT(event_key) DO NOTHING`)
    .run(randomUUID(), 'curator-review:' + id + ':' + revision, id, seal(config.mailKey, message), now, now);
}

export async function queuePublicationNotice(db,config,application,profile,now) {
  const {id,revision}=application;
  const email=draftLinkRecipient(application);
  if (!email) return;
  const location=artistCatalogUrl(config.catalogOrigin,profile);
  const message={
    to:email,subject:'Your ArtSouthwest artist profile is live',
    text:'Your approved profile and artwork are now available on ArtSouthwest. Open your page to see the work and share its link.\n\n'+location+'\n\nArtSouthwest',
  };
  await db.prepare(`INSERT INTO outbox(id,event_key,app_id,kind,payload,state,next_at,created_at)
    VALUES(?,?,?,'publication',?,'pending',?,?) ON CONFLICT(event_key) DO NOTHING`)
    .run(randomUUID(),'publication:'+id+':'+revision,id,seal(config.mailKey,message),now,now);
}

async function currentPublicationNotice(db,config,row,message) {
  const record=await db.prepare('SELECT data FROM publications WHERE app_id=?').get(row.app_id);
  if (!record) return false;
  const location=artistCatalogUrl(config.catalogOrigin,JSON.parse(record.data));
  return message.text.split('\n').includes(location);
}

export function retryMail(db, config, id) {
  return db.transaction(async () => {
    const row = await db.prepare(`SELECT * FROM outbox WHERE id=? AND state='failed'`).get(id);
    if (!row) return false;
    const scoped = await db.prepare("SELECT 1 FROM applications WHERE id=? AND campaign='artist-pilot'").get(row.app_id);
    if (Boolean(scoped) !== Boolean(config.artistPilot)) return false;
    const now = Date.now();
    let payload = row.payload;
    if (row.kind==='publication') {
      if (!payload || !await currentPublicationNotice(db,config,row,unseal(config.mailKey,payload))) return false;
    } else if (['resume','changes'].includes(row.kind)) {
      const application = await db.prepare('SELECT id,email,draft,review_note FROM applications WHERE id=?').get(row.app_id);
      if (!application || draftLinkRecipient(application) !== unseal(config.mailKey, row.payload).to) return false;
      payload = seal(config.mailKey, await draftMessage(db, config, application, now, row.kind === 'changes' ? application.review_note : ''));
    }
    return (await db.prepare(`UPDATE outbox SET state='pending',payload=?,attempts=0,next_at=?,last_error=NULL
      WHERE id=? AND state='failed'`).run(payload, now, id)).changes === 1;
  });
}

export function delivery(config) {
  if (!config.smtpUrl) {
    return async (message, id) => {
      const directory = join(config.dataDir, 'dev-mail');
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const target = join(directory, id + '.json');
      await writeFile(target + '.tmp', JSON.stringify(message, null, 2) + '\n', { mode: 0o600 });
      await rename(target + '.tmp', target);
    };
  }
  const parsed = new URL(config.smtpUrl);
  const transport = nodemailer.createTransport({
    host: parsed.hostname, port: Number(parsed.port || (parsed.protocol === 'smtps:' ? 465 : 587)),
    secure: parsed.protocol === 'smtps:', requireTLS: parsed.protocol !== 'smtps:',
    auth: parsed.username ? { user: decodeURIComponent(parsed.username), pass: decodeURIComponent(parsed.password) } : undefined,
    connectionTimeout: 15000, greetingTimeout: 12000, socketTimeout: 30000,
  });
  return async (message) => {
    const info = await transport.sendMail(message);
    if (!info.accepted?.length) throw new Error('SMTP did not accept a recipient.');
  };
}

export function createOutbox(db, config, send = delivery(config)) {
  let active = null;
  // A separate worker processes only this cohort. Never release old rehearsal messages.
  const scope = config.artistPilot
    ? " AND app_id IN (SELECT id FROM applications WHERE campaign='artist-pilot')"
    : " AND (app_id IS NULL OR app_id NOT IN (SELECT id FROM applications WHERE campaign='artist-pilot'))";

  async function deliverOne() {
    const now = Date.now();
    const row = await db.transaction(async () => {
      await db.prepare(`UPDATE outbox SET state='failed',last_error='Delivery interrupted'
        WHERE state='sending' AND next_at<=? AND attempts>=?${scope}`).run(now, MAX_ATTEMPTS);
      const item = await db.prepare(`SELECT * FROM outbox WHERE state IN ('pending','sending')
        AND next_at<=? AND attempts<?${scope} ORDER BY created_at,id LIMIT 1`).get(now, MAX_ATTEMPTS);
      if (!item) return null;
      await db.prepare(`UPDATE outbox SET state='sending',attempts=attempts+1,next_at=? WHERE id=?`)
        .run(now + LEASE_MS, item.id);
      return item;
    });
    if (!row) return false;
    try {
      const message = unseal(config.mailKey, row.payload);
      if (row.kind==='publication' && !await currentPublicationNotice(db,config,row,message)) {
        await db.prepare("UPDATE outbox SET state='failed',payload=NULL,last_error='Publication changed before delivery' WHERE id=?").run(row.id);
        return true;
      }
      if (config.artistPilot) {
        if (!config.pilotEmails.includes(message.to)) {
          await db.prepare("UPDATE outbox SET state='failed',payload=NULL,last_error='Recipient outside rehearsal' WHERE id=?").run(row.id);
          return true;
        }
        message.subject = '[ArtSouthwest test] '+message.subject;
        message.text = 'ArtSouthwest · Private rehearsal\nTest artwork and payments only. No real money moves.\n\n'+message.text;
      }
      const host = new URL(config.publicUrl).hostname;
      await send({
        ...message, from: config.mailFrom, replyTo: config.replyTo || undefined,
        messageId: '<' + row.id + '@' + host + '>',
        disableFileAccess: true, disableUrlAccess: true,
      }, row.id);
      await db.prepare(`UPDATE outbox SET state='sent',payload=NULL,sent_at=?,last_error=NULL WHERE id=?`)
        .run(Date.now(), row.id);
    } catch {
      const attempts = row.attempts + 1;
      const nextAt = Date.now() + 60_000 * (2 ** (attempts - 1));
      await db.prepare(`UPDATE outbox SET state=?,next_at=?,last_error='Check transactional email settings' WHERE id=?`)
        .run(attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', nextAt, row.id);
    }
    return true;
  }

  function pump() {
    if (!active) {
      active = (async () => {
        for (let i = 0; i < 5; i++) if (!await deliverOne()) break;
      })().finally(() => { active = null; });
    }
    return active;
  }
  return { pump, drain: () => active };
}

function artistHome(config) {
  return new URL('/apply?manage=1',config.artistPublicUrl || config.publicUrl).href;
}

async function queuePilotMessage(db,config,id,kind,key,to,subject,text,now) {
  if (!config.artistPilot || !config.pilotEmails.includes(to)) return;
  const payload=seal(config.mailKey,{to,subject,text:text+'\n\nArtSouthwest'});
  await db.prepare(`INSERT INTO outbox(id,event_key,app_id,kind,payload,state,next_at,created_at)
    VALUES(?,?,?,?,?,'pending',?,?) ON CONFLICT(event_key) DO NOTHING`)
    .run(randomUUID(),['pilot',kind,id,key].join(':'),id,kind,payload,now,now);
}

export async function queueSellerNotice(db,config,app,now,kind) {
  const copy = {
    accepted:['Your work was selected', 'Our editors have selected your work. Open your dashboard to review the seller agreement for each piece. Then set up your test payouts. Your work will appear in the catalog once setup is complete.'],
    agreement:['Your seller agreement is recorded','We saved the agreement for the works you selected. Complete your Stripe setup from your dashboard. Please use test information only.'],
    ready:['Your test payout account is ready','Stripe has confirmed that your test account can receive payments. You can check sales and payout status on your artist dashboard.'],
    delisting:['We received your delisting request','The 90-day waiting period started when we received your request. The 20% commission applies throughout. Your dashboard shows the removal date. If the piece sells, choose Delist / Sold to pay the commission.'],
    delisted:['Your listing has ended','The notice period is complete. We removed the work from the catalog.'],
    sale:['We recorded your sale','We removed the sold work from the catalog. Your dashboard shows the sale price, commission and payment status.'],
  }[kind];
  if (!copy) throw new Error('Unknown seller notification');
  const profile=JSON.parse(app.draft).profile;
  const link=kind==='accepted' ? await newLink(db,config,app.id,now,app.email) : artistHome(config);
  const text='Hello '+profile.name+',\n\n'+copy[1]+'\n\nOpen your artist dashboard\n'+link+
    (kind==='accepted' ? '\n\nThis private link works once for 24 hours. To request another one, sign in at '+artistHome(config) : '');
  return queuePilotMessage(db,config,app.id,kind,app.revision,draftLinkRecipient(app),copy[0],text,now);
}

export async function queueSaleNotice(db,config,{applicationId,orderId,title,amount,fee,tax=0,buyerEmail},now) {
  if (!config.artistPilot) return;
  const app=await db.prepare("SELECT id,email FROM applications WHERE id=? AND campaign='artist-pilot'").get(applicationId);
  if (!app) return;
  const price=n=>'$'+(n/100).toFixed(2);
  const reference=orderId.slice(0,8).toUpperCase();
  const heading='“'+title+'” · Order '+reference;
  await queuePilotMessage(db,config,app.id,'order_sale',orderId,app.email,'Your artwork sold · '+reference,
    heading+'\n\nArtwork price '+price(amount)+'\nArtSouthwest commission '+price(fee)+'\nArtist share before processing fees '+price(amount-fee)+'\nTax collected for you '+price(tax)+
    '\n\nStripe deducts processing fees from your share. You are responsible for remitting the tax. Check your dashboard for the exact transfer.\n'+artistHome(config),now);
  await queuePilotMessage(db,config,app.id,'order_receipt',orderId,cleanEmail.safeParse(buyerEmail).data,'Your order receipt · '+reference,
    heading+'\n\nThank you for trying ArtSouthwest. Stripe confirmed your test payment of '+price(amount+tax)+
    '.\nArtwork price '+price(amount)+'\nTax '+price(tax)+'\nNo shipping or physical delivery is included in this test.',now);
}
