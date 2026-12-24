import programImages from './editorial/event-images.json' with { type: 'json' };
import sources from './editorial/sources.json' with {type:'json'};
import { calendarFields, denverTime, expired } from '../shared/editorial.mjs';

// These are the catalog's credited photos of the presenting institutions.
// A remote event page is evidence of a program, never a license to use its images.
const venues={
  'harwoodmuseum.org':{
    image:'/assets/taos-harwood-museum-of-art-35b061f43743.webp',
    imageAlt:'The octagonal Agnes Martin Gallery at the Harwood Museum of Art.',
    imageCredit:'Harwood Museum of Art · © Brad Trone',
    imageSource:'https://harwoodmuseum.org/wp-content/uploads/Agnes-Martin-by-Brad-Trone-1-FOR-WEBSITE.jpg',
    address:'238 Ledoux Street, Taos, NM 87571',
    hours:'Wednesday–Sunday, 11 am–5 pm. Check holiday hours.',
    admission:'$15 adults, $12 seniors, $8 students and teachers. Free for visitors 18 and under.',
  },
  'www.sitesantafe.org':{
    image:'/assets/santa-fe-site-santa-fe-f3292d10b414.webp',
    imageAlt:'The folded metal exterior of SITE SANTA FE in the Railyard.',
    imageCredit:'SITE SANTA FE',
    imageSource:'https://www.sitesantafe.org/en/plan-your-visit/',
    address:'1606 Paseo de Peralta, Santa Fe, NM 87501',
    hours:'Thursday–Monday, 10 am–5 pm. Open until 7 pm Friday. Check holiday hours.',
    admission:'Free',
  },
  'tcataos.org':{
    image:'/assets/taos-taos-center-for-the-arts-b45b82d788a0.webp',
    imageAlt:'The auditorium at Taos Center for the Arts from near the stage.',
    imageCredit:'Taos Center for the Arts',
    imageSource:'https://tcataos.org/about/',
    address:'145 Paseo del Pueblo Norte, Taos, NM 87571',
  },
  'www.okeeffemuseum.org':{
    image:'/assets/santa-fe-okeeffe-museum-b55ae92eb645.webp',
    imageAlt:'The Georgia O’Keeffe Museum, presenter of this program.',
    imageCredit:'Georgia O’Keeffe Museum · © Kristian Breeze',
    imageSource:'https://www.okeeffemuseum.org/events/first-friday-19/',
    address:'217 Johnson Street, Santa Fe, NM 87501',
  },
};

// Editorial copy based on the programs linked by the source adapters.
const programs={
  '/exhibition/futuros/':'Artists from New Mexico and around the world use earth as a material for sculpture, architecture and installations. Look for the many ways a handful of mud can become a structure.',
  '/exhibition/ron-cooper-light-works/':'Step inside light installations Ron Cooper first imagined in the 1970s, recreated at the Harwood. Fluorescent tubes and reflections turn the gallery itself into part of the work.',
  '/exhibition/esteban-cabeza-de-baca-el-fuego-de-la-tierra/':'Esteban Cabeza de Baca layers paintings and sculpture with memories of landscapes in Mexico and the American Southwest.',
  '/exhibition/diego-medina-blue-thunder/':'Diego Medina draws on Piro-Manso-Tiwa history and the terrain of southern New Mexico in paintings of the borderlands.',
  '/en/exhibitions/larry-bell-improvisations/':'Watch how light changes as you move past Larry Bell’s work. The exhibition traces his experiments with surfaces, reflections and industrial materials.',
  '/en/exhibitions/sayre-gomez-closed-forever/':'Sayre Gomez brings the streets of Los Angeles indoors. Look closely at the signs and surfaces of the city in his large paintings and sculptures.',
  '/en/exhibitions/sara-genn-how-to-build-a-sky/':'In a series of paintings by Sara Genn, small shifts in color and texture change how the eye reads a shape. Take a step back to see the effect across the room.',
  '/events/mair-closing-celebration-in-creativity-studio/':'Meet Moira Garcia at the close of her mobile artist residency. See work made during the program and hear about her time with the museum’s traveling studio.',
  '/events/in-person-class-creative-reset-with-intuitive-watercolor/':'Try watercolor and watercolor pencils in a hands-on class about letting color guide the composition.',
  '/events/in-person-class-color-theory-for-vibrant-watercolors-2-day-workshop/':'Practice mixing transparent watercolor with cyan, magenta and yellow in a two-day workshop. Registration covers both sessions.',
  '/events/taos-mountain-dance-academy-the-velveteen-rabbit/':'Taos Mountain Dance Academy brings the story of a much-loved toy rabbit to the stage in a holiday dance production.',
  '/events/classes-mindful-moves-2/':'Explore movement at a slower pace in the Encore Gallery. The class welcomes beginners and experienced participants.',
  '/events/the-muppet-christmas-carol/':'See Michael Caine as Scrooge in Brian Henson’s musical version of the Dickens story, on the big screen in downtown Taos.',
  '/events/max-gomez-friends-winter-26-concert/':'Taos songwriter Max Gomez returns to the TCA stage with guests for a winter evening of music rooted in blues and country.',
  '/events/mindfulness-the-art-of-attention-w-amani/':'Start Monday with a guided mindfulness practice led by Amani in the Encore Gallery.',
  '/events/cooper-opening/':'Meet other visitors at the Harwood for the opening night of Ron Cooper’s light installations. Arrive by 8 pm for free admission.',
  '/events/cooper-preview/':'Members and invited guests get a first look at Ron Cooper’s installations. An open celebration follows the preview.',
  '/events/lujan-gomez/':'Photographer Deborah Lujan joins Inez Russell Gomez at the Harwood for a conversation about seeing and photographing the landscape.',
};

