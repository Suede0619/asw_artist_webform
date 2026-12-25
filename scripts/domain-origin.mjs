import { startExpiry } from '../server/analytics.mjs';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { retrySettlements } from '../server/art-settlements.mjs';
import { sandboxClient } from '../server/art-payouts.mjs';
import { createStore } from '../server/store.mjs';
import { createApp } from '../server/app.mjs';
import { loadConfig } from '../server/config.mjs';
import { cookie } from '../server/security.mjs';
import { createPublicationFeed } from '../server/publications.mjs';
import { reconcileDirectoryRosters } from '../server/directory-rosters.mjs';
import { syncCatalogCredits } from '../server/photo-credits.mjs';

process.umask(0o077);
const host = process.env.HOST || '127.0.0.1';
const dataDir = resolve(process.env.DATA_DIR || 'data/callback-intake');
const artistUrl = process.env.ARTIST_ORIGIN || 'https://artist.artsouthwest.com';
const curatorUrl = process.env.CURATOR_ORIGIN || 'https://curator.artsouthwest.com';
const catalogUrl = process.env.CATALOG_ORIGIN || 'https://artsouthwest.com';
const env = {
  ...process.env,
  HOST: host,
  CATALOG_ORIGIN: catalogUrl,
  PUBLIC_URL: artistUrl,
  TRUST_PROXY_HOPS: '1',
  PORT: process.env.PORT || '4280',
  DATA_DIR: dataDir,
  REVIEWER_PASSWORD: process.env.REVIEWER_PASSWORD || readFileSync(resolve(dataDir, 'reviewer-password'), 'utf8').trim(),
};
// Test addresses belong in the isolated rehearsal database, never in the catalog or the client.
if (artistUrl==='https://mvp1-artist.artsouthwest.com' && catalogUrl==='https://artsouthwest-mvp1-rehearsal.onrender.com' &&
    env.DATABASE_URL && env.MAIL_DISABLED==='1') {
  const pilotDb=createStore({databaseUrl:env.DATABASE_URL});
  try {
    if (await pilotDb.prepare('SELECT version FROM asw_schema_migrations WHERE version=8').get()) {
      const invitations=await pilotDb.prepare('SELECT email FROM artist_test_invites ORDER BY created_at,email').all();
      env.ARTIST_PILOT_EMAILS=invitations.map(row=>row.email).join(',');
    }
  } finally { await pilotDb.close(); }
}
const config = loadConfig(env);
if (!config.databaseUrl) throw new Error('The production origin requires Neon and Object Storage.');
if (!config.catalogDir) throw new Error('Build and configure CATALOG_DIR.');
const rendererPath = resolve(config.catalogDir, 'catalog-renderer.mjs');
const renderer = existsSync(rendererPath) ? (await import(pathToFileURL(rendererPath))).catalog : null;
const publicCatalogDir = renderer ? resolve(config.catalogDir, 'public') : config.catalogDir;
if (!existsSync(resolve(publicCatalogDir, 'index.html'))) throw new Error('Build the catalog before starting the app.');
if (config.reviewerPassword.length < 24) throw new Error('Configure the private reviewer password.');

function atOrigin(url, overrides = {}) {
  const origin = new URL(url);
  if (origin.origin !== url || !['http:', 'https:'].includes(origin.protocol)) throw new Error('Configure an exact origin.');
  return { ...config, publicUrl: origin.origin, artistPublicUrl: artistUrl, curatorPublicUrl: curatorUrl,
    analyticsVenues: renderer?.analyticsVenues ?? [],
    visitGalleries: renderer?.visitGalleries ?? [], secureCookie: origin.protocol === 'https:', ...overrides };
}

