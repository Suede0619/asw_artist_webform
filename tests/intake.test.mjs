import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { checkDraft, emptyDraft, emptyWork, POLICY_VERSION, publicVisit } from '../shared/intake.mjs';
import { categoryLabels, starterTags } from '../shared/artwork-taxonomy.mjs';
import { createApp } from '../server/app.mjs';
import { createPublicationFeed } from '../server/publications.mjs';
import { loadConfig } from '../server/config.mjs';
import { prepareImage } from '../server/media.mjs';
import { backupIntake } from '../scripts/backup.mjs';
import { retain } from '../scripts/retention.mjs';
import { DAY } from '../server/security.mjs';

test('production fails closed without its required deployment settings', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production', PUBLIC_URL: 'http://localhost:4080' }),
    /Production requires HTTPS/);
  assert.throws(() => loadConfig({ SMTP_URL: 'smtp://example.invalid:bad' }), /SMTP_URL must be a valid/);
});

const createJpeg = (width) => sharp({ create: {
  width, height: 720, channels: 3, background: '#a36a56',
} }).jpeg().toBuffer();

async function setup(t, customDelivery, env = {}) {
  const root = resolve('data/test');
  await mkdir(root, { recursive: true });
  const folder = await mkdtemp(join(root, 'api-'));
  const deliveries = [];
  const config = loadConfig({ DATA_DIR: folder, REVIEWER_PASSWORD: 'fictional-review-password-for-tests', ...env });
  const instance = createApp(config, { serveUi: false,
    sendMail: customDelivery || (async (message) => { deliveries.push(message); }) });
  const server = await new Promise((done, reject) =>
    instance.app.listen(0, '127.0.0.1', function () { done(this); }).once('error', reject));
  const url = 'http://127.0.0.1:' + server.address().port;

  t.after(async () => {
    await new Promise((done) => server.close(done));
    await instance.outbox.drain();
    instance.db.close();
    await rm(folder, { recursive: true, force: true });
  });
  function client() {
    let session = '';
    return async (path, method = 'GET', body, extra = {}) => {
      const binary = Buffer.isBuffer(body);
      const response = await fetch(url + '/api' + path, {
        method,
        headers: {
          'X-Intake-Request': '1',
          ...(session ? { Cookie: session } : {}),
          ...(body === undefined ? {} : { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' }),
          ...extra,
        },
        body: body === undefined || binary ? body : JSON.stringify(body),
      });
      const newCookie = response.headers.get('set-cookie')?.split(';')[0];
      if (newCookie) session = newCookie;
      const content = response.headers.get('content-type')?.includes('application/json') ? await response.json() :
        response.status === 204 ? null : Buffer.from(await response.arrayBuffer());
      return { status: response.status, content, headers: response.headers };
    };
  }

  const start = async (current, email, mode = 'start') => {
    assert.equal((await current('/start', 'POST', { email, mode, campaign: 'taos-artists' })).status, 202);
    await instance.outbox.pump();
    const message = deliveries.filter((mail) => mail.to === email).at(-1);
    assert.ok(message);
    return message.text.match(/\/resume#([\w-]+)/)[1];
  };
  return { ...instance, config, folder, deliveries, client, start };
}

function artistHeader(app) {
  return { 'X-Application-Id': app.id };
}

const legacyPolicy = '2026-11-23-v2';

function sampleWork(index, image) {
  return { ...emptyWork(randomUUID()), title: 'Test work ' + index, medium: 'Oil', story: 'A fictional test work.',
    height: '12', width: '17', units: 'in', price: '120.50', availability: 'available', rights: true, seller: 'artist',
    restrictions: 'Private test instructions.', images: [image] };
}

test('artwork categories and tags are validated, normalized and private until published', async t => {
  const app = await setup(t);
  const artist = app.client();
  const { id, draft, revision } = (await artist('/application', 'POST', {})).content;
  assert.deepEqual(app.db.prepare('SELECT slug,label FROM artwork_categories ORDER BY position').all()
    .map(row => [row.slug, row.label]), Object.entries(categoryLabels));
  assert.deepEqual((await artist('/application/tags')).content, starterTags);
  assert.equal((await app.client()('/application/tags')).status, 401);
  const submit = (work, version = revision) => artist('/application', 'PUT',
    { revision: version, draft: { ...draft, works: [work] } }, artistHeader({ id }));
  const work = emptyWork(randomUUID());
  for (const invalid of [{ categories: ['blue'] }, { tags: [1] }, { tags: [''] }, { tags: ['<script>'] },
    { tags: ['x'.repeat(49)] }]) {
    assert.equal((await submit({ ...work, ...invalid })).status, 400);
  }
  const manyTags = Array.from({ length: 520 }, (_, i) => 'custom tag ' + i);
  const many = await submit({ ...work, tags: manyTags });
  assert.equal(many.status, 200);
  assert.deepEqual((await artist('/application')).content.draft.works[0].tags, manyTags);
  const saved = await submit({ ...work, categories: ['landscape','landscape','photography'],
    tags: ['Watercolor', ' watercolor ', '  Prickly    Pear ', 'CAFE\u0301', 'café'] }, many.content.revision);
  assert.equal(saved.status, 200);
  const check = async () => (await artist('/application')).content.draft.works[0];
  assert.deepEqual((await check()).categories, ['landscape','photography']);
  assert.deepEqual((await check()).tags, ['watercolor', 'prickly pear', 'café']);
  assert.deepEqual((await artist('/application/tags?q=prickly')).content, []);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM artwork_tags').get().n, starterTags.length);
  const legacy = { ...work, title: 'Updated title' };
  delete legacy.tags;
  delete legacy.categories;
  const edited = await submit(legacy, saved.content.revision);
  assert.deepEqual((await check()).tags, ['watercolor', 'prickly pear', 'café']);
  assert.deepEqual((await check()).categories, ['landscape','photography']);
  assert.equal((await submit(work, edited.content.revision)).status, 200);
  assert.deepEqual((await check()).categories, []);
  assert.deepEqual((await check()).tags, []);
});

test('a temporary review password works only with the configured team link', async (t) => {
  const teamKey = 'x'.repeat(43);
  const password = 'test-team-password';
  const app = await setup(t, undefined, { REVIEWER_TEAM_ACCESS: teamKey + ':' + password });
  const reviewer = app.client();
  assert.equal((await reviewer('/review/login', 'POST', { password })).status, 401);
  assert.equal((await reviewer('/review/login', 'POST', { password, teamKey: 'y'.repeat(43) })).status, 401);
  assert.equal((await reviewer('/review/login', 'POST', { password: 'wrong', teamKey })).status, 401);
  assert.equal((await reviewer('/review')).status, 401);
  assert.equal((await reviewer('/review/login', 'POST', { password, teamKey })).status, 200);
  assert.equal((await reviewer('/review')).status, 200);
  assert.equal((await reviewer('/review/logout', 'POST')).status, 204);
  assert.equal((await reviewer('/review')).status, 401);
  assert.equal((await reviewer('/review/login', 'POST', { password: app.config.reviewerPassword })).status, 200);
});

test('a direct draft saves email with the profile and only opens through its own session or link', async (t) => {
  const app = await setup(t);
  const artist = app.client();
  const visitor = app.client();
  const opened = await artist('/application', 'POST', { campaign: 'taos-artists' });
  assert.equal(opened.status, 201);
  const original = opened.content;
  const headers = artistHeader(original);
  assert.equal(original.draft.profile.email, '');
  assert.equal((await artist('/application', 'POST', {})).content.id, original.id);
  assert.equal((await visitor('/application')).status, 401);
  const draft = original.draft;
  draft.profile.bio = 'A fictional artist bio.';
  draft.profile.email = 'unfinished@example';
  const saved = await artist('/application', 'PUT', { revision: original.revision, draft }, headers);
  assert.equal(saved.status, 200);
  assert.equal((await artist('/application')).content.draft.profile.email, draft.profile.email);
  const submitted = await artist('/application/submit', 'POST', { revision: saved.content.revision }, headers);
  assert.equal(submitted.status, 422);
  assert.ok(submitted.content.fields['profile.email']);
  assert.ok(submitted.content.fields['profile.portrait']);
  assert.ok(!('profile.portraitRights' in submitted.content.fields));
  draft.profile.email = 'direct-draft@example.test';
  const completed = await artist('/application', 'PUT', { revision: saved.content.revision, draft }, headers);
  assert.equal(completed.status, 200);
  assert.equal((await visitor('/start', 'POST', { email: draft.profile.email, mode: 'resume' })).status, 202);
  await app.outbox.pump();
  assert.equal(app.deliveries.length, 0);
  assert.equal((await artist('/application/link', 'POST', undefined, headers)).status, 202);
  await app.outbox.pump();
  const link = app.deliveries[0].text.match(/\/resume#([\w-]+)/)[1];
  const resumed = await visitor('/session/redeem', 'POST', { token: link });
  assert.equal(resumed.content.id, original.id);
  assert.equal(resumed.content.draft.profile.bio, draft.profile.bio);
  assert.equal((await visitor('/session/redeem', 'POST', { token: link })).status, 410);
  const savedLink = await artist('/application/saved-link', 'POST', undefined, headers);
  assert.equal(savedLink.status, 200);
  const privateToken = new URL(savedLink.content.url).hash.slice(1);
  const newDevice = app.client();
  assert.equal((await newDevice('/application/saved-link', 'POST', undefined, headers)).status, 401);
  const restored = await newDevice('/session/redeem', 'POST', { token: privateToken });
  assert.equal(restored.content.id, original.id);
  assert.equal((await newDevice('/session/redeem', 'POST', { token: privateToken })).status, 410);
});

test('decode an exact-size photo and reject undersize, unsupported and damaged photos', async () => {
  const accepted = await prepareImage(await createJpeg(1080));
  assert.deepEqual([accepted.width, accepted.height], [1080, 720]);
  const derived = await sharp(accepted.preview).metadata();
  assert.equal(derived.width, 1080);
  assert.equal(derived.exif, undefined);
  await assert.rejects(prepareImage(await createJpeg(1079)), { status: 422 });
  await assert.rejects(prepareImage(Buffer.from('not an image')), { status: 415 });
  await assert.rejects(prepareImage((await createJpeg(1080)).subarray(0, 24)), { status: 422 });
});

test('public visit details require explicit choices and omit inactive fields', () => {
  const draft = emptyDraft();
  const { profile } = draft;
  const v = profile.visit;
  const piece = emptyWork(randomUUID());
  draft.works.push(piece);
  profile.studio = 'Private notes';
  profile.phone = '505 555 0134';
  profile.email = 'private@example.test';
  assert.equal(publicVisit(profile), undefined);
  piece.viewAt = ['studio'];
  assert.ok(checkDraft(draft)['work.' + piece.id + '.viewAt']);
  Object.assign(v, { regular: true, appointment: true, gallery: 'unlisted' });
  const missing = checkDraft(draft);
  for (const field of ['address', 'hours', 'email', 'name', 'galleryAddress', 'consent']) {
    assert.ok(missing['profile.visit.' + field], field);
  }
  assert.equal(publicVisit(profile), undefined);
  Object.assign(v, { address: ' 1 Example Street ', hours: 'Saturdays', name: 'Example Gallery',
    galleryAddress: '2 Example Street', phone: 'invalid', email: 'invalid', consent: true });
  assert.ok(checkDraft(draft)['profile.visit.email']);
  assert.ok(checkDraft(draft)['profile.visit.phone']);
  Object.assign(v, { email: '', phone: '505 555 0177' });
  assert.deepEqual(Object.keys(checkDraft(draft)).filter(key => key.startsWith('profile.visit.')), []);
  assert.deepEqual(publicVisit(profile), {
    studio: { address: '1 Example Street', hours: 'Saturdays', phone: v.phone },
    gallery: { name: v.name, address: v.galleryAddress },
  });
  Object.assign(v, { appointment: false, galleryHours: 'Weekdays', exclusive: true });
  assert.deepEqual(publicVisit(profile), {
    studio: { address: '1 Example Street', hours: 'Saturdays' },
    gallery: { name: v.name, address: v.galleryAddress, hours: 'Weekdays', exclusive: true },
  });
  Object.assign(v, { regular: false, gallery: '' });
  assert.equal(publicVisit(profile), undefined);
});

test('only an approved revision publishes chosen places, public appointment contacts and work opt-ins', async t => {
  const app = await setup(t, undefined, { MAIL_DISABLED: '1' });
  const artist = app.client(), reviewer = app.client(), guest = app.client();
  const gallery = { href: '/taos/galleries/example', name: 'Example Gallery', address: '1 Example Street', hours: 'Friday' };
  assert.deepEqual((await guest('/visit-galleries')).content, { galleries: [] });
  app.config.visitGalleries = [{ ...gallery, internal: 'private' }];
  assert.deepEqual((await guest('/visit-galleries')).content, { galleries: [gallery] });
  const { id, draft, revision } = (await artist('/application', 'POST', {})).content;
  const headers = artistHeader({ id });
  const jpeg = await createJpeg(1080);
  const upload = async role => {
    const result = await artist('/application/assets?role=' + role, 'POST', jpeg, { ...headers, 'Idempotency-Key': randomUUID() });
    assert.equal(result.status, 201);
    return { id: result.content.id, credit: 'Test credit', alt: 'Test image' };
  };
  Object.assign(draft.profile, { email: 'private@example.test', name: 'Sample Artist', phone: '505 555 0134',
    city: 'Taos', bio: 'Fictional profile.', portrait: await upload('portrait'), studio: 'Private studio notes' });
  Object.assign(draft.profile.visit, { appointment: true, address: 'Private address', hours: 'Private hours',
    email: 'visits@example.test', gallery: 'listed', href: '/taos/galleries/missing', exclusive: true,
    name: 'Private gallery', galleryAddress: 'Private gallery address', galleryHours: 'Private gallery hours' });
  draft.permissions = { review: true, publicUse: true, limitations: '' };
  for (const viewAt of [['studio'], ['gallery', 'studio'], []]) {
    draft.works.push({ ...sampleWork(draft.works.length, await upload('work')), commissionAckVersion: POLICY_VERSION, viewAt });
  }
  let version = revision;
  const save = () => artist('/application', 'PUT', { draft, revision: version }, headers);
  const submit = () => artist('/application/submit', 'POST', { revision: version }, headers);
  for (const invalid of [['home'], ['gallery', 'gallery']]) {
    draft.works[2].viewAt = invalid;
    assert.equal((await save()).status, 400);
  }
  draft.works[2].viewAt = [];
  version = (await save()).content.revision;
  const invalid = await submit();
  assert.equal(invalid.status, 422);
  assert.ok(invalid.content.fields['profile.visit.href']);
  assert.ok(invalid.content.fields['profile.visit.consent']);
  Object.assign(draft.profile.visit, { consent: true, href: gallery.href });
  version = (await save()).content.revision;
  const submitted = await submit();
  assert.equal(submitted.status, 200);
  const feed = async () => (await guest('/catalog')).content.artists;
  assert.deepEqual(await feed(), []);
  assert.equal((await reviewer('/review/login', 'POST', { password: app.config.reviewerPassword })).status, 200);
  const publish = (revision = submitted.content.revision) => reviewer('/review/applications/' + id, 'POST',
    { revision, action: 'publish', clearance: true, note: 'Fictional clearance.' });
  app.config.visitGalleries = [];
  assert.equal((await publish()).status, 422);
  assert.deepEqual(await feed(), []);
  app.config.visitGalleries = [gallery];
  const first = await publish();
  assert.equal(first.status, 200);
  const [approved] = await feed();
  assert.deepEqual(approved.visit, { studio: { email: 'visits@example.test' }, gallery: { href: gallery.href, exclusive: true } });
  assert.deepEqual(approved.works.map(work => work.viewAt), draft.works.map(work => work.viewAt));
  assert.doesNotMatch(JSON.stringify(approved), /private|555 0134/i);

  // A legacy editor that omits new fields must not silently remove them.
  const revisionStart = await artist('/application/revise', 'POST', { revision: first.content.revision }, headers);
  version = revisionStart.content.revision;
  delete draft.profile.visit;
  for (const work of draft.works) delete work.viewAt;
  draft.profile.bio = 'An updated biography.';
  version = (await save()).content.revision;
  const restored = (await artist('/application')).content.draft;
  assert.deepEqual(publicVisit(restored.profile), approved.visit);
  assert.deepEqual(restored.works.map(work => work.viewAt), approved.works.map(work => work.viewAt));

  // An explicit opt-out removes visits only from the next approved snapshot.
  draft.profile.visit = emptyDraft().profile.visit;
  for (const work of draft.works) work.viewAt = [];
  version = (await save()).content.revision;
  const revised = await submit();
  assert.equal(revised.status, 200);
  assert.deepEqual(await feed(), [approved]);
  assert.equal((await publish(revised.content.revision)).status, 200);
  const [updated] = await feed();
  assert.ok(!('visit' in updated));
  assert.ok(updated.works.every(work => work.viewAt.length === 0));
  assert.doesNotMatch(JSON.stringify(updated), /visits@example\.test/);
});

test('legacy submissions retain their original terms through publication but require new acknowledgements on revision', async (t) => {
  const app = await setup(t, undefined, { MAIL_DISABLED: '1' });
  const artist = app.client();
  const staff = app.client();
  const record = (await artist('/application', 'POST', {})).content;
  const headers = artistHeader(record);
  const jpeg = await createJpeg(1080);
  const upload = async (role) => {
    const result = await artist('/application/assets?role=' + role, 'POST', jpeg, { ...headers, 'Idempotency-Key': randomUUID() });
    assert.equal(result.status, 201);
    return { id: result.content.id, credit: 'Test credit', alt: 'Test image' };
  };
  const { draft } = record;
  Object.assign(draft.profile, { email: 'legacy@example.test', name: 'Legacy Artist', phone: '505 555 0134', city: 'Taos',
    bio: 'A fictional profile.', portrait: await upload('portrait'), portraitRights: true });
  for (let i = 0; i < 3; i++) {
    const work = sampleWork(i, await upload('work'));
    delete work.commissionAckVersion;
    delete work.tags;
    delete work.categories;
    draft.works.push(work);
  }
  draft.permissions = { review: true, publicUse: true, commission: true, limitations: '' };
  // Seed a submission saved before per-work acknowledgements existed.
  delete draft.profile.visit;
  for (const work of draft.works) delete work.viewAt;
  app.db.prepare(`UPDATE applications SET status='submitted',policy_version=?,draft=?,
    submitted_at=created_at,first_submitted_at=created_at WHERE id=?`)
    .run(legacyPolicy, JSON.stringify(draft), record.id);
  assert.equal((await staff('/review/login', 'POST', { password: app.config.reviewerPassword })).status, 200);
  const publish = (revision) => staff('/review/applications/' + record.id, 'POST',
    { revision, action: 'publish', clearance: true, note: 'Fictional clearance.' });
  const first = await publish(record.revision);
  assert.equal(first.status, 200);
  assert.ok(!('portraitRights' in first.content.draft.profile));
  assert.ok(!('credit' in first.content.draft.profile.portrait));
  const snapshot = JSON.parse(app.db.prepare('SELECT data FROM publications WHERE app_id=?').get(record.id).data);
  assert.ok(!('credit' in snapshot.portrait));
  assert.ok(!('visit' in snapshot));
  assert.ok(snapshot.works.every(work => work.viewAt.length === 0));
  assert.equal(snapshot.portrait.alt, 'Test image');
  snapshot.portrait.credit = 'Former portrait credit';
  snapshot.works[1].images[0].credit = 'AI-generated artwork · test';
  snapshot.works[1].images[0].alt = 'AI illustration';
  app.db.prepare('UPDATE publications SET data=? WHERE app_id=?').run(JSON.stringify(snapshot), record.id);
  const feed = createPublicationFeed(app.db);
  await feed.refresh();
  for (const [profile] of [feed.read(), (await artist('/catalog')).content.artists]) {
    assert.ok(!('credit' in profile.portrait));
    assert.equal(profile.works[0].images[0].credit, 'Test credit');
    assert.equal(profile.works[1].images[0].credit, undefined);
    assert.equal(profile.works[1].images[0].alt, profile.works[1].title);
  }
  assert.deepEqual(JSON.parse(app.db.prepare('SELECT data FROM publications WHERE app_id=?').get(record.id).data), snapshot);
  const again = await publish(first.content.revision);
  assert.equal(again.status, 200);
  assert.equal(again.content.policyVersion, legacyPolicy);
  assert.ok(again.content.draft.works.every((work) => !work.commissionAckVersion));
  const opened = await artist('/application/revise', 'POST', { revision: again.content.revision }, headers);
  assert.equal(opened.status, 200);
  assert.ok(!('portraitRights' in opened.content.draft.profile));
  assert.ok(!('credit' in opened.content.draft.profile.portrait));
  const rejected = await artist('/application/submit', 'POST', { revision: opened.content.revision }, headers);
  assert.equal(rejected.status, 422);
  for (const work of draft.works) {
    assert.ok(rejected.content.fields['work.' + work.id + '.commissionAckVersion']);
    work.commissionAckVersion = POLICY_VERSION;
  }
  delete draft.permissions.commission;
  const saved = await artist('/application', 'PUT', { revision: opened.content.revision, draft }, headers);
  assert.equal(saved.status, 200);
  const accepted = await artist('/application/submit', 'POST', { revision: saved.content.revision }, headers);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.content.policyVersion, POLICY_VERSION);
});

test('draft, email resume, media isolation, versioning, publication, sale, withdrawal and restore', async (t) => {
  const curatorInbox = 'curator@example.test';
  const app = await setup(t, undefined, { REVIEW_NOTIFICATION_EMAIL: curatorInbox });
  const artist = app.client();
  const other = app.client();
  const staff = app.client();
  assert.equal((await other('/application')).status, 401);
  assert.equal((await other('/review')).status, 401);
  assert.deepEqual((await other('/catalog')).content.artists, []);
  const email = 'artist-one@example.test';
  const link = await app.start(artist, email);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM resume_links WHERE hash=?').get(link).n, 0);
  const started = await artist('/session/redeem', 'POST', { token: link });
  assert.equal(started.status, 200);
  assert.equal((await other('/session/redeem', 'POST', { token: link })).status, 410);
  const record = started.content;
  const headers = artistHeader(record);
  assert.equal((await artist('/application/submit', 'POST', { revision: record.revision }, headers)).status, 422);
  const jpeg = await createJpeg(1080);
  const upload = async (role) => {
    const key = randomUUID();
    const requestHeaders = { ...headers, 'Idempotency-Key': key };
    const first = await artist('/application/assets?role=' + role, 'POST', jpeg, requestHeaders);
    assert.equal(first.status, 201);
    const retry = await artist('/application/assets?role=' + role, 'POST', jpeg, requestHeaders);
    assert.equal(retry.status, 200);
    assert.equal(retry.content.id, first.content.id);
    return role === 'portrait' ? { id: first.content.id } : { id: first.content.id, credit: 'Fictional photo credit', alt: 'Test image' };
  };
  const portrait = await upload('portrait');
  const { draft } = record;
  draft.profile = { ...draft.profile, name: 'Sample Artist', phone: '505 555 0134', city: 'Rinconada',
    bio: 'I make fictional pieces for testing.', portrait, studio: 'Private visit instructions.' };
  const privateMedia = await artist('/application/assets/' + portrait.id);
  assert.equal(privateMedia.status, 200);
  assert.equal(privateMedia.headers.get('cache-control'), 'no-store');
  assert.equal((await other('/catalog/media/' + portrait.id)).status, 404);
  const otherEmail = 'artist-two@example.test';
  const otherLink = await app.start(other, otherEmail);
  assert.equal((await other('/session/redeem', 'POST', { token: otherLink })).status, 200);
  assert.equal((await other('/application/assets/' + portrait.id)).status, 404);
  assert.equal((await other('/application', 'PUT', { revision: 1, draft }, headers)).status, 409);

  for (let i = 0; i < 3; i++) {
    draft.works.push({ ...sampleWork(i, await upload('work')), commissionAckVersion: POLICY_VERSION });
  }
  Object.assign(draft.works[0],{seller:'gallery',galleryName:'Fictional Gallery',galleryContact:'Private gallery contact.'});
  draft.works[0].categories = ['landscape', 'abstraction'];
  draft.works[0].tags = ['Oil', 'Sunset', 'sunset'];
  draft.works[1].tags = ['Sagebrush'];
  draft.permissions = { review: true, publicUse: false, commission: true, limitations: '' };
  draft.step = 'review';
  const saved = await artist('/application', 'PUT', { revision: record.revision, draft }, headers);
  assert.equal(saved.status, 200);
  const same = await artist('/application', 'PUT', { revision: record.revision, draft }, headers);
  assert.deepEqual(same.content, saved.content);
  const stale = structuredClone(draft);
  stale.profile.bio += ' Stale edit.';
  assert.equal((await artist('/application', 'PUT', { revision: record.revision, draft: stale }, headers)).status, 409);

  const sameArtist = app.client();
  const resume = await app.start(sameArtist, email, 'resume');
  const recovered = (await sameArtist('/session/redeem', 'POST', { token: resume })).content;
  assert.equal(recovered.draft.profile.bio, draft.profile.bio);
  assert.deepEqual(recovered.draft.profile.portrait, portrait);
  assert.ok(!('portraitRights' in recovered.draft.profile));
  assert.equal(recovered.draft.step, 'review');
  assert.equal(recovered.assets.length, 4);

  const missingPermission = await sameArtist('/application/submit', 'POST', { revision: saved.content.revision }, headers);
  assert.equal(missingPermission.status, 422);
  assert.ok(missingPermission.content.fields['permissions.publicUse']);
  recovered.draft.permissions.publicUse = true;
  const galleryWork = recovered.draft.works[0];
  let revision = saved.content.revision;
  galleryWork.images[0].credit = '';
  galleryWork.rights = false;
  const missingRights = await sameArtist('/application', 'PUT', { revision, draft: recovered.draft }, headers);
  assert.equal(missingRights.status, 200);
  revision = missingRights.content.revision;
  const incompletePhotos = await sameArtist('/application/submit', 'POST', { revision }, headers);
  assert.equal(incompletePhotos.status, 422);
  assert.ok(incompletePhotos.content.fields['work.' + galleryWork.id + '.image.0.credit']);
  assert.ok(incompletePhotos.content.fields['work.' + galleryWork.id + '.rights']);
  galleryWork.images[0].credit = 'Fictional photo credit';
  galleryWork.rights = true;
  for (const version of [undefined, legacyPolicy]) {
    galleryWork.commissionAckVersion = version;
    const incomplete = await sameArtist('/application', 'PUT', { revision, draft: recovered.draft }, headers);
    assert.equal(incomplete.status, 200);
    revision = incomplete.content.revision;
    const rejected = await sameArtist('/application/submit', 'POST', { revision }, headers);
    assert.equal(rejected.status, 422);
    assert.deepEqual(Object.keys(rejected.content.fields), ['work.' + galleryWork.id + '.commissionAckVersion']);
  }
  galleryWork.commissionAckVersion = POLICY_VERSION;
  delete recovered.draft.permissions.commission;
  const withPermission = await sameArtist('/application', 'PUT', { revision, draft: recovered.draft }, headers);
  assert.equal(withPermission.status, 200);

  const submit = await sameArtist('/application/submit', 'POST', { revision: withPermission.content.revision }, headers);
  assert.equal(submit.status, 200);
  assert.equal(submit.content.status, 'submitted');
  const snapshot = app.db.prepare("SELECT policy_version,data FROM versions WHERE app_id=? AND revision=? AND kind='submitted'")
    .get(record.id, submit.content.revision);
  assert.equal(snapshot.policy_version, POLICY_VERSION);
  assert.deepEqual(JSON.parse(snapshot.data).works.map((work) => [work.id, work.commissionAckVersion]),
    draft.works.map((work) => [work.id, POLICY_VERSION]));
  assert.deepEqual((await sameArtist('/application/submit', 'POST', { revision: withPermission.content.revision }, headers)).content, submit.content);
  await app.outbox.pump();
  const receipts = app.deliveries.filter((mail) => mail.to === email && mail.subject.includes('received'));
  assert.equal(receipts.length, 1);
  assert.match(receipts[0].text, /will review it and decide which artists and works to feature/);
  assert.deepEqual((await other('/catalog')).content.artists, []);

  assert.equal((await staff('/review/login', 'POST', { password: app.config.reviewerPassword })).status, 200);
  const row = (await staff('/review')).content.applications.find(item => item.id === record.id);
  assert.equal(row.portrait_id, portrait.id);
  assert.deepEqual((await sameArtist('/application/tags?q=sunset')).content, []);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM artwork_category_assignments').get().n, 0);
  const previewPath = '/review/assets/' + row.portrait_id;
  assert.equal((await sameArtist(previewPath)).status, 401);
  const preview = await staff(previewPath);
  assert.equal(preview.headers.get('cache-control'), 'no-store');
  assert.deepEqual(preview.content, privateMedia.content);
  const path = '/review/applications/' + record.id;
  const alerts = () => app.deliveries.filter((mail) => mail.to === curatorInbox);
  assert.equal(alerts().length, 1);
  assert.match(alerts()[0].text, new RegExp('/review\\?application=' + record.id));
  assert.ok(!alerts()[0].text.includes(email));
  assert.equal((await other(path)).status, 401);
  const publish = (revision, clearance = true) => staff(path, 'POST',
    { revision, action: 'publish', note: 'Fictional clearance and availability evidence.', clearance });
  assert.equal((await publish(submit.content.revision, false)).status, 422);
  const corrections = await staff(path, 'POST', {
    revision: submit.content.revision, action: 'changes', note: 'Please update the fictional artist bio.',
  });
  assert.equal(corrections.status, 200);
  await app.outbox.pump();
  const correctionMail = app.deliveries.at(-1);
  assert.match(correctionMail.text, /update the fictional artist bio/);
  const current = (await sameArtist('/application')).content;
  current.draft.profile.bio = 'I make fictional artwork in Taos.';
  const updated = await sameArtist('/application', 'PUT', { revision: current.revision, draft: current.draft }, headers);
  assert.equal(updated.status, 200);
  const resent = await sameArtist('/application/submit', 'POST', { revision: updated.content.revision }, headers);
  assert.equal(resent.status, 200);
  await app.outbox.pump();
  assert.equal(alerts().length, 2);
  assert.equal((await publish(resent.content.revision, false)).status, 422);
  assert.equal((await publish(resent.content.revision)).status, 200);
  const published=(await sameArtist('/application')).content;
  assert.match(published.catalogUrl,/\/taos\/artists\/artist-[a-f0-9-]+$/);
  assert.ok(published.publishedWorks.every(work=>work.catalogUrl===published.catalogUrl+'/'+work.id));
  await app.outbox.pump();
  const notice=app.deliveries.filter(mail=>mail.to===email&&mail.subject.includes('profile is live'));
  assert.equal(notice.length,1);
  assert.ok(notice[0].text.includes(published.catalogUrl));
  assert.ok(!notice[0].text.includes('Private visit instructions'));

  const { content: catalog, headers: publicHeaders } = await other('/catalog');
  assert.equal(publicHeaders.get('access-control-allow-origin'), '*');
  assert.equal(catalog.artists.length, 1);
  assert.equal(catalog.artists[0].market, 'taos');
  assert.deepEqual(catalog.artists[0].portrait, { id: portrait.id, src: '/api/catalog/media/' + portrait.id, alt: 'Portrait of Sample Artist' });
  assert.equal(catalog.artists[0].works[0].images[0].credit, 'Fictional photo credit');
  assert.equal(catalog.artists[0].works[0].seller, 'gallery');
  assert.equal(catalog.artists[0].works[0].galleryName, 'Fictional Gallery');
  assert.deepEqual(catalog.artists[0].works[0].categories, ['landscape', 'abstraction']);
  assert.deepEqual(catalog.artists[0].works[0].tags, ['oil', 'sunset']);
  assert.deepEqual(catalog.artists[0].works[1].tags, ['sagebrush']);
  assert.deepEqual((await sameArtist('/application/tags?q=SunS')).content, ['sunset']);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM artwork_category_assignments WHERE app_id=? AND work_id=? AND revision=?')
    .get(record.id, draft.works[0].id, published.revision).n, 2);
  assert.doesNotMatch(JSON.stringify(catalog), /Private gallery contact/);
  assert.doesNotMatch(JSON.stringify(catalog), /commissionAckVersion|policyVersion|policy_version/);
  assert.ok(!JSON.stringify(catalog).includes(POLICY_VERSION));
  assert.equal(catalog.artists[0].works[0].price.amountMinor, 12050);
  assert.ok(!JSON.stringify(catalog).includes(email));
  assert.ok(!JSON.stringify(catalog).includes('Private'));
  assert.equal((await other('/catalog/media/' + portrait.id)).status, 200);

  const beforeRevision = (await sameArtist('/application')).content;
  assert.equal((await other('/application/revise', 'POST', { revision: beforeRevision.revision }, headers)).status, 409);
  const opened = await sameArtist('/application/revise', 'POST', { revision: beforeRevision.revision }, headers);
  assert.equal(opened.content.status, 'changes_requested');
  const retryRevision = await sameArtist('/application/revise', 'POST', { revision: beforeRevision.revision }, headers);
  assert.equal(retryRevision.content.revision, opened.content.revision);
  const revisedDraft = opened.content.draft;
  revisedDraft.works[0].price = '170.50';
  revisedDraft.works[0].categories = ['ceramics'];
  revisedDraft.works[0].tags = ['Raku'];
  const changedPrice = await sameArtist('/application', 'PUT', { revision: opened.content.revision, draft: revisedDraft }, headers);
  const submittedRevision = await sameArtist('/application/submit', 'POST', { revision: changedPrice.content.revision }, headers);
  assert.equal(submittedRevision.status, 200);
  assert.equal((await other('/catalog')).content.artists[0].works[0].price.amountMinor, 12050);
  assert.deepEqual((await sameArtist('/application/tags?q=raku')).content, []);
  assert.deepEqual((await other('/catalog')).content.artists[0].works[0].tags, ['oil', 'sunset']);
  assert.equal((await publish(submittedRevision.content.revision)).status, 200);
  assert.deepEqual((await sameArtist('/application/tags?q=sunset')).content, []);
  assert.deepEqual((await sameArtist('/application/tags?q=raku')).content, ['raku']);
  assert.deepEqual((await other('/catalog')).content.artists[0].works[0].categories, ['ceramics']);
  assert.equal((await other('/catalog')).content.artists[0].works[0].price.amountMinor, 17050);

  const backup = join(app.folder, 'restore-check');
  assert.equal(await backupIntake(app.folder, backup), 4);
  const restored = createApp({ ...app.config, dataDir: backup }, { serveUi: false, sendMail: async () => {} });
  try {
    assert.equal(restored.db.prepare('SELECT COUNT(*) AS count FROM publications').get().count, 1);
    assert.equal((await readFile(join(backup, 'media', portrait.id, 'original'))).length, jpeg.length);
  } finally {
    restored.db.close();
  }

  const firstWork = catalog.artists[0].works[0];
  const sale = { key: randomUUID(), kind: 'sale', workId: firstWork.id };
  assert.equal((await sameArtist('/application/report', 'POST', sale, headers)).status, 200);
  const secondSale = await sameArtist('/application/report', 'POST', sale, headers);
  assert.equal(secondSale.status, 200);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM reports WHERE kind=\'sale\'').get().n, 1);
  assert.equal((await other('/catalog')).content.artists[0].works.length, 2);
  assert.equal((await other('/catalog/media/' + firstWork.images[0].id)).status, 404);
  assert.deepEqual((await sameArtist('/application/tags?q=raku')).content, []);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM artwork_category_assignments').get().n, 0);
  assert.equal((await sameArtist('/application/report', 'POST', { key: randomUUID(), kind: 'withdrawal' }, headers)).status, 200);
  assert.deepEqual((await other('/catalog')).content.artists, []);
  assert.equal((await other('/catalog/media/' + portrait.id)).status, 404);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM artwork_tag_assignments').get().n, 0);
  const future = Date.now() + 35 * DAY;
  assert.equal((await retain(app.folder, { now: future })).applications, 2);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM applications').get().n, 2);
  assert.equal((await retain(app.folder, { now: future, apply: true })).applications, 2);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM applications').get().n, 0);
});

