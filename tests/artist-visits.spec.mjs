import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { emptyWork, POLICY_VERSION } from '../shared/intake.mjs';

// Start each case with a valid fictional portfolio in the browser's own session.
async function openProfile(page) {
  const headers = { 'X-Intake-Request': '1' };
  const apply = '/api/application';
  const opened = await page.request.post(apply, { headers, data: {} });
  await expect(opened).toBeOK();
  const { draft, id, revision } = await opened.json();
  headers['X-Application-Id'] = id;
  const image = await sharp({ create: { width: 1080, height: 720, channels: 3, background: '#b47159' } }).jpeg().toBuffer();
  async function upload(role) {
    const response = await page.request.post(apply + '/assets?role=' + role, {
      headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: image,
    });
    await expect(response).toBeOK();
    return (await response.json()).id;
  }
  Object.assign(draft.profile, { name: 'Test Printmaker', email: 'private-' + id + '@example.test',
    phone: '505-555-0123', studio: 'Private directions', portrait: { id: await upload('portrait') },
    city: 'Taos', bio: 'Fictional printmaker.' });
  for (let i = 1; i <= 3; i++) draft.works.push({
    ...emptyWork(randomUUID()), title: 'Print ' + i, story: 'A fictional print.', medium: 'Ink',
    price: '75', width: '6', height: '8', units: 'in', availability: 'available', seller: 'artist',
    rights: true, commissionAckVersion: POLICY_VERSION,
    images: [{ id: await upload('work'), alt: 'Sample print', credit: 'Fictional credit' }],
  });
  await expect(await page.request.put(apply, { headers, data: { draft, revision } })).toBeOK();
  await page.goto('/apply');
  await expect(page.getByRole('heading', { name: 'Where can collectors see your art?' })).toBeVisible();
  return id;
}

