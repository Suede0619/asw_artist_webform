import { expect, test } from '@playwright/test';
import { emptyDraft } from '../shared/intake.mjs';

const id = '87878787-abcd-4876-8777-789012345678';

test('resuming an invalid optional link opens its panel and focuses the correction', async ({ page }) => {
  const draft = emptyDraft();
  Object.assign(draft.profile, { name: 'Test Artist', phone: '505-555-0134', city: 'Taos',
    bio: 'A fictional profile.', website: 'example.test', contactLink: 'contact.example.test' });
  await page.route('**/api/application', route => route.fulfill({ json: { id, draft, revision: 1, status: 'draft' } }));
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/apply');
  const advance = page.getByRole('button', { name: 'Continue', exact: true });
  for (const label of ['Artist website', 'Public inquiry link']) {
    const input = page.getByLabel(label);
    await expect(input).toBeHidden();
    await advance.press('Enter');
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(input).toHaveAccessibleDescription(/Enter a full web address/);
    await input.fill('https://example.test/');
    await page.getByText('Optional profile details', { exact: true }).press('Space');
  }
});

test('a late submission response cannot change the reviewer’s new section', async ({ page }) => {
  const item = { id, name: 'Test Artist', status: 'submitted', work_count: 0 };
  await page.route('**/api/review', route => route.fulfill({ json: {
    applications: [item], callbacks: [], notifications: [], metrics: {},
  } }));
  const { promise, resolve } = Promise.withResolvers();
  await page.route('**/api/review/applications/*', async route => {
    await promise;
    await route.fulfill({ json: { ...item, draft: emptyDraft(), history: [], reports: [] } });
  });
  await page.goto('/review');
  const requested = page.waitForRequest('**/api/review/applications/*');
  await page.getByRole('button', { name: 'Open Test Artist' }).press('Enter');
  await requested;
  const calls = page.getByRole('button', { name: 'Call requests', exact: true });
  await calls.press('Space');
  await expect(calls).toHaveAttribute('aria-current', 'page');
  const completed = page.waitForEvent('requestfinished', req => req.url().endsWith('/applications/' + id));
  resolve();
  await completed;
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(page).toHaveURL(/\/review\?section=callbacks$/);
  await expect(calls).toBeFocused();
  await page.getByRole('button', { name: 'Submissions', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open Test Artist' })).toBeEnabled();
});

test('a late refresh after sign-out cannot reopen a private review or restore its link', async ({ page }) => {
  const dashboard = { applications: [], callbacks: [], notifications: [], metrics: {} };
  const profile = emptyDraft();
  profile.profile.name = 'Private Test Artist';
  await page.route('**/api/review', route => route.fulfill({ json: dashboard }));
  await page.route('**/api/review/applications/*', route => route.fulfill({ json: {
    id, draft: profile, history: [], reports: [], status: 'submitted',
  } }));
  await page.route('**/api/review/logout', route => route.fulfill({ status: 204 }));
  await page.route('**/api/review/login', route => route.fulfill({ json: {} }));
  await page.goto('/review?application=' + id);
  await expect(page.locator('.desk-detail')).toContainText('Private Test Artist');
  const { promise, resolve } = Promise.withResolvers();
  await page.route('**/api/review', async route => {
    await promise;
    await route.fulfill({ json: dashboard });
  }, { times: 1 });
  const requested = page.waitForRequest('**/api/review');
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await requested;
  await page.getByRole('button', { name: 'Sign out' }).click();
  const password = page.getByLabel('Review desk password');
  await expect(password).toBeVisible();
  const completed = page.waitForEvent('requestfinished', req => req.url().endsWith('/api/review'));
  resolve();
  await completed;
  await expect(page).toHaveURL(/\/review$/);
  await password.fill('fictional test value');
  await password.press('Enter');
  await expect(page.getByRole('searchbox')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('Private Test Artist');
});
