import { resolve } from 'node:path';
import { z } from 'zod';
import { IntakeError } from './errors.mjs';

// Render the pinned catalog on the curator host, behind the same staff session
// as the original review photos. Previewing does not write a publication.
export function installPilotPreview({ api, reviewer, intake, config }) {
  const { renderer, publicCatalogDir } = config.previewCatalog || {};
  if (!config.artistPilot || !renderer || !publicCatalogDir) return;
  const unavailable = () => new IntakeError(404, 'This preview is unavailable.');
  api.get('/review/preview/assets/:file', reviewer, (req, res) => {
    if (!/^catalog-[a-f0-9]{12}\.(css|svg)$/.test(req.params.file)) throw unavailable();
    res.sendFile(resolve(publicCatalogDir, 'assets', req.params.file), { cacheControl: false });
  });
  async function preview(req, res) {
    const id = z.uuid().parse(req.params.id);
    const all = await intake.previewArtists();
    const { profile, published } = all.find(row => row.id === id) || {};
    if (!profile?.market) throw unavailable();
    const city = all.filter(row => row.profile.market === profile.market);
    const market = '/' + profile.market;
    const path = market + '/artists/' + profile.slug;
    const base = '/api/review/preview/' + id;
    const pages = new Map([['artists', market + '/artists'], ['art', market + '/art'], ['profile', path]]);
    for (const work of profile.works) pages.set('work/' + work.id, path + '/' + work.id);
    const route = req.params.work ? 'work/' + z.uuid().parse(req.params.work) : req.params.page;
    if (!profile.market || !pages.has(route)) throw unavailable();
    const page = renderer.render(pages.get(route), city.map(row => row.profile), { artistOrigin: config.artistPublicUrl, mobileVisit: config.mobileVisit, purchasePreview: { published } });
    const links = new Map([...pages].map(([name, url]) => [url, base + '/' + name]));
    // City links stay in the private collection, including older catalog paths.
    links.set(market, base + '/art');
    for (const artist of city) {
      const artistPath = market + '/artists/' + artist.profile.slug;
      const preview = '/api/review/preview/' + artist.id;
      links.set(artistPath, preview + '/profile');
      for (const work of artist.profile.works) links.set(artistPath + '/' + work.id, preview + '/work/' + work.id);
    }
    // Only a published work may link out to its own catalog page. Checkout stays on the catalog host.
    if (published && req.params.work) {
      const purchase = pages.get(route) + '#purchase';
      links.set(purchase, new URL(purchase, config.catalogOrigin).href);
    }
    const html = page.html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replaceAll('src="/api/catalog/media/', 'src="/api/review/assets/')
      .replace(/href="([^"]*)"/g, (_, url) => {
        if (url.startsWith('/assets/catalog-')) return 'href="/api/review/preview' + url + '"';
        return links.has(url) ? 'href="' + links.get(url) + '"' : 'aria-disabled="true"';
      }).replace('<body>', `<body><nav style="background:#334b40;color:white;padding:.75rem;text-align:center;font:16px/1.6 system-ui">
        Private preview · Sandbox submissions ·
        <a style="color:white" href="${base}/art">Art</a> ·
        <a style="color:white" href="${base}/artists">Artists</a> ·
        <a style="color:white" href="${base}/profile">Profile</a> ·
        <a style="color:white" href="/review?application=${id}">Back to review</a></nav>`);
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.status(page.status).type('html').send(html);
  }
  api.get('/review/preview/:id/:page', reviewer, preview);
  api.get('/review/preview/:id/work/:work', reviewer, preview);
}
