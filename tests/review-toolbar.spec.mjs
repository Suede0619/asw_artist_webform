import { expect, test } from '@playwright/test';

test('review toolbar keeps one current section and supports pointer and keyboard actions', async ({ page }) => {
  const dashboard = { applications: [], callbacks: [], notifications: [], metrics: {}, editorialEnabled: true };
  await page.route('**/api/review', route => route.fulfill({ json: dashboard }));
  await page.route('**/api/review/editorial', route => route.fulfill({ json: { records: [], jobs: [] } }));
  await page.route('**/api/review/logout', route => route.fulfill({ status: 204 }));
  await page.goto('/review');
  const bar = page.locator('.desk-bar');
  const button = name => bar.getByRole('button', { name, exact: true });
  const current = bar.locator('[aria-current="page"]');
  await expect(current).toHaveText('Submissions');
  await expect(bar.getByRole('button')).toHaveCount(7);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await bar.getByRole('button').evaluateAll(items => items.every(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && box.height >= 24 && box.height <= 44 &&
        el.scrollWidth <= el.clientWidth && getComputedStyle(el).borderRadius === '0px';
    }))).toBe(true);
  }
  const calls = button('Call requests');
  const appearance = el => el.evaluate(node => {
    const style = getComputedStyle(node);
    node.getAnimations().forEach(animation => animation.finish());
    return [style.color, style.backgroundColor, style.borderColor, style.boxShadow, style.transform];
  });
  const idle = await appearance(calls);
  expect(await appearance(current)).not.toEqual(idle);
  await calls.hover();
  const hovered = await appearance(calls);
  expect(hovered).not.toEqual(idle);
  await page.mouse.down();
  expect(await appearance(calls)).not.toEqual(hovered);
  await page.mouse.up();
  await expect(current).toHaveText('Call requests');
  await page.keyboard.press('Tab');
  await expect(button('Email queue')).toBeFocused();
  await expect(button('Email queue')).not.toHaveCSS('outline-style', 'none');
  await page.keyboard.press('Enter');
  await expect(current).toHaveText('Email queue');
  await button('Editorial').click();
  await expect(current).toHaveText('Editorial');
  await button('Submissions').click();
  const refreshed = page.waitForResponse('**/api/review');
  await button('Refresh').click();
  await refreshed;
  await expect(current).toHaveText('Submissions');
  await button('Sign out').click();
  await expect(page.getByLabel('Review desk password')).toBeVisible();
});