// Cross-checked for these performances only. Never infer future ticket prices
// from an older edition or another film. See EVENT-SOURCES.md in the workspace.
function verifiedPrice(path,date) {
  if (date.startsWith('2026-12-')) {
    if (/^\/events\/(?:bitter-christmas|paper-tiger|movies-on-the-big-screen-behemoth|club-kid)\/$/.test(path)) {
      return '$10 general, $9 seniors, $7 members, $5 youth';
    }
    return ({
      '/events/the-only-living-pickpocket-in-new-york/':'$5–$10',
      '/events/the-muppet-christmas-carol/':'$10 general, $9 seniors, $5 youth and students. Free for TCA members.',
      '/events/taos-mountain-dance-academy-the-velveteen-rabbit/':'$20 adults, $15 children and seniors',
      '/events/202rita-oconnells-christmas-eve-eve-espectacular/':'$25 general, $22 TCA members, $80 for four',
      '/events/max-gomez-friends-winter-26-concert/':'$27.50 advance, $30 at the door. VIP $40 advance, $45 at the door.',
      '/events/mindfulness-the-art-of-attention-w-amani/':'Free',
    })[path];
  }
  if (/^2027-(?:02-1[34]|03-1[34])$/.test(date) && /^\/events\/(?:romantic-valentine|a-cello-extravaganza)(?:-sun)?\/$/.test(path)) {
    return '$38 general, $31 Harwood members';
  }
  return '';
}

export function officialSource(input) {
  return sources.find(s=>s.url===input.url && s.adapter===input.adapter && s.city===input.city &&
    s.venue===input.venue && s.timeZone===input.timeZone && !input.detailPath);
}

export function sourcePath(input, value) {
  if (!officialSource(input)) return null;
  let url;
  try { url=new URL(value); } catch { return null; }
  const prefix=input.adapter==='site-santa-fe'?'/en/exhibitions/':
    input.adapter==='harwood-exhibitions'?'/exhibition/':'/events/';
  if (url.origin!==new URL(input.url).origin || url.username || url.password || url.hash || url.search ||
      !url.pathname.startsWith(prefix) || !/^[a-z0-9-]+\/(?:var\/ri-\d+\.l-L\d+)?$/i.test(url.pathname.slice(prefix.length))) return null;
  return url.pathname;
}

function admissionFor(text) {
  const nonMember=text.match(/\bnon[- ]?members?\s*:?\s*(\$\d+(?:\.\d\d)?)/i)?.[1];
  const member=text.match(/\bGOKM members?\s*:?\s*(\$\d+(?:\.\d\d)?)/i)?.[1];
  if (nonMember) return nonMember+(member?', '+member+' members':'');
  if (/included with (?:museum )?admission/i.test(text)) return 'Included with museum admission ($15 adults)'+
    (/\$5 per person donation/i.test(text)?' · $5 suggested tour donation':'');
  const price=text.match(/\b(?:general admission|price|tickets|cost)\s*:\s*(\$\d+(?:\.\d\d)?(?:\/class)?)(?!\d|\s*[–-])/i);
  if (price) return price[1];
  if (/free admission until 8\s*pm/i.test(text)) return 'Free until 8 pm';
  if (/Harwood members only/i.test(text)) return 'Harwood members and invited guests only';
  if (/\b(?:(?:event|program|workshop|class) is free(?=\.| and open)|free (?:community event|monthly drop-in|and open to|& open to|admission)|all events are free)\b/i.test(text)) return 'Free';
  return '';
}