test('callback deduplication, queue completion, and safe retry after email delivery failure', async (t) => {
  let fail = true;
  const messages = [];
  const app = await setup(t, async (mail) => {
    if (fail) throw new Error('Simulated email failure');
    messages.push(mail);
  });
  const visitor = app.client();
  const staff = app.client();
  const data = { key: randomUUID(), name: 'Test Artist', phone: '505-555-0105',
    bestTime: 'Afternoon', question: '', consent: true, campaign: 'taos-artists' };
  assert.equal((await visitor('/callbacks', 'POST', data, { Origin: 'https://outside.example' })).status, 403);
  assert.equal((await visitor('/callbacks', 'POST', { ...data, consent: false })).status, 400);
  assert.equal((await visitor('/callbacks', 'POST', data)).status, 202);
  assert.equal((await visitor('/callbacks', 'POST', { ...data, key: randomUUID(), phone: '(505) 555 0105' })).status, 202);

  const email = 'retry@example.test';
  assert.equal((await visitor('/start', 'POST', { email, mode: 'start' })).status, 202);
  for (let i = 0; i < 5; i++) {
    app.db.prepare("UPDATE outbox SET next_at=0 WHERE state='pending'").run();
    await app.outbox.pump();
  }
  assert.equal((await staff('/review/login', 'POST', { password: app.config.reviewerPassword })).status, 200);
  const { content: review } = await staff('/review');
  assert.equal(review.callbacks.length, 1);
  assert.equal(review.callbacks[0].owner, app.config.callbackOwner);
  assert.equal(review.notifications[0].state, 'failed');
  assert.equal(review.notifications[0].attempts, 5);
  assert.equal((await staff('/review/callbacks/' + review.callbacks[0].id, 'POST', { status: 'completed', note: 'Test call complete.' })).status, 204);
  fail = false;
  assert.equal((await staff('/review/mail/' + review.notifications[0].id + '/retry', 'POST')).status, 204);
  await app.outbox.pump();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, email);
  assert.match(messages[0].text, /\/resume#[\w-]{43}/);
  const { content: done } = await staff('/review');
  assert.equal(done.metrics.callbacks_completed, 1);
  assert.equal(done.campaignMetrics.callbacks_completed, 1);
  assert.equal(done.campaignMetrics.started, 0);
  assert.equal(done.notifications[0].state, 'sent');
});