const next = page => page.getByRole('button', { name: 'Continue', exact: true }).click();
const permission = page => page.getByLabel('I give ArtSouthwest permission to publish these visit details.');
const gallery = page => page.getByRole('combobox', { name: 'Gallery', exact: true });
const preview = page => page.getByRole('region', { name: 'Public visit details' });
async function checkWidths(page) {
  for (const width of [1440, 320, 390]) {
    await page.setViewportSize({ width, height: 840 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
}

test('appointment-only visits keep the address private through artist and curator review', async ({ page }) => {
  const id = await openProfile(page);
  await expect(permission(page)).toHaveCount(0);
  await page.getByLabel('Contact me for a studio appointment').check();
  await expect(page.getByLabel('Public appointment email')).toHaveValue('');
  await expect(page.getByLabel('Public appointment phone')).toHaveValue('');
  await page.getByLabel('I have regular studio hours').check();
  await next(page);
  await expect(permission(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Public studio address')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Public appointment email')).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Public studio address').fill('Private address to clear');
  await page.getByRole('textbox', { name: 'Studio hours', exact: true }).fill('Friday by noon');
  await page.getByLabel('Public appointment phone').fill('505-555-0114');
  await permission(page).check();
  await page.getByLabel('I have regular studio hours').uncheck();
  await expect(permission(page)).not.toBeChecked();
  await expect(page.getByLabel('Public studio address')).toHaveCount(0);
  await page.route('**/api/visit-galleries', route => route.fulfill({ status: 503 }));
  await page.getByLabel('A gallery represents me').check();
  await expect(page.getByRole('button', { name: 'Reload galleries' })).toBeVisible();
  await gallery(page).selectOption('unlisted');
  await page.getByLabel('Gallery name').fill('Fictional Workshop');
  await page.getByLabel('Public gallery address').fill('20 Sample Street, Taos, NM');
  await page.getByLabel('This gallery represents me exclusively').check();
  await checkWidths(page);
  await permission(page).check();
  await next(page);
  await page.getByLabel('At my studio').check();
  await expect(page.getByLabel('At my gallery')).not.toBeChecked();
  await page.getByRole('button', { name: /Print 2/ }).click();
  await page.getByLabel('At my gallery').check();
  await expect(page.getByLabel('Who handles the sale?')).toHaveValue('artist');
  await next(page);
  await expect(preview(page)).toContainText('Studio visits by appointment only');
  await expect(preview(page)).toContainText('505-555-0114');
  await expect(preview(page)).toContainText('Exclusive gallery representation');
  await expect(preview(page)).toContainText('20 Sample Street');
  await expect(preview(page)).not.toContainText(/Private|505-555-0123|private-/);
  await expect(page.locator('.work-summary li')).toHaveText([/View in person · Studio/, /View in person · Gallery/, /No viewing location/]);
  await checkWidths(page);
  await page.getByLabel('I have permission to submit').check();
  await page.getByLabel('I give ArtSouthwest permission to publish my profile').check();
  await page.getByRole('button', { name: 'Submit my work' }).click();
  await expect(page.getByText(/will review it and decide which artists and works to feature/)).toBeVisible();
  await page.goto('/review?application=' + id);
  await page.getByLabel('Review desk password').fill('fictional-review-password-for-browser-test');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(preview(page)).toContainText('505-555-0114');
  await expect(preview(page)).toContainText('Fictional Workshop');
  await expect(preview(page)).not.toContainText(/Private|505-555-0123|private-/);
  await expect(page.locator('.desk-detail article')).toHaveText([/View in person · Studio/, /View in person · Gallery/, /No viewing location/]);
  await checkWidths(page);
});

test('listed galleries and studio visits persist and changed locations clear only affected choices', async ({ page }) => {
  const galleries = [
    { name: 'Fictional Gallery With a Long Name for Mobile Testing', href: '/taos/galleries/first', address: '12 Fictional Lane', hours: 'Tuesdays' },
    { name: 'Another Gallery', href: '/santa-fe/galleries/second', address: '8 Example Street' },
  ];
  await page.route('**/api/visit-galleries', route => route.fulfill({ json: { galleries } }));
  await openProfile(page);
  await page.getByLabel('I have regular studio hours').check();
  await page.getByLabel('Public studio address').fill('1 Public Road, Taos, NM');
  await page.getByRole('textbox', { name: 'Studio hours', exact: true }).fill('Fridays 1–5 p.m.');
  await page.getByLabel('Contact me for a studio appointment').check();
  await page.getByLabel('Public appointment email').fill('visits@example.test');
  await page.getByLabel('A gallery represents me').check();
  await gallery(page).selectOption(galleries[0].href);
  await expect(page.getByText('12 Fictional Lane')).toBeVisible();
  await checkWidths(page);
  await permission(page).check();
  await next(page);
  await page.getByLabel('At my studio').check();
  await page.getByLabel('At my gallery').check();
  await next(page);
  await expect(preview(page)).toContainText('Tuesdays');
  await expect(preview(page)).toContainText('1 Public Road');
  await expect(preview(page)).toContainText('visits@example.test');
  await expect(page.getByText('All changes saved')).toBeVisible();
  await page.reload();
  await expect(preview(page)).toContainText('12 Fictional Lane');
  await page.getByRole('button', { name: 'Edit artist profile' }).click();
  await gallery(page).selectOption(galleries[1].href);
  await expect(permission(page)).not.toBeChecked();
  await permission(page).check();
  await next(page);
  await expect(page.getByLabel('At my studio')).toBeChecked();
  await expect(page.getByLabel('At my gallery')).not.toBeChecked();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByLabel('A gallery represents me').uncheck();
  await page.getByLabel('Contact me for a studio appointment').uncheck();
  await page.getByLabel('I have regular studio hours').uncheck();
  await expect(permission(page)).toHaveCount(0);
  await next(page);
  await expect(page.getByRole('button', { name: 'Add a work' })).toBeVisible();
  await expect(page.getByLabel('At my studio')).toHaveCount(0);
  await expect(page.getByLabel('At my gallery')).toHaveCount(0);
  await expect(page.getByText('All changes saved')).toBeVisible();
  const { draft } = await (await page.request.get('/api/application', { headers: { 'X-Intake-Request': '1' } })).json();
  expect(draft.works[0].viewAt).toEqual([]);
  expect(draft.profile.visit).toMatchObject({ consent: false, address: '', email: '', href: '', gallery: '' });
});
