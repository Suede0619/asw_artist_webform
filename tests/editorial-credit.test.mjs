import assert from 'node:assert/strict';
import test from 'node:test';
import { sourceEvents } from '../server/editorial-sources.mjs';
import { venueListing } from '../server/editorial-venues.mjs';
import sources from '../server/editorial/sources.json' with { type:'json' };
import programs from '../server/editorial/event-images.json' with { type:'json' };

const now=new Date('2026-12-24T13:00:00Z');
const input={url:'https://example.org/events/',city:'taos',venue:'Gallery',timeZone:'America/Denver'};
function read(image) {
  const item={'@type':'Event',name:'Show',description:'A show at the gallery.',url:'/events/show/',
    author:{name:'Event author'},startDate:'2026-12-24T11:00',endDate:'2026-12-24T12:00',image};
  return sourceEvents(JSON.stringify([item]),input,now)[0];
}

test('JSON-LD keeps attribution on the chosen image and distinguishes authors from copyright holders',()=>{
  const row=read([{contentUrl:'/one.jpg',creator:{name:'A. Artist'},copyrightHolder:[{name:'Studio'}],
    creditLine:'<i>Courtesy of Gallery &amp; Co.</i>'},{url:'/two.jpg',author:'Other'}]);
  assert.equal(row.photo,'https://example.org/one.jpg');
  assert.equal(row.imageCredit,'Courtesy of Gallery & Co. · © Studio · Creator: A. Artist');
  assert.equal(read({url:'/one.jpg',author:{name:'An Author'}}).imageCredit,'Author: An Author');
  assert.equal(read({url:'/one.jpg',creditText:'&copy; Gallery'}).imageCredit,'© Gallery');
  assert.equal(read({url:'/one.jpg',caption:'A gallery view',name:'A title'}).imageCredit,'');
  assert.equal(read({url:'/one.jpg',caption:'Photos 3–7: Courtesy of a different photographer.'}).imageCredit,'');
  assert.equal(read({url:'https://elsewhere.example/photo.jpg',photographer:'Other'}).imageCredit,undefined);
});

const tca=sources.find(s=>s.adapter==='taos-center');
const page='https://tcataos.org/events/movies-on-the-big-screen-behemoth/';
const originalUrl=programs[page].originalUrl;
function show(url=originalUrl,source=page) {
  const body='<article class="tca-card" data-day="2026-12-24"><figure><img src="'+url+'" alt="A descriptive title">'+
    '<figcaption>Photo by A. Camera</figcaption></figure><figure><img src="/other.jpg">'+
    '<figcaption>Photo by Another</figcaption></figure><h3 class="tca-card__title"><a href="'+source+'">Behemoth!</a></h3>'+
    '<p class="tca-card__venue">TCA Theater</p><span class="tca-slot__time">12:00 PM</span></article>';
  const [row]=sourceEvents(body,tca,now);
  return venueListing(tca,row.info,now,'',[row]).metadata;
}

test('new bylines supplement only the exact reviewed program image and unmatched listings stay text only',()=>{
  const matched=show();
  assert.equal(matched.imageCredit,'Photo by A. Camera · '+programs[page].imageCredit);
  assert.deepEqual(Object.keys(matched).sort(),['feed','image','imageAlt','imageCredit','imageSource']);
  assert.equal(show('/replacement.jpg').imageCredit,programs[page].imageCredit);
  assert.deepEqual(show(originalUrl,'https://tcataos.org/events/other/'),{feed:tca.url,image:'',imageAlt:''});
});

test('every approved event image has an original, a source and an explicit attribution type',()=>{
  const shared=new Map();
  for (const entry of Object.values(programs)) {
    assert.match(entry.image,/^\/assets\/event-[a-z0-9-]+-[a-f0-9]{12}\.webp$/);
    assert.ok(entry.imageAlt.trim());
    assert.match(entry.originalUrl,/^https:\/\//);
    assert.match(entry.imageSource,/^https:\/\//);
    assert.ok(entry.imageCredit.trim());
    assert.ok(['photographer','copyright','courtesy','source'].includes(entry.imageStatus));
    if (entry.imageStatus==='photographer') assert.ok(entry.imageCredit.includes(entry.imagePhotographer));
    if (entry.imageStatus==='copyright') assert.ok(entry.imageCredit.includes(entry.imageCopyrightHolder));
    if (shared.has(entry.image)) assert.equal(entry.imageCredit,shared.get(entry.image));
    shared.set(entry.image,entry.imageCredit);
  }
});