test('pilot accounts require a verified invitation, preserve legacy mail and isolate the dashboard', async t => {
  const email = 'artist@example.test';
  const app = await setup(t, undefined, { MAIL_DISABLED:'1', ARTIST_PILOT_EMAILS:email });
  const client=app.client();
  const other=app.client();
  const db=app.db;
  const now=Date.now();
  db.prepare("INSERT INTO outbox(id,event_key,app_id,kind,payload,state,next_at,created_at) VALUES(?,?,NULL,'curator_review',?,'pending',?,?)")
    .run(randomUUID(),'unrelated','not pilot mail',now,now);
  assert.equal((await client('/application','POST',{})).status,401);
  assert.equal((await client('/start','POST',{email:'unlisted@example.test',mode:'start'})).status,202);
  await app.outbox.pump();
  assert.equal(app.deliveries.length,0);
  const token=await app.start(client,email);
  assert.equal(db.prepare('SELECT verified_at FROM artist_accounts').get().verified_at,null);
  assert.equal((await client('/application')).status,401);
  const account=await client('/session/redeem','POST',{token});
  assert.equal(account.status,200);
  assert.equal(account.content.artistPilot,true);
  assert.equal(account.content.emailVerified,true);
  assert.equal((await other('/session/redeem','POST',{token})).status,410);
  const headers=artistHeader(account.content);
  assert.equal((await client('/application/saved-link','POST',{},headers)).status,403);
  const {draft,revision}=account.content;
  draft.profile.email='changed@example.test';
  assert.equal((await client('/application','PUT',{draft,revision},headers)).status,403);
  assert.equal((await client('/session/logout','POST')).status,204);
  assert.equal((await client('/application')).status,401);
  const resume=await app.start(other,email,'resume');
  assert.equal((await other('/session/redeem','POST',{token:resume})).content.id,account.content.id);
  assert.equal(db.prepare('SELECT login_count FROM artist_accounts').get().login_count,2);
  assert.equal(db.prepare("SELECT attempts FROM outbox WHERE event_key='unrelated'").get().attempts,0);
  assert.equal(app.deliveries.length,2);
  assert(app.deliveries.every(msg=>msg.subject.startsWith('[ArtSouthwest test]') && msg.to===email));
});

