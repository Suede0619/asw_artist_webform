import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { installPilotPreview } from '../server/pilot-preview.mjs';

test('curator artwork breadcrumbs stay private and only published works can link to checkout', async t => {
  const artists = ['taos', 'santa-fe'].map(market => ({
    id: randomUUID(), published: false,
    profile: { market, slug: 'example-artist', works: [{ id: randomUUID() }] },
  }));
  const renderer = {
    render(path, [artist]) {
      const city = '/' + artist.market;
      const profile = city + '/artists/' + artist.slug;
      return { status: 200, html: `<body><main>
        <nav class="breadcrumb"><a href="${city}/art">City</a><a href="${profile}">Artist</a></nav>
        <a href="${city}">Legacy city</a>
        <a href="${path}#purchase">Checkout</a>
        <a href="https://catalog.example.test/">Unrelated</a>
      </main></body>` };
    },
  };
  const app = express();
  const api = express.Router();
  app.use('/api', api);
  const catalogOrigin = 'https://catalog.example.test';
  installPilotPreview({
    api,
    reviewer: (req, res, next) => req.get('X-Test-Reviewer') === 'yes' ? next() : res.sendStatus(401),
    intake: { previewArtists: async () => artists },
    config: { artistPilot: true, catalogOrigin, previewCatalog: { renderer, publicCatalogDir: '.' } },
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const review = async path => {
    const response = await fetch(origin + path, { headers: { 'X-Test-Reviewer': 'yes' } });
    assert.equal(response.status, 200);
    return response.text();
  };

  for (const artist of artists) {
    const base = '/api/review/preview/' + artist.id;
    const workId = artist.profile.works[0].id;
    const work = base + '/work/' + workId;
    const html = await review(work);
    const crumbs = html.match(/<nav class="breadcrumb">(.+?)<\/nav>/)[1];
    const links = Array.from(crumbs.matchAll(/href="([^"]+)"/g), match => match[1]);
    assert.deepEqual(links, [base + '/art', base + '/profile']);
    assert.ok(html.includes(`href="${base}/art">Legacy city`));
    assert.doesNotMatch(html, /href="https?:/);
    for (const path of [work, ...links]) {
      assert.equal((await fetch(origin + path)).status, 401);
      if (path !== work) await review(path);
    }
    const profile = await review(base + '/profile');
    assert.ok(profile.includes(`href="${base}/profile" aria-current="page">Profile</a>`));
    assert.ok(profile.includes(`href="/review?application=${artist.id}">Back to review</a>`));
    artist.published = true;
    const published = await review(work);
    assert.deepEqual(Array.from(published.matchAll(/href="(https?:[^"]+)"/g), match => match[1]),
      [`${catalogOrigin}/${artist.profile.market}/artists/${artist.profile.slug}/${workId}#purchase`]);
  }
});
