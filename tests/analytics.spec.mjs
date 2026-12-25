import { test, expect } from '@playwright/test';

async function checkTabs(page, labels) {
  const desk=page.locator('.analytics');
  await expect(desk.locator('.an-stats').first()).toBeVisible();
  for (const width of [1440,390,320]) {
    await page.setViewportSize({width,height:860});
    for (const name of labels) {
      const tab=desk.getByRole('button',{name,exact:true});
      await tab.click();
      await expect(tab).toHaveAttribute('aria-current','page');
      await expect(desk.locator('.an-block').first()).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    }
  }
}

test('owner dashboard loads with real records and narrow screens keep tables inside their panels',async ({page})=>{
  await page.goto('/review?section=analytics');
  const password=page.getByLabel('Review desk password');
  await password.fill('fictional-review-password-for-browser-test');
  await password.press('Enter');
  await checkTabs(page,['Overview','Audience','Engagement','Listings','Routes','People & publishing','Sales & inquiries']);
  const response=page.waitForResponse('**/api/review/analytics?days=7');
  await page.getByRole('button',{name:'7 days',exact:true}).click();
  expect((await response).ok()).toBe(true);
  await page.getByRole('button',{name:'Sign out'}).click();
  await expect(page.locator('.analytics')).toHaveCount(0);
});

test('an unpublished artist has a private overview and cannot see staff metrics', async ({page})=>{
  const draft=await page.request.post('/api/application',{headers:{'X-Intake-Request':'1'},data:{}});
  expect(draft.ok()).toBe(true);
  await page.goto('/apply?manage=1');
  await page.getByRole('link',{name:'My analytics'}).click();
  await checkTabs(page,['Overview','Audience','Engagement','Profile & works','Sales & inquiries']);
  await expect(page.locator('.an-tabs')).not.toContainText('People & publishing');
  await page.getByRole('link',{name:/Manage my submission/}).click();
  await expect(page.getByRole('link',{name:'My analytics'})).toBeVisible();
});
