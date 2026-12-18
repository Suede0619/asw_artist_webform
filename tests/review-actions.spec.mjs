import { expect, test } from '@playwright/test';

async function expectControl(control) {
  await expect(control).toBeVisible();
  await expect(control).toHaveCSS('border-radius', '0px');
  await expect(control).toHaveCSS('font-weight', '400');
  await expect(control).toHaveCSS('padding-top', '6px');
  await expect(control).toHaveCSS('padding-bottom', '6px');
  await expect(control).toHaveCSS('min-height', '34px');
  await expect(control).toHaveCSS('border-top-style', 'solid');
  await expect(control).toHaveCSS('text-decoration-line', 'none');
  expect(await control.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && box.height >= 32 && el.scrollWidth <= el.clientWidth;
  })).toBe(true);
}

const fill = control => control.evaluate(el => {
  el.getAnimations().forEach(animation => animation.finish());
  return getComputedStyle(el).backgroundColor;
});

test('staff actions stay visible on a phone and give feedback across the review desk', async ({ page }) => {
  const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const work = { id: 'cccccccc-bbbb-4aaa-8ddd-eeeeeeeeeeee', title: 'Test work', availability: 'available' };
  const item = {
    id, status: 'published', isPublished: true, preview: true, reports: [], history: [],
    catalogUrl: 'https://catalog.example.test/taos/artists/test-artist',
    artistPilot: true,
    seller: {
      orders: [{work_id:'checkout', state:'paid'}, {work_id:work.id, state:'reserved'}],
      directSales: [{work_id:'direct', title:'Off-site work', amount:10000, fee:2000}],
      delistings: [{work_id:'removed', title:'Ended listing', removed_at:Date.now()}],
    },
    draft: { profile: { name: 'Test Artist' }, works: [work,
      { ...work, id:'checkout', title:'Paid work' }, { ...work, id:'direct', title:'Off-site work' },
      { ...work, id:'removed', title:'Ended listing' }], permissions: {} },
  };
  const dashboard = { applications: [], callbacks: [], notifications: [], metrics: {}, editorialEnabled: true };
  await page.route('**/api/review', route => route.fulfill({ json: dashboard }));
  await page.route('**/api/review/applications/' + id, route => route.fulfill({ json: item }));
  await page.route('**/api/review/editorial', route => route.fulfill({ json: { records: [], jobs: [] } }));
  const button = name => page.getByRole('button', { name, exact: true });
  const link = name => page.getByRole('link', { name, exact: true });
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/review?application=' + id);
  await expect(page.locator('.desk-detail article').getByText('Sold', {exact:true})).toHaveCount(2);
  await expect(page.locator('.desk-detail article').getByText('Delisted', {exact:true})).toHaveCount(1);
  await expect(link('Preview artwork page')).toHaveCount(1);
  const back = button('Back to submissions');
  await expectControl(back);
  const gallery = link('Open public artist gallery');
  await expectControl(gallery);
  await expect(gallery).toHaveAttribute('href', item.catalogUrl);
  for (const [name, path] of [
    ['Preview artist page', 'profile'], ['Preview artwork grid', 'art'],
    ['Preview artist grid', 'artists'], ['Preview artwork page', 'work/' + work.id],
  ]) {
    const preview = link(name);
    await expectControl(preview);
    await expect(preview).toHaveAttribute('href', '/api/review/preview/' + id + '/' + path);
    await expect(preview).toHaveAttribute('target', '_blank');
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  for (const action of [link('Preview artist page'), back]) {
    const idle = await fill(action);
    await action.hover();
    const hovered = await fill(action);
    await page.mouse.down();
    expect(new Set([idle, hovered, await fill(action)]).size).toBe(3);
    // Move off the link before releasing to keep the test in this tab.
    if (action !== back) await page.mouse.move(0, 0);
    await page.mouse.up();
  }
  await expect(page.getByRole('searchbox')).toBeVisible();
  await button('Email queue').click();
  await expectControl(button('Refresh queue'));
  await button('Editorial').click();
  await page.mouse.move(0, 0);
  const calendar = button('Calendar');
  const sponsor = button('Sponsorship');
  await expectControl(calendar);
  await expectControl(sponsor);
  await expect(calendar).toHaveAttribute('aria-pressed', 'true');
  const selected = await fill(calendar);
  expect(await fill(sponsor)).not.toBe(selected);
  await sponsor.click();
  await page.mouse.move(0, 0);
  await expect(sponsor).toHaveAttribute('aria-pressed', 'true');
  await expect(calendar).toHaveAttribute('aria-pressed', 'false');
  expect(await fill(sponsor)).toBe(selected);
});
