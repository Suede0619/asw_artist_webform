# Mobile visit preview

The catalog opens the swipe experience at `/discover` when the intake origin sets `MOBILE_VISIT_ENABLED=1`. The homepage and catalog link to it, and `/discover?city=santa-fe` starts in Santa Fe. Use `/plan` for itineraries and `/saved` for My collection. Existing `/plan#now` and `/plan#art` links still resolve. The planner and collection accept `?classic=1` for their basic views.

Discovery and the catalog use the same approved artwork feed and editorial calendar. The browser checks the calendar again when returning to Now after 90 seconds. Swipes influence local card ordering, with approved event cards shown before places. The route engine uses published Taos and Santa Fe schedules from `server/itinerary.mjs`. It validates venue hours and route constraints before optional model ranking. Set `ITINERARY_OPENAI_API_KEY` privately on Render to enable ranking by the configured model. Typed and dictated requests still use the route engine without the key.

## Isolated staging settings

1. Deploy the two `mvp2/editorial-calendar` revisions as a pair. Confirm that `catalog-release.txt` contains the exact catalog SHA. Use a separate Render service with distinct catalog, artist and curator origins and a disposable Neon branch or project. Give staging its own database and private storage credentials.
2. Apply migrations using the direct staging connection with `npm run migrate:postgres`. Rerun the command to check migration recording. Migration 004 adds the visitor state, media, collection, studio and offer tables. The preceding schemas continue to serve the existing artist and editorial flows.
3. Set `MOBILE_VISIT_ENABLED=1`. Keep `EDITORIAL_JOBS=0`, `EDITORIAL_MAIL_SEND=0` and sponsorship keys absent for the first check. Set `MOBILE_VISIT_DEMOS=1` for labeled fictional artists and demo checkout. Verify guest planning, migration compatibility and permission-denied fallbacks for microphone and location.
4. Enable managed Neon Auth on the isolated branch. Add the exact catalog origin to the trusted domains and enable email-code sign-in. In Render set `MOBILE_AUTH_URL` to that branch’s Auth URL and `MOBILE_AUTH_COOKIE_SECRET` to a unique secret of at least 32 characters. Leave the visitor auth settings unset for guest mode. Test code delivery and use two fictional accounts to check session restoration, explicit import of browser saves, storage, offers and sign-out. [Neon Auth setup](https://neon.com/docs/auth/overview)
5. Verify private uploads before sharing them. Accept an offer with different test accounts, add a Stripe test, Square sandbox or PayPal sandbox link, mark the test payment sent as buyer and confirm it as seller. The application moves the collection record once. The confirmation is a sandbox exercise, with no provider settlement verification. The Artist Studio saves private drafts. Public artist and inventory publication uses the existing intake and curator review.

## Stripe Connect artwork rehearsal

Use only an isolated catalog origin and the Stripe sandbox. Apply migration 005, then set `ART_STRIPE_SANDBOX=1`, `ART_STRIPE_TEST_KEY` and `ART_STRIPE_TEST_WEBHOOK`. Subscribe the sandbox webhook at `/api/visit-app/art-stripe/webhook` to `checkout.session.completed` and `checkout.session.expired` on the platform account. The production catalog origin disables this artwork checkout.

1. Submit a fictional artist and priced direct-seller work through artist intake. Sign in on the catalog with the same verified email and open **My collection → Stripe sandbox for artists**. Complete hosted onboarding with Stripe test identity and bank details.
2. Approve the fictional artwork in the curator desk and open the public artwork link. Choose **Continue to Stripe sandbox** on the artwork page. Test first as a guest and then, with another unsold piece, using a separate verified buyer account. Complete Checkout with a Stripe test card.
3. Verify the artwork page confirms payment, the work leaves the available grid, and the curator desk shows the order state. For the signed-in order, verify **My collection → Purchases**. Compare the charge, application fee and transfer in Stripe. For an artwork subtotal of $100.00, the target is $80.00 in the artist’s Stripe balance and a $20.00 platform commission before Stripe processing fees. Check the subsequent sandbox payout separately. Repeat a delivered event and try a second buyer for the same work.

Live seller terms, tax and shipping, refunds and disputes, payout and inventory reconciliation, and collector offer checkout require their own implementation and acceptance. [Stripe destination charges](https://docs.stripe.com/connect/destination-charges) · [Stripe testing](https://docs.stripe.com/testing)

The catalog source’s `npm run build:mobile-demo` exports a standalone static demo to `production-release/mobile-demo/`. Serve that directory with an HTTP server or a static project-path host. Its route times are examples and its data stays in the browser.

## Verification

Run `npm run build`, `npm run build:catalog`, `npm test` and `npm run test:browser` here. Run `npm run check`, `npm run build:production` and `npm test` in the catalog. The account tests use a fixture identity with SQLite. Provider delivery, actual microphone access, hosted private storage and the permissioned artist review require an isolated environment and human device checks.
