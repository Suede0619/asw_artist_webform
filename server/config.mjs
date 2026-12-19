import { z } from 'zod';
import { httpsUrl } from '../shared/editorial.mjs';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanEmail } from '../shared/intake.mjs';

function localKey(directory) {
  const path = join(directory, 'mail-queue.key');
  try {
    writeFileSync(path, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return readFileSync(path, 'utf8').trim();
}

function editorialSettings(env) {
  if (env.EDITORIAL_ENABLED !== '1') return null;
  const sources = z.array(z.object({
    url:z.string().refine(httpsUrl), city:z.enum(['taos','santa-fe']), venue:z.string().max(140).optional(),
    kind:z.enum(['event','exhibition']).optional(), timeZone:z.literal('America/Denver').optional(),
    adapter:z.enum(['harwood-exhibitions','site-santa-fe','taos-center','okeeffe-events']).optional(),
    imageHosts:z.array(z.string().regex(/^[A-Za-z0-9.-]+$/)).max(8).optional(),
    detailPath:z.string().regex(/^\/[A-Za-z0-9/_-]+\/$/).optional(),
  })).max(15).parse(JSON.parse(env.EDITORIAL_SOURCES || readFileSync(new URL('./editorial/sources.json',import.meta.url),'utf8')));
  const origin=env.CATALOG_ORIGIN || (env.NODE_ENV==='production' ? 'https://artsouthwest.com' : env.PUBLIC_URL || 'http://127.0.0.1:'+(env.PORT||4080));
  const local=env.NODE_ENV!=='production' && /^http:\/\/(?:localhost|127\.0\.0\.1)(?::[0-9]+)?$/.test(origin);
  if ((!local && !httpsUrl(origin)) || new URL(origin).origin!==origin) throw new Error('Configure the HTTPS editorial catalog origin.');
  const signup=env.MAILCHIMP_SIGNUP_URL || '';
  if (signup && !httpsUrl(signup)) throw new Error('Use an HTTPS Mailchimp signup link.');
  const mailchimp={ key:env.MAILCHIMP_API_KEY || '', audience:env.MAILCHIMP_AUDIENCE_ID || '',
    replyTo:env.MAILCHIMP_SENDER_EMAIL || '', send:env.EDITORIAL_MAIL_SEND==='1' };
  if (mailchimp.send && (local || !mailchimp.key || !mailchimp.audience || !mailchimp.replyTo || !env.EDITORIAL_POSTAL_ADDRESS)) {
    throw new Error('Connect the Mailchimp audience, sender and postal address before enabling newsletter sends.');
  }
  const sponsorPrice=Number(env.EDITORIAL_SPONSOR_PRICE_CENTS || 0);
  if (!Number.isSafeInteger(sponsorPrice) || sponsorPrice<0 || sponsorPrice>10_000_00) throw new Error('Invalid USD sponsorship price.');
  const stripe={ key:env.EDITORIAL_STRIPE_SECRET_KEY || '', webhook:env.EDITORIAL_STRIPE_WEBHOOK_SECRET || '' };
  return { origin,sources,signup,mailchimp,stripe,sponsorPrice,logo:env.EDITORIAL_LOGO_URL || origin+'/ArtSouthwest-wordmark.png',
    address:env.EDITORIAL_POSTAL_ADDRESS || '', modelKey:env.EDITORIAL_OPENAI_API_KEY || '',
    model:env.EDITORIAL_OPENAI_MODEL || 'gpt-4o-mini', jobs:env.EDITORIAL_JOBS==='1',
    calendarJobs:env.EDITORIAL_CALENDAR_JOBS===undefined ? env.NODE_ENV==='production' : env.EDITORIAL_CALENDAR_JOBS==='1' };
}

// A partial gateway setup must never send a Neon token or a visitor's request
// to another provider. Keep the catalog planner available during key rotation.
function sparkSettings(env) {
  const base = env.NEON_AI_GATEWAY_BASE_URL?.trim().replace(/\/$/, '');
  const token = env.NEON_AI_GATEWAY_TOKEN?.trim();
  if (base || token) {
    if (!/^https:\/\/br-[a-z0-9-]+\.ai\.c-\d+\.[a-z0-9-]+\.aws\.neon\.tech$/.test(base) ||
        !token?.startsWith('nt_')) return { itineraryKey: '' };
    return { itineraryKey: token, itineraryGateway: base, itineraryModel: 'gpt-6-luna' };
  }
  const key = env.ITINERARY_OPENAI_API_KEY?.trim() || '';
  return {
    itineraryKey: key.startsWith('nt_') ? '' : key,
    itineraryModel: env.ITINERARY_OPENAI_MODEL || 'gpt-4o-mini',
  };
}

export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const mailDisabled = env.MAIL_DISABLED === '1';
  const port = Number(env.PORT || 4080);
  const host = env.HOST || '127.0.0.1';
  let publicUrl;
  try {
    publicUrl = new URL(env.PUBLIC_URL || ('http://127.0.0.1:' + port));
  } catch {
    throw new Error('PUBLIC_URL must be a valid app origin.');
  }
  if (!['http:', 'https:'].includes(publicUrl.protocol) || publicUrl.pathname !== '/' ||
      publicUrl.search || publicUrl.hash || publicUrl.username || publicUrl.password) {
    throw new Error('PUBLIC_URL must be the app origin, with no path, query, hash, or credentials.');
  }
  const dataDir = resolve(env.DATA_DIR || 'data');
  const trustProxy = Number(env.TRUST_PROXY_HOPS || 0);
  const reviewerPassword = env.REVIEWER_PASSWORD || '';
  const reviewerTeamAccess = env.REVIEWER_TEAM_ACCESS || '';
  const reviewRecipient = env.REVIEW_NOTIFICATION_EMAIL
    ? cleanEmail.parse(env.REVIEW_NOTIFICATION_EMAIL)
    : production ? 'artsouthwest1@gmail.com' : '';
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      !Number.isInteger(trustProxy) || trustProxy < 0 || trustProxy > 3) {
    throw new Error('Configure a valid PORT and TRUST_PROXY_HOPS (0–3).');
  }
  if (production && (publicUrl.protocol !== 'https:' || reviewerPassword.length < 24 || !env.MAIL_QUEUE_KEY || !env.CALLBACK_OWNER)) {
    throw new Error('Production requires HTTPS PUBLIC_URL, REVIEWER_PASSWORD (24+ characters), MAIL_QUEUE_KEY and CALLBACK_OWNER.');
  }
  if (reviewerTeamAccess && !/^[\w-]{43}:[^\r\n]{1,400}$/.test(reviewerTeamAccess)) {
    throw new Error('REVIEWER_TEAM_ACCESS must contain a 32-byte base64url token, a colon and a password.');
  }
  if (production && !mailDisabled && (!env.SMTP_URL || !env.MAIL_FROM || !env.REPLY_TO)) {
    throw new Error('Production email requires SMTP_URL, MAIL_FROM and REPLY_TO. Set MAIL_DISABLED=1 for intake with private recovery links.');
  }
  if (env.SMTP_URL) {
    try {
      const smtp = new URL(env.SMTP_URL);
      if (!['smtp:', 'smtps:'].includes(smtp.protocol) || !smtp.hostname || smtp.port === '0') {
        throw new Error('Invalid SMTP settings.');
      }
      decodeURIComponent(smtp.username);
      decodeURIComponent(smtp.password);
    } catch {
      throw new Error('SMTP_URL must be a valid smtp:// or smtps:// server URL.');
    }
  }
  // The pilot is an isolated, invitation-only deployment. It never turns on the full email queue.
  const pilotEmails = [...new Set((env.ARTIST_PILOT_EMAILS || '').split(',').map(s=>s.trim()).filter(Boolean)
    .map(email=>cleanEmail.parse(email)))];
  const artistPilot = pilotEmails.length > 0;
  if (artistPilot && production && (publicUrl.origin !== 'https://mvp1-artist.artsouthwest.com' ||
      env.CATALOG_ORIGIN !== 'https://artsouthwest-mvp1-rehearsal.onrender.com' ||
      !mailDisabled || env.SMTP_URL || env.EDITORIAL_MAIL_SEND === '1' || env.ART_STRIPE_SANDBOX !== '1' ||
      !env.ART_STRIPE_TEST_KEY?.startsWith('sk_test_') || !env.ART_STRIPE_TEST_WEBHOOK?.startsWith('whsec_'))) {
    throw new Error('The artist pilot requires the isolated rehearsal hosts, test payments and a separate email worker.');
  }
  const databaseUrl = env.DATABASE_URL;
  const storage = {
    bucket: env.NEON_MEDIA_BUCKET || 'uploads',
    endpoint: env.AWS_ENDPOINT_URL_S3,
    region: env.AWS_REGION,
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
  };
  if (databaseUrl && !Object.values(storage).every(Boolean)) {
    throw new Error('Neon requires the object storage endpoint, region, and access credentials.');
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const hexKey = env.MAIL_QUEUE_KEY || localKey(dataDir);
  if (!/^[a-f0-9]{64}$/i.test(hexKey)) throw new Error('MAIL_QUEUE_KEY must be 64 hexadecimal characters.');
  return {
    editorial: editorialSettings(env),
    mobileVisit: env.MOBILE_VISIT_ENABLED === '1',
    mobileAuth: env.MOBILE_AUTH_URL ? { baseUrl: env.MOBILE_AUTH_URL, secret: env.MOBILE_AUTH_COOKIE_SECRET || '' } : null,
    mobileDemo: env.MOBILE_VISIT_DEMOS === '1',
    artStripe: env.MOBILE_VISIT_ENABLED==='1' && env.ART_STRIPE_SANDBOX==='1' &&
      /^sk_test_/.test(env.ART_STRIPE_TEST_KEY||'') && /^whsec_/.test(env.ART_STRIPE_TEST_WEBHOOK||'') &&
      (env.CATALOG_ORIGIN || publicUrl.origin)!=='https://artsouthwest.com' ?
      {key:env.ART_STRIPE_TEST_KEY,webhook:env.ART_STRIPE_TEST_WEBHOOK} : null,
    databaseUrl, objectStorage: databaseUrl ? storage : null,
    catalogOrigin: env.CATALOG_ORIGIN || (production ? 'https://artsouthwest.com' : publicUrl.origin),
    catalogDir: env.CATALOG_DIR ? resolve(env.CATALOG_DIR) : null,
    mapsEmbedKey: env.GOOGLE_MAPS_EMBED_KEY || '', // Public browser key restricted to Maps Embed and this catalog origin.
    ...sparkSettings(env),
    production, port, host, publicUrl: publicUrl.origin, secureCookie: publicUrl.protocol === 'https:',
    mailEnabled: !mailDisabled,
    trustProxy, dataDir, smtpUrl: env.SMTP_URL || '', mailFrom: env.MAIL_FROM || 'ArtSouthwest <preview@example.test>',
    replyTo: env.REPLY_TO || '', mailKey: Buffer.from(hexKey, 'hex'), reviewerPassword, reviewerTeamAccess,
    reviewerId: env.REVIEWER_ID || 'editor', callbackOwner: env.CALLBACK_OWNER || 'taos-city-lead',
    artistPilot, pilotEmails, reviewRecipient: artistPilot ? pilotEmails[0] : reviewRecipient,
  };
}
