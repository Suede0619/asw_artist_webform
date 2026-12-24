import { expect, test } from '@playwright/test';

test('editorial queue separates public submissions, trusted calendars and past dates',async({page})=>{
  const staff={applications:[],callbacks:[],notifications:[],metrics:{},editorialEnabled:true};
  const draft={city:'taos',title:'Evening opening',venue:'Example studio',address:'42 Example Street',kind:'opening',
    startDate:'2027-04-03',endDate:'2027-04-03',startTime:'15:00',endTime:'17:00',summary:'See the new paintings.',
    imageAlt:'Paintings in the studio',imageRights:true,admission:'Free',source:'https://example.test/opening'};
  const publicItem={id:'test-pending',revision:1,state:'pending',category:'calendar',image_id:'private-photo',draft};
  const feedItem={id:'test-trusted',revision:1,state:'approved',category:'calendar',approved:{...draft,city:'santa-fe'},
    draft:{...draft,city:'santa-fe',title:'Gallery show',feed:'https://example.test/calendar',image:'/assets/event-gallery.webp'}};
  const archivedItem={...publicItem,id:'test-archived',state:'withdrawn',draft:{...draft,title:'Past show',startDate:'2027-03-01',endDate:'2027-03-01'}};
  const api={now:'2027-04-01T11:40',catalogOrigin:'https://catalog.example.test',jobs:[]};
  const decisions=[];
  const button=name=>page.getByRole('button',{name,exact:true});
  const filter=label=>page.locator('.ed-filters').getByRole(label==='Search listings'?'searchbox':'combobox',{name:label,exact:true});
  await page.route('**/api/review',route=>route.fulfill({json:staff}));
  await page.route('**/api/review/editorial',route=>route.fulfill({json:{...api,records:[publicItem,feedItem],page:1,hasMore:true}}));
  await page.route('**/api/review/editorial?page=2',route=>route.fulfill({json:{...api,records:[archivedItem],page:2,hasMore:false}}));
  await page.route('**/api/review/editorial/refresh',route=>route.fulfill({json:{scanned:4,published:1,removed:0,sourcesNeedingAttention:['https://example.test/calendar'],sourceIssues:{'https://example.test/calendar':'No calendar entries recognized'}}}));
  await page.route('**/api/review/editorial/media/*',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="350" height="350"/>'}));
  await page.route('https://catalog.example.test/**',route=>route.abort());
  await page.route('**/api/review/editorial/records/*',route=>{
    const decision=route.request().postDataJSON();
    decisions.push(decision);
    publicItem.state='declined';
    return route.fulfill({json:publicItem});
  });
  await page.goto('/review?section=editorial');
  await expect(page.locator('.ed-record')).toHaveCount(3);
  await expect(page.getByRole('link',{name:'Submit an event'})).toHaveAttribute('href','https://catalog.example.test/submit-event?city=taos');
  await button('Check calendar sources').click();
  await expect(page.locator('.ed-sources')).toContainText('4 checked · 1 published');
  await page.getByText('1 source needs attention').click();
  await expect(page.locator('.ed-sources li')).toContainText('No calendar entries recognized');
  await filter('Dates').selectOption('archive');
  await expect(page.locator('.ed-record h3')).toHaveText(['Past show']);
  await button('Clear filters').click();
  await filter('Source').selectOption('Trusted calendar');
  await filter('Status').selectOption('approved');
  await filter('City').selectOption('santa-fe');
  await filter('Dates').selectOption('upcoming');
  await expect(page.locator('.ed-record h3')).toHaveText(['Gallery show']);
  await button('Open Gallery show').click();
  await expect(page.getByRole('link',{name:'Public listing'})).toHaveAttribute('href','https://catalog.example.test/santa-fe/whats-on/test-trusted');
  await expect(page.locator('.ed-preview img')).toHaveAttribute('src','https://catalog.example.test/assets/event-gallery.webp');
  await button('Clear filters').click();
  await filter('Search listings').fill('evening');
  await expect(page.locator('.ed-record h3')).toHaveText(['Evening opening']);
  await button('Open Evening opening').click();
  await expect(button('Approve and publish')).toBeDisabled();
  await page.getByText('Edit event details').click();
  await page.getByLabel('Admission',{exact:true}).fill('$12');
  await button('Refresh').click();
  await expect(page.locator('.ed-preview')).toContainText('$12');
  await page.getByLabel('I checked the information').check();
  await expect(button('Approve and publish')).toBeEnabled();
  for(const width of [1600,1024,768,390,320]){
    await page.setViewportSize({width,height:950});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    await expect(page.locator('.ed-queue'))[width<=1000?'toBeHidden':'toBeVisible']();
  }
  await button('Decline').click();
  expect(decisions).toHaveLength(0);
  await button('Cancel').click();
  await button('Decline').click();
  await button('Confirm decline').click();
  await expect(page.locator('.editorial-review header')).toContainText('Declined');
  expect(decisions).toHaveLength(1);
  expect(decisions[0].action).toBe('decline');
  await button('Back to review queue').click();
  await expect(page.locator('.ed-queue')).toBeVisible();

  feedItem.state='pending';
  feedItem.revision++;
  feedItem.draft.image='';
  feedItem.draft.imageAlt='';
  await page.setViewportSize({width:1250,height:860});
  await button('Clear filters').click();
  await button('Refresh').click();
  await button('Open Gallery show').click();
  await expect(page.locator('.ed-preview img')).toHaveCount(0);
  await expect(page.getByText(/This listing can run without a photo/)).toBeVisible();
  await expect(button('Approve and publish')).toBeDisabled();
  await page.getByLabel('I checked the information').check();
  await button('Approve and publish').click();
  await expect.poll(()=>decisions.length).toBe(2);
  expect(decisions[1].action).toBe('approve');
  expect(decisions[1].schedule).not.toHaveProperty('imageAlt');
  expect(decisions[1].schedule).not.toHaveProperty('imageCredit');
});