test('collectors can request a private call for each available, published artwork', async (t) => {
  const app = await setup(t, undefined, {
    CATALOG_DIR: '.', PUBLIC_URL: 'https://catalog.example.test', MOBILE_VISIT_ENABLED: '1',
    ART_STRIPE_SANDBOX: '1', ART_STRIPE_TEST_KEY: 'sk_test_fixture', ART_STRIPE_TEST_WEBHOOK: 'whsec_fixture',
  });
  const profile = { name: 'Example Artist', slug: 'example-artist', market: 'taos', works: [
    { id: randomUUID(), title: 'Blue study', availability: 'available', seller: 'gallery', galleryName: 'Test Gallery' },
    { id: randomUUID(), title: 'Orange study', availability: 'available', seller: 'artist' },
    { id: randomUUID(), title: 'Sold study', availability: 'sold', seller: 'artist' },
  ] };
  const [gallery, direct, sold] = profile.works;
  const buyer = app.client();
  const endpoint = '/catalog/purchase-inquiry';
  const data = { key: randomUUID(), artist: profile.slug, work: gallery.id, name: 'Test Collector', phone: '505-555-0101', consent: true };
  const inquire = (changes = {}, headers) => buyer(endpoint, 'POST', { ...data, ...changes }, headers);
  const artistHost = await setup(t, undefined, { CATALOG_ORIGIN: app.config.publicUrl });
  assert.equal((await artistHost.client()(endpoint, 'POST', data)).status, 404);
  assert.equal((await inquire({}, { Origin: 'https://outside.example' })).status, 403);
  assert.equal((await inquire({}, { 'X-Intake-Request': '' })).status, 403);
  assert.equal((await inquire({ consent: false })).status, 400);
  assert.equal((await inquire({ question: 'Untrusted details' })).status, 400);
  assert.equal((await inquire({ phone: '123' })).status, 422);
  assert.equal((await inquire()).status, 409);
  app.db.prepare(`INSERT INTO applications (id,campaign,status,revision,draft,created_at,updated_at)
    VALUES ('example','direct','published',1,'{}',0,0)`).run();
  app.db.prepare("INSERT INTO publications (app_id,slug,data,revision,published_at) VALUES ('example',?,?,1,0)")
    .run(profile.slug, JSON.stringify(profile));
  assert.equal((await inquire({ artist: 'other-artist' })).status, 409);
  assert.equal((await inquire({ work: sold.id })).status, 409);
  const response = await inquire();
  assert.equal(response.status, 202);
  assert.deepEqual(response.content, { accepted: true });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await inquire()).status, 202);
  assert.equal((await inquire({ key: randomUUID(), phone: '(505) 555-0101' })).status, 202);
  assert.equal((await inquire({ work: direct.id })).status, 202);
  assert.equal((await buyer('/review')).status, 401);
  assert.doesNotMatch(JSON.stringify((await buyer('/catalog')).content), /Test Collector|5550101/);
  const staff = app.client();
  await staff('/review/login', 'POST', { password: app.config.reviewerPassword });
  const { callbacks, notifications } = (await staff('/review')).content;
  assert.equal(callbacks.length, 2);
  assert.equal(notifications.length, 0);
  assert.ok(callbacks.every(row => row.consent_at && row.phone === '+15055550101' && row.owner === app.config.callbackOwner));
  assert.match(callbacks.find(row => row.question.includes(gallery.id)).question, /Blue study.*Example Artist.*Test Gallery/);
  assert.match(callbacks.find(row => row.question.includes(direct.id)).question, /Orange study.*Example Artist/);
  app.db.prepare(`INSERT INTO art_sandbox_orders (id,application_id,work_id,buyer_id,seller_account,amount,fee,title,state,created_at)
    VALUES ('order','example',?,'collector','test',100,20,'Orange study','reserved',0)`).run(direct.id);
  assert.equal((await inquire({ work: direct.id })).status, 409);
  app.db.prepare("UPDATE art_sandbox_orders SET state='paid' WHERE id='order'").run();
  assert.equal((await inquire({ work: direct.id })).status, 409);
  app.db.prepare("DELETE FROM publications WHERE app_id='example'").run();
  assert.equal((await inquire()).status, 409);
});
