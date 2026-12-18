import { test,expect } from '@playwright/test';

test('staff can review aggregate patron activity and filter shared works at all widths',async({page})=>{
  let count=2;
  await page.route('**/api/review',route=>route.fulfill({json:{
    applications:[],callbacks:[],notifications:[],metrics:{},patronsEnabled:true,editorialEnabled:true,
  }}));
  await page.route('**/api/review/patrons',route=>route.fulfill({json:{
    planning:{accountsWithSaves:5,datedItineraries:1,eventBookmarks:count},
    collection:{private:1,public:1,sale:1},offers:{open:2},sandboxOrders:{paid:1,expired:0,reserved:0},
    works:[{title:'Red clay',artist:'Example artist',visibility:'public'},{title:'Yellow sun',medium:'Paper',visibility:'sale'}],
    catalogOrigin:'https://example.test',signInAvailable:true,
  }}));
  await page.goto('/review?section=patrons');
  const desk=page.locator('.patron-desk');
  await expect(page.locator('.desk-bar [aria-current]')).toHaveText('Patrons');
  await expect(desk.getByRole('heading',{name:'Patron activity'})).toBeVisible();
  await expect(desk.getByRole('link',{name:'Lineup'})).toHaveAttribute('href','https://example.test/discover?tab=lineup');
  for(const [name,hash] of [['Saved','saved'],['My Itineraries','itineraries'],['My Collection','collection'],['Account','account']]){
    await expect(desk.getByRole('link',{name,exact:true})).toHaveAttribute('href','https://example.test/saved#'+hash);
  }
  for(const width of [1920,1600,1280,820,768,390,320]){
    await page.setViewportSize({width,height:960});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect((await page.locator('main .shell').boundingBox()).width).toBe(Math.min(width,1600));
  }
  await desk.getByLabel('Visibility').selectOption('sale');
  await expect(desk.getByText('Yellow sun')).toBeVisible();
  await expect(desk.getByText('Red clay')).toHaveCount(0);
  count=3;
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(desk.getByText('Calendar bookmarks').locator('..').locator('dd')).toHaveText('3');
  await page.getByRole('button',{name:'Submissions'}).click();
  await expect(page.getByLabel('Submission status')).toBeVisible();
  await expect(page).toHaveURL(/\/review$/);
});
