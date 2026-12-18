# MVP2 calendar, weekly roundup and sponsorship

## Executive summary

ArtSouthwest publishes complete listings from five official calendar pages after an automated check. Staff review public submissions before publication. Visitors can search up to a year ahead. Past events keep their original links and dates. Newsletter approval remains separate.

ArtSouthwest generates the weekly issue and sends it through the Mailchimp Marketing API after approval. Mailchimp owns opt-in, unsubscribe, suppression and delivery reporting. An advertiser later submits creative through a parallel form. The reviewer approves the creative and the system offers Stripe Checkout for the available slot. A paid slot can appear only in a separately approved issue.

## Visitor experience

| Surface | Scope |
|---|---|
| City homepage and navigation | What’s on links to the selected city. Feature one current exhibition or upcoming opening when approved material is available. |
| Calendar | Show current exhibitions and upcoming events in Mountain Time. Visitors can choose a date or a range and save listings for their trip. The initial HTML includes the listings. |
| Details | Include a picture, title, description, venue, address, local dates, time or exhibition hours, admission and original source. Show a schedule change or cancellation on the existing page. |
| Submit an event | Collect the event details, source URL, organizer and private contact email. Require a photo, alt text and permission to display it. Accept JPEG, PNG or WebP with at least 1,080 pixels on the longest edge. Give the contributor a receipt. Keep the submission and photo private until staff approval. |
| Weekly roundup | Publish an issue with links to the approved calendar entries and one story drawn from a published artist profile. Prefer an artist linked to an issue selection, then rotate through eligible profiles. Include a separate newsletter opt-in. |
| Advertise | Collect advertiser, contact, issue date, headline, short copy, destination, image, alt text and permissions. Give the submitter a private status link. After approval, the status page opens Stripe Checkout for the reserved issue. |

## Daily curation and approval

The hosted service checks the calendar daily at 5 a.m. Mountain Time and catches up at startup if it missed a run. Every instance shares the same daily job record. Staff can refresh the sources from the Editorial desk. Calendar jobs run independently of newsletter and payment tasks.

The five pages in [the source registry](server/editorial/sources.json) cover Harwood programs and exhibitions, Taos Center for the Arts, SITE SANTA FE exhibitions and in-person Georgia O’Keeffe Museum programs. An exact source and adapter match allows automatic publication. Use the organizer’s local start time and leave the end blank when the organizer omits it. Show confirmed admission, or direct the visitor to the venue when the program page lacks a price. Use a credited image of the presenter when a specific image is unavailable. The worker never imports third-party photos based solely on a source page.

The worker updates a feed entry under its original ID. A successful check must omit the same upcoming entry for at least a full day before the worker withdraws it. Failed and empty reads do not count. A returning entry reuses its ID. Staff decisions take priority, including a manual withdrawal. An organizer can submit the same source URL through the public form and still needs staff approval.

## Weekly issue and Mailchimp

The issue covers Thursday through Wednesday in America/Denver. The worker prepares it at 7 a.m. Thursday with up to four approved listings per city and a short feature when the catalog has an eligible artist. The editor reviews the proposed selection, links, images and subject. Approval applies to an exact snapshot. Changes to the selected content invalidate approval before sending. Approved issues are eligible from 9 a.m. through the end of Thursday. The sent issue appears in the web archive.

Generate a 600px-wide HTML email with inline styles, wordmark, text headlines, descriptive alt text, public HTTPS images, footer and unsubscribe link. Generate a plain-text version. Add campaign parameters to event, artist and sponsor links. The desk shows Mailchimp’s sent, click, open, bounce and unsubscribe counts. Privacy features can prefetch open-tracking images. Successful sponsor payments appear in the desk. The homepage accepts only an email address and sends new members to the configured Mailchimp audience for email confirmation. An approved hosted Mailchimp form can serve as a fallback.

Create one Mailchimp campaign per issue. Persist the campaign ID and the approved issue digest before sending. Keep that snapshot fixed while Mailchimp reports that delivery is in progress. Reconcile interrupted sends, including after the issue date, and publish the archive when Mailchimp confirms the campaign was sent. The desk retrieves aggregate reports through the Marketing API. Approve the sender domain and audience in Mailchimp before enabling automated sends.

## Sponsorship

Start with one labeled sponsor per issue. Display the price before purchase. Reserve the slot for the approved creative, and use a server-created Stripe Checkout session. Match the quote, issue and creative revision against a signed event or an authenticated Stripe checkout lookup before marking the slot paid. The worker checks expired reservations and closes outstanding checkout sessions for withdrawn ads. A withdrawn or missed paid placement goes to refund review. Calendar selection stays editorial.

## Delivery and verification

1. Ship the calendar data model, server-rendered visitor pages, public submission form, private photos, editorial review and date-window behavior to a staging branch.
2. Compare the official pages with a local import. Verify the photo, admission, duplicates, schedule changes, withdrawals, expired events and cancellations.
3. Generate and preview the roundup in the curator desk. Test approval, rendering with images off, duplicate safeguards and an internal Mailchimp campaign before enabling real sends.
4. Verify ad intake, slot assignment and checkout in Stripe test mode, including failed and duplicate webhooks. Enable sponsored production issues only when price, publisher terms and payment credentials are approved.

The intake repository owns migrations, uploads, review, jobs and provider integrations. The catalog repository renders the public views and submission forms. Both use the existing Node service on Render. Git branch `mvp2/editorial-calendar` starts from each repository’s `main`. The feature flags let staging test the workflows while the live app continues serving artist intake and the catalog.

## Staging configuration and launch

1. Use a separate Render environment, Neon branch and private test bucket. Pin the catalog branch revision in `CATALOG_REF`. Set `ARTIST_ORIGIN`, `CURATOR_ORIGIN` and `CATALOG_ORIGIN` to the three staging hostnames. Apply the three versioned migrations with `npm run migrate:postgres`.
2. Set `EDITORIAL_ENABLED=1`. For a fully isolated rehearsal, set `EDITORIAL_CALENDAR_JOBS=0` and keep `EDITORIAL_JOBS` and `EDITORIAL_MAIL_SEND` off. Check that a public listing remains private until a curator approves the submission and its image.
3. Set `EDITORIAL_CALENDAR_JOBS=1` for daily calendar updates. Production enables these updates by default when the calendar is on. Local development defaults to manual refresh. The Editorial desk shows recent jobs and source failures. Only enable `EDITORIAL_JOBS` for a separate newsletter or sponsorship rehearsal.
4. Set the Mailchimp audience, signup form, sending identity, postal address and API key. Keep the audience separate from the artist invitation list. Use `artsouthwest1@gmail.com` for replies. For a branded campaign From address, verify and authenticate an ArtSouthwest domain and route replies to the Gmail inbox. Mailchimp can rewrite a Gmail From address and continue forwarding replies to Gmail. Test both email formats against an internal test audience in Apple Mail and common webmail clients. Enable `EDITORIAL_MAIL_SEND` for the intended audience after that check. [Mailchimp guidance for Gmail and other free addresses](https://mailchimp.com/help/limitations-of-free-email-addresses/)
5. Set the sponsor price in cents and connect Stripe test keys and a webhook at `/api/editorial/stripe/webhook`. Test the paid and expired cases. Approve the price and fulfillment terms before using live Stripe keys. The approval screen shows the reservation and payment state, including any withdrawal that requires a refund review.

[Mailchimp Marketing API](https://mailchimp.com/developer/marketing/api/)
[Email HTML guidance](https://mailchimp.com/help/about-html-email/)
[Campaign footer requirements](https://mailchimp.com/help/about-campaign-footers/)
[Stripe Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment)
