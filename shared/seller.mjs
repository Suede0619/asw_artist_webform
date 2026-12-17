import { z } from 'zod';
import { COMMISSION, MAX_WORKS, revisionSchema } from './intake.mjs';

export const SELLER_VERSION = '2026-12-16-test-2';
export const NOTICE_DAYS = 90;
export const OFFSITE_MIN_CENTS = 3;
export const OFFSITE_MAX_CENTS = 10000000;
export const COMMISSION_MIN_CENTS = 50;
export const AGREEMENT = [
  'This rehearsal uses fictional art and test payments. It creates no obligation to sell, ship work or pay real money.',
  'I keep ownership and copyright. I authorize ArtSouthwest to display these works at the prices below and to offer online checkout for the pieces I sell directly.',
  `ArtSouthwest earns a ${COMMISSION}% commission on the artwork’s sale price while it’s listed. The same rate applies to sales on the site, through a gallery or directly from me, even if I find the buyer. Any gallery fees are separate.`,
  `For sales on the site, ArtSouthwest collects applicable tax at checkout. Stripe credits my account with ${100 - COMMISSION}% of the artwork price plus the tax collected, less processing fees. I’m responsible for those fees and for remitting the tax.`,
  `If I sell a listed work directly or through a gallery, I’ll choose “Delist / Sold” in my dashboard, report the sale price before tax and shipping and pay ArtSouthwest its ${COMMISSION}% commission.`,
  `To remove an unsold work, I’ll choose “Delist / Not sold.” The ${NOTICE_DAYS}-day waiting period starts when ArtSouthwest receives my request. The work stays listed and the ${COMMISSION}% commission remains in effect during that time.`,
];
export const sellerActionSchema = z.discriminatedUnion('action', [
  z.object({ revision: revisionSchema, action: z.literal('agree'), version: z.literal(SELLER_VERSION),
    works: z.array(z.uuid()).min(1).max(MAX_WORKS) }),
  z.object({ revision: revisionSchema, action: z.literal('onboard'), mode: z.enum(['test', 'hosted']) }),
  z.object({ revision: revisionSchema, action: z.literal('status') }),
  z.object({ revision: revisionSchema, action: z.literal('delist'), workId: z.uuid() }),
  z.object({ revision: revisionSchema, action: z.literal('sold'), workId: z.uuid(), salePrice: z.string().trim().min(1).max(20), key: z.uuid() }),
  z.object({ revision: revisionSchema, action: z.literal('commission'), workId: z.uuid() }),
]);
