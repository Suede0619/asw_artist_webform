import { expect, test, devices } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { AGREEMENT, SELLER_VERSION } from '../shared/seller.mjs';

const exampleImage = (width) => sharp({ create: {
  width, height: 720, channels: 3, background: '#bf8572',
} }).jpeg().toBuffer();

async function checkArtistColumns(page, left, right) {
  const original = page.viewportSize();
  for (const width of [1920, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 850 });
    const shell = await page.locator('main > .shell').boundingBox();
    expect(shell.width).toBe(Math.min(width, 1600));
    const [a, b] = await Promise.all([left.boundingBox(), right.boundingBox()]);
    if (width >= 1024) expect(a.x + a.width).toBeLessThan(b.x);
    else expect(a.y + a.height).toBeLessThan(b.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await page.setViewportSize(original);
}

async function latestLink(email) {
  const dir = join(process.env.ASW_BROWSER_DATA, 'dev-mail');
  let link;
  await expect.poll(async () => {
    try {
      for (const file of (await readdir(dir)).filter((name) => name.endsWith('.json'))) {
        const message = JSON.parse(await readFile(join(dir, file)));
        if (message.to === email) link = message.text.match(/http:\/\/127\.0\.0\.1:4187\/resume#[\w-]+/)?.[0] || link;
      }
    } catch { /* The worker may not have written the file yet. */ }
    return Boolean(link);
  }, { timeout: 12_000 }).toBe(true);
  return link;
}

test('the artist and staff pages share the sun beside the name and in the tab', async ({ page, request }) => {
  for (const path of ['/', '/apply?campaign=taos-artists', '/callback', '/privacy', '/resume', '/review']) {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(path);
    await expect(page.locator('link[rel=icon][type="image/svg+xml"]')).toHaveAttribute('href', '/favicon.svg');
    await expect(page.locator('link[rel=icon][href="/favicon.ico"]')).toHaveCount(1);
    await expect(page.locator('.footer-brand .wordmark')).toHaveText('ArtSouthwest');
    if (path === '/') await expect(page.locator('.invitation-brand .wordmark')).toBeVisible();
    for (const name of await page.locator('.wordmark').all()) {
      await expect(name.locator('img')).toHaveAttribute('src', '/favicon.svg');
      expect(await name.evaluate(async element => {
        const [icon, label] = element.children;
        await Promise.all([icon.decode(), document.fonts.ready]);
        const a = icon.getBoundingClientRect(), b = label.getBoundingClientRect();
        return a.width > 0 && a.left >= 0 && a.right < b.left && b.right <= innerWidth &&
          Math.abs(a.top + a.height / 2 - b.top - b.height / 2) < 1;
      })).toBe(true);
    }
  }
  const svg = await request.get('/favicon.svg');
  expect(svg.headers()['content-type']).toContain('image/svg+xml');
  expect(await svg.text()).toContain('class="sun-mark"');
  expect((await request.get('/favicon.ico')).ok()).toBe(true);
});

test('the artist account sun stays beside the name at phone and desktop sizes', async ({ page }) => {
  await page.route('**/apply?campaign=taos-artists', async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace('<body>', '<body data-artist-pilot>');
    await route.fulfill({ response, body });
  });
  await page.goto('/apply?campaign=taos-artists');
  const brand = page.locator('.access-brand .wordmark');
  await expect(brand).toHaveText('ArtSouthwest');
  for (const width of [320, 390, 761, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    expect(await brand.evaluate(async el => {
      const [icon, label] = el.children;
      await Promise.all([icon.decode(), document.fonts.ready]);
      const a = icon.getBoundingClientRect(), b = label.getBoundingClientRect();
      return a.width > 0 && a.width < 2 * b.height && a.right < b.left &&
        b.right <= el.closest('div').getBoundingClientRect().right &&
        Math.abs(a.top + a.height / 2 - b.top - b.height / 2) < 1;
    })).toBe(true);
  }
});

test('the seller dashboard shows each approval once and handles a sale during the waiting period', async ({ page }) => {
  const now = Date.now();
  const works = ['Blue Mesa', 'West Gate', 'Mesa at Noon'].map((title, i) => ({
    id: randomUUID(), title, seller: i === 0 ? 'gallery' : 'artist', galleryName: 'Fictional Gallery',
    availability: 'available', images: [{ id: randomUUID(), alt: title }], price: '1.00',
  }));
  const seller = { acceptedAt: now, orders: [], directSales: [], delistings: [] };
  const application = { id: randomUUID(), reference: 'TEST', artistPilot: true, status: 'submitted', revision: 1,
    email: 'seller@example.test', draft: { works, permissions: { publicUse: true } }, publishedWorks: [], seller };
  const inputs = [];
  await page.route('**/api/application', route => route.fulfill({ json: { ...application, stripe: undefined } }));
  const photo = await exampleImage(720);
  await page.route('**/api/application/assets/*', route => route.fulfill({ body: photo, contentType: 'image/jpeg' }));
  await page.route('**/api/application/seller', route => {
    const input = route.request().postDataJSON();
    inputs.push(input);
    if (input.action === 'agree') {
      seller.agreedAt = now;
      seller.agreement = { terms: AGREEMENT, version: SELLER_VERSION, works: works.map(w => ({ ...w, amount: 100 })) };
      application.status = 'published';
      application.publishedWorks = works.map(w => ({ ...w, amount: 100, catalogUrl: '/works/' + w.id }));
      seller.orders.push({ id: randomUUID(), title: works[2].title, work_id: works[2].id,
        state: 'paid', amount: 100, fee: 20, tax: 8 });
      application.stripe = { state: 'ready', orders: [{ ...seller.orders[0], verified: true, total: 108,
        availability: 'pending', processingFee: 33, transferred: 55, platformNet: 20 }] };
    }
    if (input.action === 'delist') seller.delistings.push({
      work_id: input.workId, requested_at: now, due_at: now + 90 * 86400000,
    });
    if (input.action === 'sold') {
      application.publishedWorks = application.publishedWorks.filter(w => w.id !== input.workId);
      if (input.workId === works[0].id) {
        seller.directSales.push({ title: works[0].title, work_id: input.workId, amount: 100, fee: 20,
          reported_at: now, commission_status: 'below_minimum', commission_total: 20 });
      } else {
        seller.directSales.push({ title: works[1].title, work_id: input.workId, amount: 2500, fee: 500, reported_at: now });
        const group = randomUUID();
        for (const sale of seller.directSales) Object.assign(sale, { commission_status: 'due', commission_total: 520, commission_group: group });
        return route.fulfill({ json: { url: '/apply?manage=1&commission=canceled' } });
      }
    }
    if (input.action === 'commission') {
      return route.fulfill({ json: { url: '/apply?manage=1&commission=returned' } });
    }
    if (input.action === 'status' && inputs.some(call => call.action === 'commission')) {
      for (const sale of seller.directSales) Object.assign(sale, { commission_status: 'paid', paid_at: now });
    }
    return route.fulfill({ json: application });
  });
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto('/apply?manage=1');
  await expect(page.getByRole('group', { name: 'Approved works' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your artwork' })).toHaveCount(0);
  await expect(page.locator('.seller-item')).toHaveCount(3);
  await checkArtistColumns(page, page.locator('#agreement-heading'), page.getByRole('group', { name: 'Approved works' }));
  await expect(page.getByText(/Any gallery fees are separate/)).toBeVisible();
  const accept = page.getByRole('button', { name: 'Accept seller agreement' });
  await accept.click();
  expect(inputs).toHaveLength(0);
  for (const checkbox of await page.getByRole('checkbox').all()) await checkbox.check();
  await accept.click();
  const button = name => page.getByRole('button', { name });
  await expect(button('Delist / Sold · Blue Mesa')).toBeVisible();
  await checkArtistColumns(page, page.locator('#works-heading'), page.locator('#sales-heading'));
  expect(inputs[0]).toMatchObject({ action: 'agree', version: SELLER_VERSION, works: works.map(w => w.id) });
  await expect(button('Report a sold work')).toHaveCount(0);
  await expect(button('Withdraw my submission')).toHaveCount(0);
  await expect(page.getByText(/You can withdraw your submission/)).toHaveCount(0);
  await expect(button('Delist / Sold · Mesa at Noon')).toHaveCount(0);
  await expect(page.getByText('$1.08')).toBeVisible();
  await expect(page.getByText('$0.55 · pending')).toBeVisible();
  await button('Delist / Not sold · Blue Mesa').click();
  await button('Confirm delisting request').click();
  const notice = page.getByText(/Request received/);
  await expect(notice).toBeVisible();
  await expect(button('Delist / Not sold · Blue Mesa')).toHaveCount(0);
  const sold = button('Delist / Sold · Blue Mesa');
  const correction = button('Request a correction');
  const hint = page.getByText(/Tell the review team what needs to change/);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(sold).toHaveCSS('font-weight', '400');
    await expect(correction).toHaveCSS('font-weight', '400');
    const [message, delist, request, help] = await Promise.all(
      [notice, sold, correction, hint].map(element => element.boundingBox()));
    expect(delist.height).toBe(34);
    expect(request.height).toBe(34);
    expect(delist.y - (message.y + message.height)).toBeGreaterThanOrEqual(8);
    expect(help.y - (request.y + request.height)).toBeGreaterThanOrEqual(8);
  }
  await sold.click();
  const price = page.getByLabel('Final artwork price (USD)');
  await price.fill('0.01');
  await expect(button('Report sale')).toBeDisabled();
  await price.fill('1.00');
  await expect(page.getByText(/until commissions reach Stripe/)).toBeVisible();
  await button('Report sale').click();
  await expect(page.getByText(/\$0.20 outstanding/)).toBeVisible();
  expect(inputs.at(-1)).toMatchObject({ action: 'sold', workId: works[0].id, salePrice: '1.00', key: expect.any(String) });
  await button('Delist / Sold · West Gate').click();
  await price.fill('25');
  await expect(button('Report sale and pay $5.20')).toBeVisible();
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await button('Report sale and pay $5.20').click();
  await expect(page.getByText(/You canceled checkout/)).toBeVisible();
  await expect(button('Withdraw my submission')).toHaveCount(0);
  await expect(button('Pay $5.20 with Stripe')).toHaveCount(1);
  const transactions = page.locator('article.sale-transaction');
  await expect(transactions).toHaveCount(works.length);
  for (const work of works) {
    const transaction = transactions.filter({ has: page.locator('h3', { hasText: work.title }) });
    await expect(transaction).toHaveCSS('border-top-style', 'solid');
    await expect(transaction).not.toHaveCSS('border-top-width', '0px');
  }
  await button('Pay $5.20 with Stripe').click();
  await expect(page.getByText(/Paid \$5.20 through Stripe/)).toBeVisible();
  await expect(button('Withdraw my submission')).toBeVisible();
  await expect(button('Pay $5.20 with Stripe')).toHaveCount(0);
  expect(inputs.slice(-4).map(call => call.action)).toEqual(['sold', 'status', 'commission', 'status']);
});

test('desktop invitation and callback make the correct offer and save the request', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/?campaign=taos-artists');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('We’d like to feature your work in our first edition.');
  const prep = page.getByRole('region', { name: 'What to have ready' });
  await expect(prep.getByRole('listitem')).toHaveCount(3);
  await expect(prep).toContainText('Three to five works for sale');
  await expect(prep).toContainText('Artwork photos. Credit the photographer for each work');
  await expect(prep).toContainText('1,080 pixels');
  await expect(prep).toContainText('12 MB');
  await expect(prep).toContainText('52 megapixels');
  await expect(page.getByText('It’s free to submit.')).toBeVisible();
  await expect(page.locator('.invitation')).not.toContainText(/commission|delist|90 days|20%/i);
  await expect(page.getByRole('banner')).toHaveCount(0);
  await expect(page.getByRole('img', { name: /an open blue door/i })).toHaveAttribute('src', '/adobe-door.jpg');
  await expect(page.getByRole('link', { name: 'Privacy and submissions' })).toHaveCount(0);
  await page.screenshot({ path: 'test-results/invitation-desktop.png', fullPage: true });
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.getByRole('link', { name: 'Request a call' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Talk with us');
  await page.getByLabel('Name').fill('Preview Callback Artist');
  await page.getByLabel('Phone number').fill('505 555 0119');
  await page.getByLabel('You may call me about this invitation.').check();
  await page.getByRole('button', { name: 'Request a call' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('We received your request');
  await expect(page.getByText('Thank you. We’ll call you at the number you shared.')).toBeVisible();
  await page.goto('/review');
  await expect(page.getByRole('banner')).toHaveCount(0);
  await page.getByLabel('Review desk password').fill('fictional-review-password-for-browser-test');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Call requests', exact: true }).click();
  const result = page.getByRole('article').filter({ hasText: 'Preview Callback Artist' });
  await expect(result).toBeVisible();
  await result.getByRole('button', { name: 'Mark called' }).click();
  await expect(result.getByText(/completed/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('iPhone-sized flow resumes across browser contexts, validates uploads, and submits three works', async ({ browser }) => {
  const { defaultBrowserType, ...mobileSettings } = devices['iPhone 13'];
  void defaultBrowserType;
  const first = await browser.newContext(mobileSettings);
  const second = await browser.newContext(mobileSettings);
  try {
    const errors = [];
    const page = await first.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    const base = 'http://127.0.0.1:4187';
    const email = 'mobile-' + randomUUID().slice(0, 8) + '@example.test';
    const applyUrl = base + '/apply?campaign=taos-artists';
    await page.goto(base + '/?campaign=taos-artists');
    await page.screenshot({ path: 'test-results/invitation-mobile.png', fullPage: true });
    await page.getByRole('link', { name: 'Manage my submission' }).click();
    await expect(page.getByRole('heading', { name: 'Return to your submission' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Email me a new link' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to the artist invitation' }).click();
    await page.getByRole('link', { name: 'Start my submission' }).click();
    await expect(page).toHaveURL(applyUrl);
    await expect(page.getByRole('heading', { name: 'Artist profile', exact: true })).toBeVisible();
    await page.getByLabel('Email address').fill('artist@example');

    await checkArtistColumns(page, page.getByLabel('Email address'), page.getByLabel('Short artist bio'));
    await page.getByLabel('Artist name').fill('Mobile Test Artist');
    await page.getByLabel('Phone number').fill('(505) 555-0112');
    await page.getByLabel('City or town').fill('Taos');
    await page.getByLabel('Short artist bio').fill('I make test artworks for this fictional submission.');
    const portrait = page.getByLabel('Upload a portrait');
    await portrait.setInputFiles({ name: 'undersize.jpg', mimeType: 'image/jpeg', buffer: await exampleImage(1079) });
    await expect(page.getByRole('alert')).toContainText('1,080 pixels');
    const image = await exampleImage(1080);
    await portrait.setInputFiles({ name: 'test-photo.jpg', mimeType: 'image/jpeg', buffer: image });
    await expect(page.getByRole('img', { name: 'Portrait', exact: true })).toBeVisible();
    await expect(page.getByLabel('Replace portrait')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove portrait' })).toBeVisible();
    await expect(page.locator('.media-section input:not([type=file])')).toHaveCount(0);
    await page.getByText('Optional profile details', { exact: true }).click();
    const website = page.getByLabel('Artist website (optional)');
    await website.fill('artist.example');
    const profilePositions = () => page.locator('[id="profile.website"], [id="profile.contactLink"], [id="profile.studio"]')
      .evaluateAll(controls => controls.map(control => [control.getBoundingClientRect().top + window.scrollY, control.offsetHeight]));
    await page.evaluate(() => document.fonts.ready);
    const beforeWebsiteError = await profilePositions();
    await page.getByRole('button', { name: 'Continue' }).click();
    const websiteError = page.getByText('Enter a full web address for your artist website.');
    await expect(websiteError).toBeVisible();
    await expect(websiteError).toHaveCSS('font-size', '13px');
    expect(await profilePositions()).toEqual(beforeWebsiteError);
    await website.fill('https://artist.example');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'Artwork', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Save and exit' }).click();
    await expect(page.getByText('Your draft is saved. Return in this browser to continue.')).toBeVisible();
    await page.getByRole('link', { name: 'Continue my submission' }).click();
    await expect(page.getByRole('heading', { name: 'Artwork', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.getByLabel('Email address')).toHaveValue('artist@example');
    await expect(page.getByLabel('Short artist bio')).toHaveValue('I make test artworks for this fictional submission.');
    await page.getByLabel('Email address').fill(email);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Manage submission' }).click();
    await page.getByRole('button', { name: 'Email me a verification link' }).click();
    await expect(page.getByText('Check your email for a private link to your submission.')).toBeVisible();

    const resumed = await second.newPage();
    resumed.on('pageerror', (error) => errors.push(error.message));
    const linkDirectory = join(process.env.ASW_BROWSER_DATA, 'dev-mail');
    await resumed.goto(await latestLink(email));
    await resumed.getByRole('button', { name: 'Open my submission' }).click();
    await expect(resumed.getByRole('heading', { name: 'Artwork', exact: true })).toBeVisible();
    await resumed.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(resumed.getByLabel('Artist name')).toHaveValue('Mobile Test Artist');
    await expect(resumed.getByRole('img', { name: 'Portrait', exact: true })).toBeVisible();
    await expect(resumed.locator('.media-section input:not([type=file])')).toHaveCount(0);
    await resumed.getByRole('button', { name: 'Continue' }).click();
    await expect(resumed.getByRole('heading', { name: 'Artwork', exact: true })).toBeVisible();

    for (let i = 1; i <= 3; i++) {
      await resumed.getByRole('button', { name: 'Add a work' }).click();
      const work = resumed.locator('.work-body');
      await expect(work.getByLabel('Title')).toBeFocused();
      await work.getByLabel('Title').fill('Fictional work ' + i);
      await work.getByLabel('About this work').fill('A fictional work for the test.');
      if (i === 1) {
        const workPositions = () => work.locator('input, select, textarea')
          .evaluateAll(controls => controls.map(control => [control.getBoundingClientRect().top + window.scrollY, control.offsetHeight]));
        const phone = resumed.viewportSize();
        const desktop = { width: 1180, height: 850 };
        const beforeWorkErrors = await workPositions();
        await resumed.setViewportSize(desktop);
        const beforeDesktopErrors = await workPositions();
        await resumed.setViewportSize(phone);
        await resumed.getByRole('button', { name: 'Continue' }).click();
        const heightError = work.getByText('Enter a positive height.');
        await expect(heightError).toBeVisible();
        expect(await workPositions()).toEqual(beforeWorkErrors);
        const heightBox = await work.getByLabel('Height').boundingBox();
        expect((await heightError.boundingBox()).y).toBeGreaterThan(heightBox.y + heightBox.height);
        await resumed.setViewportSize(desktop);
        expect(await workPositions()).toEqual(beforeDesktopErrors);
        await resumed.setViewportSize(phone);
      }
      await work.getByLabel('Medium or materials').fill('Oil on paper');
      if (i === 1) {
        const categories = work.locator('.work-categories summary');
        await categories.click();
        await work.getByLabel('Landscape', { exact: true }).check();
        await work.getByLabel('Abstraction', { exact: true }).check();
        await expect(categories).toHaveText('Landscape, Abstraction');
        await categories.click();
        const tags = work.getByRole('combobox', { name: 'Tags (optional)' });
        await tags.fill('wat');
        await work.getByRole('option', { name: 'watercolor' }).click();
        await work.getByRole('button', { name: 'Remove tag watercolor' }).click();
        await tags.fill('oi');
        await tags.press('ArrowDown');
        await tags.press('Enter');
        await tags.fill('Blue Dusk');
        await tags.press('Enter');
        await expect(work.getByRole('button', { name: 'Remove tag oil' })).toBeVisible();
        await expect(work.getByRole('button', { name: 'Remove tag blue dusk' })).toBeVisible();
      }
      await work.getByLabel('Height').fill('10');
      await work.getByLabel('Width').fill('12');
      const units = work.getByLabel('Units');
      if (i === 1) {
        for (const select of [units, work.getByLabel('Available for sale')]) {
          await select.evaluate(element => element.scrollIntoView({ block: 'center' }));
          await select.press('Space');
          await expect.poll(() => select.evaluate(element => element.matches(':open'))).toBe(true);
          const control = await select.boundingBox();
          const firstOption = await select.locator('option').first().boundingBox();
          expect(firstOption.y).toBeGreaterThanOrEqual(control.y + control.height);
          expect(Math.abs(firstOption.x - control.x)).toBeLessThanOrEqual(2);
          await select.press('Escape');
          await expect.poll(() => select.evaluate(element => element.matches(':open'))).toBe(false);
        }
      }
      await units.selectOption('in');
      await work.getByLabel('Retail price (USD)').fill('125.00');
      await work.getByLabel('Available for sale').selectOption('available');
      await work.getByLabel('Who handles the sale?').selectOption('artist');
      const terms = work.getByRole('region', { name: 'Listing terms for this work' });
      await expect(terms).toContainText('20% commission if this work sells while listed');
      await expect(terms).toContainText('even if you find the buyer yourself');
      await expect(terms).toContainText('90 days from the day ArtSouthwest receives your request');
      await expect(terms).toContainText('Gallery fees are separate');
      await expect(terms).toContainText('80% of the artwork price plus tax collected at checkout, less processing fees');
      const read = terms.getByRole('checkbox');
      await expect(read).not.toBeChecked();
      await read.check();
      if (i === 3) {
        await work.getByLabel('Who handles the sale?').selectOption('gallery');
        await work.getByLabel('Representing gallery').fill('Fictional Gallery');
        await expect(read).not.toBeChecked();
      }
      await work.getByLabel('Upload a photo of this work').setInputFiles({ name: 'work.jpg', mimeType: 'image/jpeg', buffer: image });
      await work.getByLabel('Photo 1 credit').fill('Fictional credit');
      await work.getByLabel('I can share this work and its photos for review.').check();
    }
    await resumed.getByRole('button', { name: 'Continue' }).click();
    const acknowledgment = resumed.getByLabel('I’ve read the commission and delisting terms for this work.');
    await expect(acknowledgment).toBeFocused();
    await acknowledgment.check();
    await resumed.getByRole('button', { name: 'Continue' }).click();
    await expect(resumed.getByRole('heading', { name: 'Review', exact: true })).toBeVisible();
    await resumed.getByLabel('I have permission to submit these artworks and their photos.').check();
    await expect(resumed.getByText(/commission on completed artwork sales/)).toHaveCount(0);
    await expect(resumed.locator('a[href="/privacy"]')).toHaveCount(0);
    await checkArtistColumns(resumed, resumed.getByRole('button', { name: 'Edit artwork' }),
      resumed.getByRole('group', { name: 'Permissions' }));
    const submit = resumed.getByRole('button', { name: 'Submit my work' });
    await submit.click();
    await expect(resumed.getByText('The artist’s permission is required to publish the profile and artwork.')).toBeVisible();
    await resumed.getByLabel(/I give ArtSouthwest permission/).check();
    // Other test portfolios may have sent alerts to the same local curator mailbox.
    const [submission] = await Promise.all([
      resumed.waitForRequest('**/api/application/submit'),
      submit.click(),
    ]);
    const applicationId = await submission.headerValue('x-application-id');
    expect(applicationId).toBeTruthy();
    await expect(resumed.getByRole('heading', { level: 1 })).toHaveText('We received your work');
    await expect(resumed.getByText(/will review it and decide which artists and works to feature/)).toBeVisible();
    const summary = resumed.locator('.summary-list').first();
    await expect(summary.locator('dt')).toHaveText(['Artist', 'Reference', 'Status']);
    await expect(summary.locator('dd').first()).toHaveText('Mobile Test Artist');
    await resumed.goto(base + '/?campaign=taos-artists');
    await resumed.getByRole('link', { name: 'Manage my submission' }).click();
    await expect(resumed.getByRole('heading', { level: 1 })).toHaveText('We received your work');
    await resumed.getByRole('button', { name: 'Request a correction' }).click();
    await resumed.getByLabel('What needs to change?').fill('Please review the catalogue credit.');
    await resumed.getByRole('button', { name: 'Send correction request' }).click();
    await expect(resumed.getByRole('status').filter({ hasText: 'We received your correction request.' })).toBeVisible();
    await resumed.getByRole('button', { name: 'Report a sold work' }).click();
    await expect(resumed.getByLabel('Which work sold?')).toBeVisible();
    await resumed.getByRole('button', { name: 'Cancel' }).click();
    await resumed.getByRole('button', { name: 'Save a private link' }).click();
    await expect(resumed.getByLabel('Private submission link')).toHaveValue(/\/resume#/);
    await expect(resumed.getByRole('button', { name: 'Copy private link' })).toBeVisible();
    const savedSubmissionLink = await resumed.getByLabel('Private submission link').inputValue();
    const newDevice = await browser.newContext(mobileSettings);
    try {
      const recovered = await newDevice.newPage();
      await recovered.goto(savedSubmissionLink);
      await recovered.getByRole('button', { name: 'Open my submission' }).click();
      await expect(recovered.getByRole('heading', { level: 1 })).toHaveText('We received your work');
    } finally {
      await newDevice.close();
    }
    const noOverflow = await resumed.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(noOverflow).toBe(true);
    expect(errors).toEqual([]);
    await expect.poll(async () => {
      for (const file of (await readdir(linkDirectory)).filter((name) => name.endsWith('.json'))) {
        const message = JSON.parse(await readFile(join(linkDirectory, file)));
        if (message.to === email && message.subject.includes('received')) return true;
      }
      return false;
    }, { timeout: 12_000 }).toBe(true);
    let reviewUrl;
    await expect.poll(async () => {
      for (const file of (await readdir(linkDirectory)).filter((name) => name.endsWith('.json'))) {
        const message = JSON.parse(await readFile(join(linkDirectory, file)));
        if (message.to === 'curator@example.test') {
          const url = message.text.match(/http:\/\/127\.0\.0\.1:4187\/review\?application=[\w-]+/)?.[0];
          if (url && new URL(url).searchParams.get('application') === applicationId) reviewUrl = url;
        }
      }
      return Boolean(reviewUrl);
    }, { timeout: 12_000 }).toBe(true);
    const curator = await second.newPage();
    await curator.goto(reviewUrl);
    await expect(curator.getByText('Mobile Test Artist', { exact: true })).toHaveCount(0);
    await curator.getByLabel('Review desk password').fill('fictional-review-password-for-browser-test');
    await curator.getByRole('button', { name: 'Sign in' }).click();
    await expect(curator.getByRole('heading', { name: 'Mobile Test Artist', exact: true })).toBeVisible();
    const portraitPreview = curator.locator('.staff-photos figure').filter({ has: curator.getByAltText('Artist portrait') });
    await expect(portraitPreview).toBeVisible();
    await expect(portraitPreview.locator('figcaption')).toHaveCount(0);
    await expect(curator.getByText('Portrait approved for review')).toHaveCount(0);
    const queue = await second.newPage();
    await queue.goto(base + '/review');
    const row = queue.getByRole('article').filter({ hasText: 'Mobile Test Artist' });
    const thumbnail = row.locator('img');
    await expect(thumbnail).toHaveAttribute('src', await portraitPreview.locator('img').getAttribute('src'));
    await thumbnail.scrollIntoViewIfNeeded();
    await expect.poll(() => thumbnail.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
    for (const width of [320, 390, 1440]) {
      await queue.setViewportSize({ width, height: 840 });
      const image = await thumbnail.boundingBox();
      const title = await row.getByRole('heading').boundingBox();
      expect(image.x + image.width).toBeLessThan(title.x);
      expect(await row.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    }
    await queue.close();
    await expect(curator.locator('.staff-photos figcaption')).toHaveCount(0);
    const credits = curator.locator('dt').filter({hasText:'Artwork photo credits'}).locator('+ dd li');
    await expect(credits).toHaveCount(3);
    await expect(credits).toHaveText(Array(3).fill(/Photo 1 · Fictional credit$/));
    await curator.getByLabel('Decision note').fill('Fictional artwork clearance checked.');
    await curator.getByLabel(/I verified permissions/).check();
    await curator.getByRole('button', { name: 'Approve and publish' }).click();
    await expect(curator.getByText(/Catalog visible/)).toBeVisible();
    const publication = curator.getByRole('status').filter({ hasText: 'Published' });
    await expect(publication).toBeVisible();
    await expect(publication.getByRole('link', { name: 'View artist gallery' })).toHaveAttribute('href', /\/artists\/artist-/);
  } finally {
    await first.close();
    await second.close();
  }
});
