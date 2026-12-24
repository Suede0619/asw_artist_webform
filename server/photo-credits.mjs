import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import exifr from 'exifr';
import programs from './editorial/event-images.json' with { type:'json' };

// Extract credit tags before making a metadata-free preview. Never copy the
// original metadata block, location or camera identifiers to storage or clients.
export async function embeddedCredit(bytes) {
  try {
    const tags = await exifr.parse(bytes, {
      tiff:true, exif:false, gps:false, iptc:true, xmp:true, icc:false,
      pick:['Artist','Copyright','Byline','Credit','CopyrightNotice','creator','rights'],
    });
    const values = ['Byline','creator','Artist','Credit','CopyrightNotice','Copyright','rights']
      .flatMap(key => tags?.[key] || []).filter(value => typeof value === 'string')
      .map(value => value.replace(/[\x00-\x1f]+/g,' ').trim()).filter(Boolean);
    return [...new Set(values)].join(' · ').slice(0,600) || null;
  } catch {
    // A missing or malformed optional tag does not invalidate a decodable photo.
    return null;
  }
}

const uploadSources = { portrait:'Artist portrait submission', work:'Artist artwork submission',
  calendar:'Event submission', sponsor:'Sponsor submission', collection:'Collector upload' };
export function mediaPathForCredit(kind,id) {
  if (kind==='collection') return '/api/visit-app/photos/'+id;
  return (kind==='work'||kind==='portrait' ? '/api/catalog/media/' : '/api/editorial/media/')+id;
}

// Only image-specific, confirmed bylines go in photographer. Embedded creator
// tags can identify a studio or an artwork creator and require human review.
export async function recordUpload(db,{kind,id,credit,embedded,source,generated=false}) {
  const supplied = credit?.trim();
  const specific = supplied && !supplied.startsWith('Image source: ');
  const text = specific ? supplied : embedded || supplied ||
    (source ? 'Image source: '+new URL(source).hostname : uploadSources[kind]+' · Photographer unverified');
  const status = generated ? 'generated' : specific ? 'supplied' : embedded ? 'embedded' : 'source';
  const assetId = kind==='portrait'||kind==='work' ? id : null;
  await db.prepare(`INSERT INTO photo_credits(image,kind,credit,status,embedded,source,asset_id)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(image) DO NOTHING`)
    .run(mediaPathForCredit(kind,id),kind,text,status,embedded||null,source||null,assetId);
}

export async function updateSuppliedCredit(db,kind,id,credit) {
  if (!credit?.trim() || credit.startsWith('Image source: ')) return;
  await db.prepare(`UPDATE photo_credits SET credit=?,status='supplied'
    WHERE image=? AND credit<>? AND status IN ('source','embedded','supplied')`)
    .run(credit.trim(),mediaPathForCredit(kind,id),credit.trim());
}

// These originals ship outside the catalog release. The prototype's four
// full-size works are distinct assets from the cards used in the live catalog.
export const illustrations = [
  { image:'/adobe-door.jpg', title:'Adobe Door' },
  { image:'/studio-light.jpg', title:'Studio Light' },
  ...['abstract','ceramic','landscape','sage'].map(name=>({
    image:'https://suede0619.github.io/sw-arts-website/assets/'+name+'-study.webp',title:name+' study',
  })),
].map(({image,title})=>({image,kind:'illustration',status:'generated',credit:'ArtSouthwest · AI-generated '+title}));

export async function catalogCredits(directory) {
  const {photoCredits,events} = JSON.parse(await readFile(join(directory,'photo-credits.json'),'utf8'));
  const byImage = new Map(Object.values(programs).map(item=>[item.image,item]));
  for (const image of events) {
    const item = byImage.get(image);
    if (!item?.imageCredit?.trim() || !item.imageSource || !item.imageStatus) throw new Error('Missing event image credit for '+image);
    photoCredits.push({image,kind:'event',credit:item.imageCredit,source:item.imageSource,
      status:item.imageStatus==='copyright'?'rights_holder':item.imageStatus,
      photographer:item.imagePhotographer, originalUrl:item.originalUrl});
  }
  return [...photoCredits,...illustrations];
}

export async function syncCatalogCredits(db,directory) {
  const credits = await catalogCredits(directory);
  const columns = ['image','kind','credit','status','photographer','source','original_url','license','license_url'];
  const row = columns.map(()=>'?').join(',');
  const update = columns.slice(2).map(key=>key+'=excluded.'+key).join(',');
  // One statement for the pinned release. Keep historical references for old issues.
  await db.prepare(`INSERT INTO photo_credits(${columns.join(',')}) VALUES ${credits.map(()=>'('+row+')').join(',')}
    ON CONFLICT(image) DO UPDATE SET ${update}
    WHERE photo_credits.status='source' OR excluded.status<>'source'`)
    .run(...credits.flatMap(c=>[c.image,c.kind,c.credit,c.status,c.photographer||null,c.source||null,
      c.originalUrl||null,c.license||null,c.licenseUrl||null]));
  return credits.length;
}
