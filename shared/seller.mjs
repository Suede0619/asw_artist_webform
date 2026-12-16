import { z } from 'zod';
import { COMMISSION, MAX_WORKS, revisionSchema } from './intake.mjs';

export const SELLER_VERSION = '2026-12-16-test-1';
export const NOTICE_DAYS = 90;
export const AGREEMENT = [
  'This rehearsal uses fictional art and test payments. It creates no obligation to sell, ship work or pay real money.',
  'I keep ownership and copyright. I authorize ArtSouthwest to display these works at the prices below and to offer online checkout for the pieces I sell directly.',
  `ArtSouthwest earns a ${COMMISSION}% commission on the artwork price whenever a piece sells while listed. This includes purchases through the site, directly from me or through a participating gallery, even if I find the buyer. For a gallery sale we agree on the split before listing.`,
  `I’ll report any sale right away. To end a listing, I’ll give ${NOTICE_DAYS} days’ notice through my dashboard. The notice starts when ArtSouthwest receives my request. The listing and commission continue during that period unless the work sells first.`,
  'For direct artist checkout, Stripe sends the remaining 80% to my test account. ArtSouthwest covers processing fees. The test excludes tax and shipping. I’ll report the actual price of any off-site sale so the team can reconcile it separately.',
];
export const sellerActionSchema = z.discriminatedUnion('action', [
  z.object({ revision: revisionSchema, action: z.literal('agree'), version: z.literal(SELLER_VERSION),
    works: z.array(z.uuid()).min(1).max(MAX_WORKS) }),
  z.object({ revision: revisionSchema, action: z.literal('onboard'), mode: z.enum(['test', 'hosted']) }),
  z.object({ revision: revisionSchema, action: z.literal('status') }),
  z.object({ revision: revisionSchema, action: z.literal('delist'), workId: z.uuid() }),
]);