let publications;
const publicationCallbacks = { onPublicationChange: () => publications.invalidate() };
const mailEnabled = config.mailEnabled && Boolean(config.smtpUrl);
const artist = createApp(atOrigin(artistUrl, {
  catalogDir: null, mailEnabled, reviewerPassword: '', reviewerTeamAccess: '',
}), publicationCallbacks);
const curator = createApp(atOrigin(curatorUrl, { catalogDir: null, mailEnabled,
  previewCatalog: config.artistPilot ? {renderer,publicCatalogDir} : null }), {
  ...publicationCallbacks, onEditorialChange: () => catalog.editorial?.invalidateCalendar(),
});
const catalog = createApp(atOrigin(catalogUrl, { mailEnabled: false, reviewerPassword: '', reviewerTeamAccess: '' }), {
  ...publicationCallbacks, serveUi: false, getPublications: () => publications.read(), cacheCalendar: true,
});
publications = createPublicationFeed(catalog.db,{sandbox:Boolean(config.artStripe)});
const sites = new Map();
const artistAssets = /^\/(?:assets\/[^/]+|favicon\.(?:ico|svg)|adobe-door\.jpg|ArtSouthwest-wordmark\.png|ArtSouthwest\.svg|fonts\/[^/]+)$/;
const artistPages = new Set(['/', '/apply', '/start', '/resume', '/callback', '/privacy']);
const artistApi = /^\/api\/(?:health|visit|visit-galleries|start|callbacks|session\/(?:redeem|logout)|application(?:\/(?:analytics|submit|revise|tags|link|saved-link|seller|report|assets(?:\/[^/]+)?))?)\/?$/;
const catalogApi = /^\/api\/(?:health|analytics\/events|catalog(?:\/(?:media\/[^/]+|purchase-inquiry))?|routes|itinerary|visit-app(?:\/.*)?|editorial(?:\/.*)?)\/?$/;
const reviewApi = /^\/api\/(?:review(?:\/.*)?|visit-galleries\/?)$/;
const legacyArtistPages = new Set(['/apply', '/start', '/resume', '/callback', '/privacy']);
const hostOf = (url) => new URL(url).host;

function addSite(url, route) {
  const name = hostOf(url);
  if (sites.has(name)) throw new Error('Configure a different hostname for each site.');
  sites.set(name, route);
}
function noPage(res) {
  res.status(404).send('Page not found.');
}
function getPage(req) {
  return req.path.replace(/\/+$/, '') || '/';
}

const artistSite = express().disable('x-powered-by');
artistSite.use((req, res, next) => {
  if (artistPages.has(getPage(req)) || artistAssets.test(req.path) || artistApi.test(req.path)) return next();
  noPage(res);
});
artistSite.use(artist.app);
addSite(artistUrl, artistSite);

const curatorSite = express().disable('x-powered-by');
curatorSite.get('/', (_req, res) => res.redirect(302, '/review'));
curatorSite.use((req, res, next) => {
  if (getPage(req) === '/review' || artistAssets.test(req.path) || reviewApi.test(req.path)) return next();
  noPage(res);
});
curatorSite.use(curator.app);
addSite(curatorUrl, curatorSite);

