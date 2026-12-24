import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { createStore } from '../server/store.mjs';
import { illustrations, recordUpload, updateSuppliedCredit, embeddedCredit, syncCatalogCredits } from '../server/photo-credits.mjs';
import programs from '../server/editorial/event-images.json' with {type:'json'};

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(),'asw-credit-'));
  const db = createStore({dataDir});
  t.after(async()=>{await db.close(); await rm(dataDir,{recursive:true,force:true});});
  return {db,dataDir};
}

test('credit tags and supplied attributions stay separate and uncredited uploads retain their source',async t=>{
  const {db} = await fixture(t);
  const image = await sharp({create:{width:50,height:50,channels:3,background:'#fff'}})
    .withExif({IFD0:{Artist:'Example Studio',Copyright:'Rights holder',Model:'Private camera ID'}}).jpeg().toBuffer();
  const embedded = await embeddedCredit(image);
  assert.equal(embedded,'Example Studio · Rights holder');
  const read = db.prepare('SELECT * FROM photo_credits WHERE kind=?');
  await recordUpload(db,{kind:'calendar',id:'first',embedded,credit:'Image source: example.org',source:'https://example.org/a.jpg'});
  assert.equal((await read.get('calendar')).credit,embedded);
  await updateSuppliedCredit(db,'calendar','first','Artist-supplied credit');
  await updateSuppliedCredit(db,'calendar','first','');
  const record=await read.get('calendar');
  assert.equal(record.credit,'Artist-supplied credit');
  assert.equal(record.embedded,embedded);
  assert.equal(record.photographer,null);
  await recordUpload(db,{kind:'collection',id:'second'});
  assert.equal((await read.get('collection')).status,'source');
  await assert.rejects(db.prepare("UPDATE photo_credits SET credit=' '").run());
});

test('catalog import is repeatable, preserves license data and rejects missing event credits',async t=>{
  const {db,dataDir} = await fixture(t);
  const file=join(dataDir,'photo-credits.json');
  const item=Object.values(programs).find(p=>p.imagePhotographer);
  const venue={image:'/assets/a.webp',credit:'Example',kind:'landmark',status:'photographer',photographer:'Example',license:'CC BY-SA 4.0'};
  await writeFile(file,JSON.stringify({photoCredits:[venue],events:[item.image]}));
  for(let i=0;i<2;i++)assert.equal(await syncCatalogCredits(db,dataDir),2+illustrations.length);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM photo_credits').get()).n,2+illustrations.length);
  assert.equal((await db.prepare("SELECT license FROM photo_credits WHERE kind='landmark'").get()).license,venue.license);
  assert.equal((await db.prepare("SELECT photographer FROM photo_credits WHERE kind='event'").get()).photographer,item.imagePhotographer);
  await writeFile(file,JSON.stringify({photoCredits:[],events:['/assets/event-missing.webp']}));
  await assert.rejects(syncCatalogCredits(db,dataDir),/Missing event image credit/);
});

test('every intake photo is in the credit register',async()=>{
  const files=await readdir(new URL('../public/',import.meta.url),{recursive:true});
  const images=files.filter(file=>/\.(jpe?g|webp|avif|png)$/i.test(file) && file!=='ArtSouthwest-wordmark.png');
  assert.deepEqual(images.map(file=>'/'+file).sort(),illustrations.map(i=>i.image).filter(image=>image.startsWith('/')).sort());
});
