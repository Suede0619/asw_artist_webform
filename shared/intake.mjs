import { z } from 'zod';
import { artworkFields } from './artwork-taxonomy.mjs';

export function catalogMarket(city) {
  const locality=String(city).split(',')[0].replace(/\s+NM\.?$/i,'').trim();
  if (/^santa fe$/i.test(locality)) return 'santa-fe';
  if (/^(taos|el prado|arroyo seco|arroyo hondo|ranchos de taos|taos ski valley|rinconada)$/i.test(locality)) return 'taos';
  return '';
}

export const POLICY_VERSION = '2026-12-16-v4';
export const COMMISSION = 20;
export const SUBMISSION_RECEIPT = 'Thank you for sharing your work. We’ve received your submission. Our team will review it and decide which artists and works to feature.';
export const MIN_EDGE = 1080;
export const MAX_BYTES = 12 * 1024 * 1024;
export const MAX_PIXELS = 52_000_000;
export const PHOTO_GUIDE = `Use JPEG, PNG or WebP. Each photo needs at least ${MIN_EDGE.toLocaleString('en-US')} pixels on its longest side. The limits are ${MAX_BYTES / (1024 * 1024)} MB and ${MAX_PIXELS / 1_000_000} megapixels per photo.`;
export const MIN_WORKS = 3;
export const MAX_WORKS = 5;
export const MAX_WORK_IMAGES = 4;

const text = (max) => z.string().max(max);
const blankOrUuid = z.union([z.uuid(), z.literal('')]);
const image = z.object({ id: z.uuid(), credit: text(160), alt: text(250) });
const portrait = z.object({ id: z.uuid(), alt: text(250).optional() });
// These are separate public fields. Never seed them from the account, private
// studio notes, artwork location or seller contact.
const visit = z.object({
  regular: z.boolean().default(false), appointment: z.boolean().default(false),
  address: text(260).default(''), hours: text(300).default(''),
  email: text(254).default(''), phone: text(32).default(''),
  gallery: z.enum(['', 'listed', 'unlisted']).default(''),
  href: text(260).default(''), name: text(150).default(''),
  galleryAddress: text(260).default(''), galleryHours: text(300).default(''),
  exclusive: z.boolean().default(false), consent: z.boolean().default(false),
});
const viewAt = z.array(z.enum(['studio', 'gallery'])).max(2).refine(values => new Set(values).size === values.length);
const profile = z.object({
  name: text(120), email: text(254).optional(), phone: text(32), city: text(120), region: text(100),
  bio: text(1800), pronouns: text(60), website: text(350), contactLink: text(350),
  studio: text(500), portrait: portrait.nullable(), visit: visit.optional(),
});
const work = z.object({
  ...artworkFields, viewAt: viewAt.optional(),
  id: z.uuid(), title: text(150), story: text(1500), medium: text(180), year: text(30),
  shape: z.enum(['flat', 'three-dimensional']), height: text(20), width: text(20), depth: text(20),
  units: z.enum(['', 'in', 'cm']), price: text(20), currency: z.literal('USD'),
  availability: z.enum(['', 'available', 'sold']),
  seller: z.enum(['', 'artist', 'gallery']), galleryName: text(150), galleryContact: text(350),
  edition: text(150), location: text(150), delivery: text(500), restrictions: text(500),
  images: z.array(image).max(MAX_WORK_IMAGES), rights: z.boolean(), commissionAckVersion: text(40).optional(),
});
export const draftSchema = z.object({
  profile,
  works: z.array(work).max(MAX_WORKS),
  permissions: z.object({
    review: z.boolean(), publicUse: z.boolean(), commission: z.boolean().optional(), limitations: text(800),
  }),
  step: z.enum(['profile', 'works', 'review']),
});

export const cleanEmail = z.string().trim().toLowerCase().max(254).email();
export const revisionSchema = z.number().int().positive();
export const saveSchema = z.object({ revision: revisionSchema, draft: draftSchema });
export const callbackSchema = z.object({
  key: z.uuid(), name: z.string().trim().min(1).max(120), phone: z.string().trim().max(32),
  bestTime: z.string().trim().max(150), question: z.string().trim().max(600), consent: z.literal(true),
  campaign: z.string().optional(),
});
export const reportSchema = z.object({
  key: z.uuid(),
  kind: z.enum(['sale', 'correction', 'withdrawal']),
  salePrice: text(20).optional(),
  workId: blankOrUuid.optional(),
  note: z.string().trim().max(1200).optional(),
});
export const reviewerActionSchema = z.object({
  revision: revisionSchema, action: z.enum(['changes', 'publish', 'pause', 'accept']),
  note: z.string().trim().max(1600), clearance: z.boolean().optional(),
});