const catalogSite = express().disable('x-powered-by');
const liveCatalog = ['https://artsouthwest.com','https://www.artsouthwest.com'].includes(catalogUrl);
const analyticsSources = liveCatalog ? ' https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com' : '';
const scripts = liveCatalog ? ' https://www.googletagmanager.com' : '';
catalogSite.use((req, res, next) => {
  res.set({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
    'Content-Security-Policy': `default-src 'self'; script-src 'self'${scripts}; connect-src 'self'${analyticsSources}; img-src 'self' blob: https://tile.openstreetmap.org${analyticsSources}; frame-src https://www.google.com; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'`,
  });
  if (catalogUrl.startsWith('https:')) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
});
catalogSite.use(async (req, res, next) => {
  if (!['GET','HEAD'].includes(req.method)) return next();
  const path = getPage(req);
  const query = new URL(req.originalUrl, catalogUrl).searchParams;
  if (path === '/plan') return res.redirect(302, '/routes' + new URL(req.originalUrl, catalogUrl).search);
  const oldCampaign = path === '/' && query.get('campaign') === 'taos-artists';
  if (path === '/discover' && (!renderer || !config.mobileVisit || query.has('classic'))) return res.redirect(302, '/');
  if (!oldCampaign && !legacyArtistPages.has(path)) return next();
  const oldCookie = cookie(req, 'asw_artist');
  if (req.method === 'GET' && oldCookie && ['/apply','/start'].includes(path)) {
    const transfer = !config.artistPilot && await catalog.intake.transferSession(oldCookie);
    if (transfer) return res.redirect(302, artistUrl + '/resume#' + transfer);
  }
  const target = new URL(path, artistUrl);
  if (query.get('campaign') === 'taos-artists') target.searchParams.set('campaign', 'taos-artists');
  if (path === '/apply' && query.get('manage') === '1') target.searchParams.set('manage', '1');
  res.redirect(302, target.href);
});
catalogSite.use((req, res, next) => {
  if (catalogApi.test(req.path)) return catalog.app(req, res);
  if (req.path.startsWith('/api/')) return noPage(res);
  next();
});
catalogSite.get(['/favicon.ico', '/favicon.svg'], (req, res) => {
  res.sendFile(resolve('dist', req.path === '/favicon.svg' ? 'favicon.svg' : 'favicon.ico'), { maxAge: '1h' });
});
if (renderer) {
  if (config.editorial) catalogSite.get('/ArtSouthwest-wordmark.png', (_req,res) => {
    res.sendFile(resolve('dist/ArtSouthwest-wordmark.png'),{ maxAge:'1h' });
  });
  catalogSite.use('/assets', express.static(resolve(publicCatalogDir, 'assets'), {
    dotfiles: 'deny', maxAge: '1d', setHeaders: (res, file) => {
      if (/catalog-[a-f0-9]+\.(css|mjs)$/.test(file)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
      if (/santa-fe-[a-z0-9-]+-[a-f0-9]{12}\.webp$/.test(file)) {
        res.set('Cache-Control', 'public, max-age=300, must-revalidate');
      }
    },
  }));
  catalogSite.get(/^(?!\/assets\/).*$/, async (req, res) => {
    const path = getPage(req);
    const query = new URL(req.originalUrl, catalogUrl).searchParams;
    let editorial = null;
    if (catalog.editorial) {
      const needsCalendar = ['/', '/discover', '/routes', '/plan', '/saved', '/photo-credits'].includes(path) ||
        /^\/(taos|santa-fe)(?:$|\/whats-on(?:\/|$))/.test(path);
      const date = /^\/weekly\/(\d{4}-\d{2}-\d{2})$/.exec(path)?.[1];
      const issueList = path === '/weekly' ? (await catalog.newsletter.list()).filter(issue=>issue.state==='sent') : [];
      const issue = date ? await catalog.newsletter.get(date).catch(error => {
        if (error.status !== 404) throw error;
        return null;
      }) : null;
      editorial = { ...(needsCalendar ? await catalog.editorial.calendar() : {}),
        signup:config.editorial.signup, newsletterSignup:Boolean(config.editorial.mailchimp.key && config.editorial.mailchimp.audience), issue:issue?.state==='sent' ? issue.contents : null, issueList,
        sponsorEnabled:config.editorial.sponsorPrice>0 && Boolean(config.editorial.stripe.key && config.editorial.stripe.webhook),
        sponsorPrice:config.editorial.sponsorPrice };
    }
    const page = renderer.render(path, renderer.usesPublications(path) ? publications.read() : [],
      { artistOrigin:artistUrl,editorial,mobileVisit:config.mobileVisit,mobileDemo:config.mobileDemo,
        artCheckout:Boolean(config.artStripe),query });
    res.status(page.status).type('html').send(page.html);
  });
} else catalogSite.use(express.static(publicCatalogDir, { dotfiles: 'deny', cacheControl: false }));
catalogSite.use((_req, res) => noPage(res));
catalogSite.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  console.error('Catalog request stopped:', error.code || error.name);
  res.status(500).send('ArtSouthwest is temporarily unavailable.');
});
addSite(catalogUrl, catalogSite);

