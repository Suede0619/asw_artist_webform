import { z } from 'zod';

// Keep these available during editing even if the tag suggestion request is offline.
export const categoryLabels = {
  landscape: 'Landscape', abstraction: 'Abstraction', ceramics: 'Ceramics', portraits: 'Portraits',
  sculpture: 'Sculpture', 'still-life': 'Still Life', photography: 'Photography', textiles: 'Textiles', jewelry: 'Jewelry',
};
export const starterTags = [
  'blue', 'red', 'green', 'day', 'night', 'animal', 'person', 'wood-fired', 'glazed', 'sagebrush',
  'mesa', 'sky', 'wood', 'stone', 'metal', 'acrylic', 'oil', 'chalk', 'watercolor', 'clay',
];
export const MAX_TAGS = 24;
export const MAX_TAG_LENGTH = 48;
export function normalizeTag(value) {
  return value.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ');
}
export const tagSchema = z.string().transform(normalizeTag).pipe(
  z.string().min(1).max(MAX_TAG_LENGTH).regex(/[\p{L}\p{N}]/u).regex(/^[^,<>\p{C}]+$/u),
);
const unique = values => [...new Set(values)];
const slugs = Object.keys(categoryLabels);
// Omitted fields on an older client mean unchanged. An empty array clears the selection.
export const artworkFields = {
  categories: z.array(z.enum(slugs)).max(slugs.length).transform(unique).optional(),
  tags: z.array(tagSchema).max(MAX_TAGS).transform(unique).optional(),
};
const classification = z.object(artworkFields);
export function artworkClassification(work) {
  const { categories = [], tags = [] } = classification.parse(work);
  return { categories, tags };
}
export function categoryNames(work) {
  return (work.categories || []).map(slug => categoryLabels[slug]).join(', ');
}