export function emptyVisit() {
  return visit.parse({});
}

export function emptyDraft() {
  return {
    profile: {
      name: '', email: '', phone: '', city: '', region: 'New Mexico', bio: '',
      pronouns: '', website: '', contactLink: '', studio: '', portrait: null, visit: emptyVisit(),
    },
    works: [],
    permissions: { review: false, publicUse: false, limitations: '' },
    step: 'profile',
  };
}

export function emptyWork(id) {
  return {
    id, title: '', story: '', medium: '', categories: [], tags: [], year: '', shape: 'flat', height: '',
    width: '', depth: '', units: '', price: '', currency: 'USD', availability: '',
    seller: '', galleryName: '', galleryContact: '', edition: '', location: '', viewAt: [],
    delivery: '', restrictions: '', images: [], rights: false, commissionAckVersion: '',
  };
}

export function normalPhone(value) {
  const digits = value.replace(/\D/g, '');
  if (!/^\+?[\d() .-]+$/.test(value.trim()) || digits.length < 10 || digits.length > 15) return '';
  if (digits.length === 10 && !value.trim().startsWith('+')) return '+1' + digits;
  return '+' + digits;
}

export function trustedLink(input) {
  const value = input.trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

export function cents(input) {
  const value = input.trim();
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return amount > 0 ? amount : null;
}

function validSize(value) {
  const n = Number(value);
  return /^\d{1,5}(\.\d{1,4})?$/.test(value.trim()) && n > 0 && n <= 10000;
}

const galleryPath = /^\/(?:taos|santa-fe)\/galleries\/[a-z0-9-]+$/;

export function availableVisitOptions({ visit: v }) {
  const options = [];
  if (v?.regular || v?.appointment) options.push('studio');
  if (v?.gallery === 'listed' || v?.gallery === 'unlisted') options.push('gallery');
  return options;
}

// Shared by the artist preview and the curator-approved snapshot. A draft
// may retain text from unchecked choices. Only project selected fields.
export function publicVisit(profile) {
  const v = profile.visit;
  if (v?.consent !== true) return;
  const result = {};
  if (v.regular || v.appointment) {
    const studio = {};
    if (v.regular) {
      studio.address = v.address.trim();
      studio.hours = v.hours.trim();
    }
    if (v.appointment && v.email.trim()) studio.email = v.email.trim();
    if (v.appointment && v.phone.trim()) studio.phone = v.phone.trim();
    result.studio = studio;
  }
  if (v.gallery === 'listed' && galleryPath.test(v.href)) result.gallery = { href: v.href };
  if (v.gallery === 'unlisted') {
    result.gallery = { name: v.name.trim(), address: v.galleryAddress.trim() };
    if (v.galleryHours.trim()) result.gallery.hours = v.galleryHours.trim();
  }
  if (result.gallery && v.exclusive) result.gallery.exclusive = true;
  if (result.gallery || result.studio) return result;
}

export function checkDraft(draft, { publishing = false, checkEmail = true, policyVersion = POLICY_VERSION, visitGalleries } = {}) {
  // Only staff publishing an existing submission can use a previous disclosure.
  const legacy = publishing && ['2026-11-23', '2026-11-23-v2'].includes(policyVersion);
  const disclosure = publishing && policyVersion === '2026-12-16-v3' ? policyVersion : POLICY_VERSION;
  const issues = {};
  const need = (path, value, note) => { if (!value) issues[path] = note; };
  const { profile: p, works, permissions } = draft;
  need('profile.name', p.name.trim(), 'Enter the name you want on your profile.');
  if (checkEmail) need('profile.email', cleanEmail.safeParse(p.email).success, 'Enter a valid email address.');
  need('profile.phone', normalPhone(p.phone), 'Enter a phone number with its area code.');
  need('profile.city', p.city.trim(), 'Enter your city or town.');
  need('profile.region', p.region.trim(), 'Enter your state or region.');
  need('profile.bio', p.bio.trim(), 'Write a short artist bio.');
  for (const [field, label] of [['website', 'artist website'], ['contactLink', 'public inquiry link']]) {
    if (p[field].trim()) need('profile.' + field, trustedLink(p[field]), 'Enter a full web address for your ' + label + '.');
  }
  need('profile.portrait', p.portrait, 'Add a portrait.');

  const options = availableVisitOptions(p);
  if (options.length) {
    const v = p.visit;
    need('profile.visit.consent', v.consent === true, 'Confirm that these visit details may appear on the public site.');
    if (v.regular) {
      need('profile.visit.address', v.address.trim(), 'Enter the public studio address.');
      need('profile.visit.hours', v.hours.trim(), 'Enter the days and hours the studio is open.');
    }
    if (v.appointment) {
      need('profile.visit.email', v.email.trim() || v.phone.trim(), 'Enter a public appointment email or phone number.');
      if (v.email.trim()) need('profile.visit.email', cleanEmail.safeParse(v.email).success, 'Enter a valid appointment email.');
      if (v.phone.trim()) need('profile.visit.phone', normalPhone(v.phone), 'Enter a public phone number with its area code.');
    }
    if (v.gallery === 'listed') {
      need('profile.visit.href', galleryPath.test(v.href) && (!visitGalleries || visitGalleries.some(g => g.href === v.href)),
        'Choose a gallery in the directory or enter an unlisted gallery.');
    }
    if (v.gallery === 'unlisted') {
      need('profile.visit.name', v.name.trim(), 'Enter the gallery name.');
      need('profile.visit.galleryAddress', v.galleryAddress.trim(), 'Enter the public gallery address.');
    }
  }

  const liveWorks = publishing ? works.filter((item) => item.availability !== 'sold') : works;
  need('works', liveWorks.length >= MIN_WORKS && works.length <= MAX_WORKS,
    'Include three to five available works. Remove or replace a work that has sold.');
  const ids = new Set();
  const usedMedia = new Set(p.portrait ? [p.portrait.id] : []);
  for (const w of liveWorks) {
    const key = 'work.' + w.id + '.';
    need('works', !ids.has(w.id), 'Each work needs its own entry.');
    ids.add(w.id);
    need(key + 'title', w.title.trim(), 'Enter a title, or enter Untitled.');
    need(key + 'viewAt', (w.viewAt ?? []).every(place => options.includes(place)),
      'Choose only the visit options enabled on your profile.');
    need(key + 'story', w.story.trim(), 'Describe the work in a few sentences.');
    need(key + 'medium', w.medium.trim(), 'Enter the medium or materials.');
    need(key + 'height', validSize(w.height), 'Enter a positive height.');
    need(key + 'width', validSize(w.width), 'Enter a positive width.');
    if (w.shape === 'three-dimensional' || w.depth.trim()) {
      need(key + 'depth', validSize(w.depth), 'Enter a positive depth.');
    }
    need(key + 'units', w.units, 'Choose inches or centimeters.');
    need(key + 'price', cents(w.price), 'Enter a positive USD price with up to two decimal places.');
    need(key + 'availability', w.availability === 'available', 'Confirm the work is currently available.');
    need(key + 'seller', w.seller, 'Choose who handles this sale.');
    if (w.seller === 'gallery') need(key + 'galleryName', w.galleryName.trim(), 'Enter the representing gallery.');
    if (!legacy) need(key + 'commissionAckVersion', w.commissionAckVersion === disclosure,
      'Confirm you’ve read the commission and delisting terms for this work.');
    need(key + 'images', w.images.length, 'Add a photo of this work.');
    for (const [index, media] of w.images.entries()) {
      need(key + 'image.' + index + '.credit', media.credit.trim(), 'Enter a photo credit.');
      need(key + 'image.' + index, !usedMedia.has(media.id), 'Use a separate file for each image.');
      usedMedia.add(media.id);
    }
    need(key + 'rights', w.rights, 'Confirm you may share this work and its images for review.');
  }
  need('permissions.review', permissions.review, 'Confirm you have permission to submit these artworks and their photos.');
  need('permissions.publicUse', permissions.publicUse, 'The artist’s permission is required to publish the profile and artwork.');
  if (legacy) need('permissions.commission', permissions.commission, 'Acknowledge the commission disclosure.');
  return issues;
}

export function campaignId(value) {
  return value === 'taos-artists' ? 'taos-artists' : 'direct';
}

export function artistCatalogUrl(origin, {market,city,slug}) {
  return new URL('/'+(market || catalogMarket(city))+'/artists/'+slug,origin).href;
}
