import { resolve } from 'node:path';
import { z } from 'zod';
import { IntakeError } from './errors.mjs';

// The private preview uses the catalog stylesheet, outside the React review desk.
const previewStyles = `<style>
  .preview-bar { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: .5rem; padding: .75rem 5%; background: #334b40; color: white; font: .9375rem/1.2 var(--sans); }
  .preview-bar span { margin-right: .5rem; }
  .preview-bar a { display: inline-flex; justify-content: center; align-items: center; min-height: calc(2.25rem - 2px); padding: calc(.4375rem - 1px) .875rem; border: 1px solid #fff9; color: white; text-decoration: none; font-weight: 400; }
  .preview-bar a[aria-current] { background: #f6f2eb; color: #334b40; }
  @media (hover: hover) { .preview-bar a:hover { background: #e1e8e1; color: #192e25; } }
  .preview-bar a:active { background: #192e25; color: white; }
  .preview-bar a:focus-visible { outline: 2px solid white; outline-offset: 2px; }
  @media (max-width: 36rem) {
    .preview-bar { display: grid; grid-template-columns: 1fr 1fr; }
    .preview-bar span { grid-column: 1 / -1; margin: 0 0 .25rem; text-align: center; }
    .preview-bar a { padding-inline: .25rem; }
  }
</style>`;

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
      }).replace('</head>', previewStyles + '</head>')
      .replace('<body>', `<body><nav class="preview-bar" aria-label="Private preview">
        <span>Private preview · Sandbox submissions</span>
        ${[['art', 'Art'], ['artists', 'Artists'], ['profile', 'Profile']].map(([key, label]) =>
          `<a href="${base}/${key}"${route === key ? ' aria-current="page"' : ''}>${label}</a>`).join('')}
        <a href="/review?application=${id}">Back to review</a></nav>`);
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.status(page.status).type('html').send(html);
  }
  api.get('/review/preview/:id/:page', reviewer, preview);
  api.get('/review/preview/:id/work/:work', reviewer, preview);
}