const appInstances = [artist, curator, catalog];
try {
  const schema = await artist.db.prepare('SELECT version FROM asw_schema_migrations WHERE version IN (1, 11)').all();
  if (!schema.some(row => row.version === 1)) throw new Error('Run the Neon schema migration first.');
  if (renderer?.directoryRosters && !schema.some(row => row.version === 11)) {
    throw new Error('Run the directory roster migration before enabling venue rotation.');
  }
  if (!(await artist.db.prepare('SELECT version FROM asw_schema_migrations WHERE version=12').get())) {
    throw new Error('Run the artwork category and tag migration first.');
  }
  if (config.editorial && !(await artist.db.prepare('SELECT version FROM asw_schema_migrations WHERE version=3').get())) {
    throw new Error('Run the editorial migration before enabling MVP2.');
  }
  if (config.mobileVisit && !(await artist.db.prepare('SELECT version FROM asw_schema_migrations WHERE version=4').get())) {
    throw new Error('Run the mobile visit migration before enabling the preview.');
  }
  if (config.artStripe && !(await artist.db.prepare('SELECT version FROM asw_schema_migrations WHERE version=10').get())) {
    throw new Error('Run the artwork checkout migration before enabling Stripe sandbox.');
  }
  if (config.artistPilot) {
    if (!config.artStripe || !(await artist.db.prepare('SELECT version FROM asw_schema_migrations WHERE version=9').get())) {
      throw new Error('Complete the rehearsal migrations and configure Stripe test mode before enabling artist accounts.');
    }
    await artist.intake.expireDelistings();
  }
  if (!(await artist.db.prepare('SELECT version FROM asw_schema_migrations WHERE version=14').get())) {
    throw new Error('Run the analytics migration first.');
  }
  if (!(await artist.db.prepare('SELECT version FROM asw_schema_migrations WHERE version=13').get())) {
    throw new Error('Run the photo credit migration first.');
  }
  if (renderer) await syncCatalogCredits(catalog.db, config.catalogDir);
  await publications.refresh();
  await catalog.editorial?.calendar();
  if (renderer?.directoryRosters) {
    const history = await reconcileDirectoryRosters(catalog.db, renderer.directoryRosters);
    renderer.restoreDirectoryHistory(history);
  }
} catch (error) {
  await Promise.all(appInstances.map(instance => instance.db.close()));
  console.error('Neon startup check failed.', error.code || error.name);
  process.exit(1);
}

const server = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/healthz') {
    return res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('ok');
  }
  const route = sites.get(String(req.headers.host || '').toLowerCase());
  if (route) return route(req, res);
  res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Page not found.');
});
server.requestTimeout = 90_000;
server.headersTimeout = 20_000;
const expiryQueue = startExpiry(catalog.db);
server.listen(config.port, host, () => {
  console.log('ArtSouthwest catalog, artist submissions, and the curator desk are ready on private port ' + config.port + '.');
  console.log('Storage: Neon Postgres and private Object Storage.');
});
const delistingTimer = config.artistPilot ? setInterval(async () => {
  try { if (await artist.intake.expireDelistings()) await publications.invalidate(); }
  catch { console.error('Unable to process scheduled artwork removals.'); }
}, 30_000) : null;
delistingTimer?.unref();
if (config.artStripe) {
  const stripe = sandboxClient(config.artStripe);
  setInterval(() => retrySettlements(catalog.db, stripe)
    .catch(() => console.error('Unable to check pending test transfers.')), 60_000).unref();
}
const queue = mailEnabled ? setInterval(() => {
  artist.outbox.pump().catch(() => console.error('The transactional email queue needs attention.'));
}, 2000) : null;
queue?.unref();
// A calendar-only installation must never reconcile ads or send mail.
let calendarRun;
function refreshCalendar() {
  if (calendarRun) return;
  calendarRun=catalog.newsletter.calendarJobs()
    .catch(()=>console.error('Calendar refresh needs attention.'))
    .finally(()=>{calendarRun=null;});
}
const calendarQueue=config.editorial?.calendarJobs ? setInterval(refreshCalendar,300_000) : null;
if (calendarQueue) {
  calendarQueue.unref();
  refreshCalendar();
}
let editorialRun;
const editorialQueue = config.editorial?.jobs ? setInterval(() => {
  if (editorialRun) return;
  editorialRun = catalog.payments.reconcile().then(()=>catalog.newsletter.jobs())
    .catch(() => console.error('Editorial jobs need attention.'))
    .finally(() => { editorialRun = null; });
}, 60_000) : null;
editorialQueue?.unref();

function stop() {
  clearInterval(expiryQueue);
  if (delistingTimer) clearInterval(delistingTimer);
  if (queue) clearInterval(queue);
  if (calendarQueue) clearInterval(calendarQueue);
  if (editorialQueue) clearInterval(editorialQueue);
  server.close(async () => {
    await artist.outbox.drain()?.catch(() => null);
    await Promise.all([editorialRun,calendarRun]);
    await Promise.all(appInstances.map(instance => instance.db.close()));
  });
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