function copyFor(row, presenter, path) {
  if (Object.hasOwn(programs,path)) return programs[path];
  if (path==='/events/202rita-oconnells-christmas-eve-eve-espectacular/') return row.startTime==='20:00' ?
    'The late performance of Rita O’Connell’s holiday variety show is for audiences aged 17 and older.' :
    'Bring the family to the early performance of Rita O’Connell’s seasonal variety show at the TCA.';
  if (row.title==='Slow Art') return 'Spend a gallery session looking closely at a single work of art with a Harwood educator. Bring your observations to the group discussion.';
  if (row.title==='Exhibition Tour') return 'Join a Harwood educator in the galleries for a guided look at the current exhibition. The museum asks groups of ten or more to arrange their visit in advance.';
  if (/^(Movie:|Movies on the Big Screen:)/.test(row.title)) return 'Catch '+row.title.replace(/^.*?:\s*/,'')+' on the big screen at '+row.venue+' in Taos. Select the performance time on the cinema’s ticket page.';
  if (row.kind==='exhibition') return 'See '+row.title+' in the galleries at '+row.venue+'. Check the museum’s schedule for special programs during the exhibition.';
  const place=row.venue===presenter?'': ' at '+row.venue;
  return presenter+' presents '+row.title+place+'. See the program page for access and reservation details.';
}

// Only source facts enter published copy. No private form fields, AI suggestions,
// HTML from the venue or third-party image URLs pass through this boundary.
export function venueListing(input, info, now, detail='', images=[]) {
  const path=sourcePath(input,info.source);
  if (!path || info.city!==input.city || /[<>\x00-\x1f]/.test(info.title+info.venue)) return null;
  const venue=venues[new URL(input.url).hostname];
  const row={ ...info,address:venue.address };
  if (input.adapter==='site-santa-fe' || input.adapter==='harwood-exhibitions') {
    if (row.kind!=='exhibition' || row.venue!==input.venue) return null;
    row.admission=venue.admission;
    row.hours=venue.hours;
  } else if (input.adapter==='okeeffe-events') {
    const [name,address]=row.venue.split(/\s*\|\s*/);
    if (address && /^\d+\s/.test(address) && !/abiqui[uú]/i.test(address)) row.address=address;
    else if (/creativity studio/i.test(name)) row.address='133 Sheridan Avenue, Santa Fe, NM 87501';
    else if (!/^Georgia O['’]Keeffe Museum$/i.test(name)) return null;
    row.venue=name;
  } else if (input.adapter==='taos-center') {
    if (/^Encore Gallery$/i.test(row.venue)) row.address='133 Paseo del Pueblo Norte, Taos, NM 87571';
    else if (!/^(TCA Theater|Taos Center for the Arts)$/i.test(row.venue)) return null;
  } else if (!/^Harwood Museum of Art(?:, Arthur Bell Auditorium)?$/i.test(row.venue)) return null;

  row.admission ||= admissionFor(detail || row.summary) || verifiedPrice(path,row.startDate);
  if (!row.admission) row.admission=expired(row,denverTime(now)) ? 'Price unavailable in archive' : 'Check with the venue for admission';
  row.summary=copyFor(row,input.venue,path);
  const result=calendarFields.safeParse(row);
  if (!result.success || !row.startTime && !row.hours) return null;
  // Match the exact organizer URL. Never substitute the poster for a different program.
  const photo=programImages[row.source];
  if (photo) {
    const {originalUrl,image,imageAlt,imageCredit,imageSource}=photo;
    const metadata={feed:input.url,image,imageAlt,imageCredit,imageSource};
    // The same event can have different images over time. Only supplement a
    // provider credit when the organizer still identifies the reviewed file.
    const observed=images.find(item=>item.photo===originalUrl && item.imageCredit);
    if (photo.imageStatus==='source' && originalUrl && observed && !imageCredit.includes(observed.imageCredit)) {
      const full=observed.imageCredit+' · '+imageCredit;
      metadata.imageCredit=full.length<=180?full:observed.imageCredit;
    }
    return { info:result.data, metadata };
  }
  const {image,imageAlt,imageCredit,imageSource}=venue;
  return { info:result.data,metadata:{feed:input.url,image,imageAlt,imageCredit,imageSource,venueGroup:input.venue} };
}
