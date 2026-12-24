import { expect, test, devices } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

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
    await page.getByRole('button', { name: 'Email me a private link' }).click();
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
      await work.getByLabel('Units').selectOption('in');
      await work.getByLabel('Retail price (USD)').fill('125.00');
      await work.getByLabel('Available for sale').selectOption('available');
      await work.getByLabel('Who handles the sale?').selectOption('artist');
      const terms = work.getByRole('region', { name: 'Listing terms for this work' });
      await expect(terms).toContainText('20% commission if this work sells while listed');
      await expect(terms).toContainText('even if you find the buyer yourself');
      await expect(terms).toContainText('90 days from the day ArtSouthwest receives your request');
      await expect(terms).toContainText('Gallery fees are separate');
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
  } finally {
    await first.close();
    await second.close();
  }
});
