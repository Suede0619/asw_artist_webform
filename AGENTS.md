# ArtSouthwest artist intake

Separate current synced records, opt-in activity, artist sale reports and sandbox settlements in analytics. Require reviewer authentication for owner totals and match the artist session and application for every artist read. Exclude personal fields, raw identifiers and free text. Keep a 90-day Mountain Time window and show visitor locations only for at least five browsers. Check artist isolation, unknown amounts, retention and narrow screens with fictional data.

Cap every H1 at 2.5rem (40px at the default root size), including the invitation, artist forms and curator desk. Keep smaller responsive sizes and respect browser text settings.

Keep the saved route schema compatible with the catalog’s Add to route menu. Accept manual stop references on trips and optional `extraStops` on Spark routes. Preserve scheduled visits, resolve current public destinations from the catalog and exclude private starting points. Test signed-in write and reload before updating the catalog pin.

Record a credit for every photo in the private database. Keep photographer, source, embedded and supplied credits distinct. Never guess a photographer or treat a credit as permission. Keep published bylines away from all images and previews. Keep creation details in internal records. Check the public catalog feed, alt text and credit directory for unwanted generation labels after importing or updating images. Use the text-only Photo Credits directory and separate review fields. If photo bylines return in a future design, use italic type at 9 px.

For every change to the artist form, curator desk, submissions, publishing, accounts, checkout or operations, check [ArtSouthwest Documentation](https://docs.artsouthwest.com/). If any step, screen, label, URL, permission, policy, limit or expected result changes, update the affected guides, screenshots, FAQs and test instructions in the same task. Cover new workflows and distinguish rehearsal from production.

Follow the [documentation update rule](https://github.com/Suede0619/taosarts/blob/main/ArtSouthwest/AGENTS.md#website-documentation) in the separate `Suede0619/taosarts` repository. Edit `ArtSouthwest/docs-site/guides/`, run `npm test` in `ArtSouthwest/docs-site/` and verify the published page and search result after release. Report any remaining documentation gap. Publishing this repository alone does not update the documentation site.

This is the independent `Suede0619/asw_artist_webform` repository. Use React and Vite for the form and review interface, Express for the API, Neon Postgres and private Object Storage in production, and the approved publication feed for the catalog. Read [README.md](README.md) and [DEPLOYMENT.md](DEPLOYMENT.md). Check the actual origin and storage before any migration or deployment.

In the ART workspace, follow `../../AGENTS.md` and `../AGENTS.md`. Before reporting any task complete, log the date in America/Denver, work, hours and evidence in `../../private/TIMESHEET.md`. Use reported time when available, label estimates, reconcile the totals, and keep the file out of Git. Update the workflow handoff with deployment and validation results.

Use fictional data for testing. Contact details, originals, logs, test credentials and backups belong in private ignored storage. The artist owns their draft. Staff approval writes a separate public version with approved media and public contact fields. Verify that a sale or withdrawal removes the applicable work or profile. Keep the artist and staff session boundaries intact. Run the build and relevant API and browser tests before publishing changes.

## Five passes for a full site review

Use fictional records and isolated local storage for each branch. Keep test mail in the local spool, use simulated payments and leave hosted records untouched. For a full review, record the routes, viewport sizes, checks, failures, fixes and remaining gaps in the private work log.

1. Build the application and follow the artist and staff workflows. Cover drafts, private links, publication, corrections, callbacks, editorial review, patron activity and the checkout paths enabled in that environment.
2. Check layout and content on narrow phones, landscape phones, tablets and desktop. Include a 320 px viewport, long entries, an empty queue and an open record. Verify labels, dates, photos and action placement.
3. Test errors and recovery. Try a bad upload, invalid details, a failed save and a delayed response. Confirm that only approved visit details and work locations appear in the catalog.
4. Navigate with the keyboard. Check focus after validation, accessible labels, panel controls and session changes. Switch sections while a request is pending. After sign-out, verify that a late response cannot restore a private view.
5. Rebuild after fixes. Run `npm run build`, `npm test` and `npm run test:browser`. Repeat failed cases and check the paired catalog when public data changes. Record simulated checks separately from hosted or physical-device tests. Update the affected guides under the documentation rule above.

## Live curator email and paired releases

The live artist invitation is at [artist.artsouthwest.com](https://artist.artsouthwest.com/?campaign=taos-artists). It welcomes collectors and tourists. Email campaign copy is maintained privately and Mailchimp campaign sending is separate from transactional SMTP.

Each submitted artist revision queues one curator email to the configured review inbox. The production inbox is `artsouthwest1@gmail.com`. A link opens the specific submission after curator sign-in. Keep the email free of draft content and preserve the curator’s approval, correction and publication checks. Use the existing Gmail SMTP configuration through Render. Never print passwords, queue payloads, review sessions or recovery links.

Keep the live pair separate from the MVP2 rehearsal. `catalog-release.txt` pins the full catalog SHA. After a pin change, build the exact GitHub revision and verify the bundled catalog, intake form, staff routes, migration behavior and rollback. Use fictional data and isolated storage for staging. Exercise approval, rejection, resubmission and private media checks when changing review. Keep newsletter sends and sponsor checkout off until their own rehearsal. Artwork checkout requires separate seller and finance checks.
