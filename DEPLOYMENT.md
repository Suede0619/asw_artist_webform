# ArtSouthwest deployment

| Website | Live address |
|---|---|
| Public catalog and Taos day planner | [artsouthwest.com](https://artsouthwest.com/) |
| Artist invitation, intake and revisions | [artist.artsouthwest.com](https://artist.artsouthwest.com/?campaign=taos-artists) |
| Password-protected staff desk | [curator.artsouthwest.com](https://curator.artsouthwest.com/) |

Three DNS-only CNAME records in Cloudflare route to the Render service. Render manages their TLS certificates. Host-based route checks protect the artist and staff APIs. Artist and staff session cookies belong to their own hosts. The original campaign address redirects to the current invitation. An existing artist who opens the old form URL in the original browser can transfer a valid session once with a short-lived private link. The Render service reads and writes directly to Neon Postgres and private Object Storage.

## Verify a submission

1. Submit a fictional artist profile, portrait and three available works through a test origin linked to a Neon test branch. Save the receipt reference.
2. Open the staff desk, sign in, choose **Submissions**, and search by reference. The desk shows which storage backend it is using and counts stored photos.
3. Open the submission. Confirm the profile, availability and prices. Check that the portrait appears without a caption or separate permission prompt. Verify artwork previews, credits and permissions. Click a preview to inspect it at a larger size.
4. To approve a real submission, confirm editorial and image clearance, record the reason and choose **Publish**. The catalog gets the approved artist and artworks from `GET /api/catalog` on its next read. Sold works and withdrawals come down through the artist’s update flow.
5. For a database check, open the correct project and branch in [Neon Console](https://console.neon.tech/). Open **Tables** under **Postgres database**. Inspect `applications` for the saved record and `assets` for the photo records. `publications` contains approved catalog snapshots. Use the staff desk to see photos. The original bytes and display previews live in the private `uploads` bucket in **Object Storage**.

Keep the reviewer password in a password manager and in the Render service’s `REVIEWER_PASSWORD` secret. Add individual staff identities before expanding access to the team. Use the review desk for routine work and restrict raw Neon Console access to operators.

For temporary team access, set `REVIEWER_TEAM_ACCESS` to a 32-byte base64url token, a colon and the temporary password. Share the private `/review#team=<token>` link and the temporary password with the intended reviewers. The link and password are both required. Remove the temporary environment variable and redeploy to end new team sign-ins. Existing sessions expire after eight hours.

## Artist access and the first campaign

Collectors browse without signing in. Artists can begin intake without an account or early email check. They can return in the original browser, or choose **Save a private link** in the submission receipt or **Manage submission**. A saved link works once, expires after 180 days and grants the same submission on another device. Artists can create a new link after redeeming one. Published artists can use the same form to submit a revision. The current version stays visible until staff approve the revision.

Use `https://artist.artsouthwest.com/?campaign=taos-artists` for the invitation button. Send a Mailchimp test to an internal address first and verify the destination on a phone. Automated receipt and sign-in email need a verified transactional sender. Later, verify the artist's email with a link after intake and use it for passwordless access.

## Move the live SQLite records to Neon

1. Keep the current tunnel connector and its DNS records. Verify the backup path and target branch. Confirm you can open the current staff desk and the public HTTPS form. Record the current origin command and process ID for recovery.
2. Apply the Postgres schema with `npm run migrate:postgres` using the direct database connection. Rehearse against a separate Neon branch with fictional data. Verify the private bucket, consent, publication and withdrawal.
3. Arrange a short read/write maintenance window. Stop the current origin and make a fresh private SQLite snapshot with `DATA_DIR=./data/callback-intake npm run backup -- backups/pre-neon-cutover`. Run `npm run import:sqlite -- backups/pre-neon-cutover` to check the snapshot and every referenced file locally.
4. Confirm you are using the expected Neon branch and server credentials. With the old origin stopped, run `DATA_DIR=./data/callback-intake npm run import:sqlite -- backups/pre-neon-cutover --apply`. The script retains record, session and asset IDs. It verifies both stored images for every asset and stops on conflicting rows or image bytes. The source stays intact. If the source uses a configured queue key, give the import and runtime that same key privately.
5. Build the catalog, set `CATALOG_DIR` to its output and start the new origin with `npm run start:domains`. Verify each hostname on loopback before pointing all three tunnel ingress routes at that origin. The service disables email links until SMTP is configured.
6. Verify HTTPS, the saved reference and its images, callback queue, anonymous access restrictions, and a new test draft against the live service. Smoke-test before reopening invitations. If verification fails before accepting new Neon writes, stop the new origin and restart the recorded SQLite origin. If Neon has received new writes, pause writes and reconcile those records before rolling back.

Build `production-release` in [the website repository](https://github.com/Suede0619/sw-arts-website). The apex renders browse pages on the server and refreshes its approved feed after a curator decision, a sale or a withdrawal. It serves fingerprinted catalog assets with long cache lifetimes. The old `/discover/` path redirects to the catalog home.

Venue photo references live in the catalog. The hosted build reads the corresponding WebP files from `media/venue-photos/` in the private Object Storage bucket and verifies their fingerprints. To remove a photo, remove its listing’s `image` field, pin the new catalog commit and deploy. Delete the released copy from Object Storage when it has no active references and remove any obsolete deployment from rollback circulation. Keep the source and permission record in the private archive.

## Always-on hosting

The live Render service is `artsouthwest-web` in Ohio. The [Blueprint](render.yaml) records its Node runtime, build and health check settings. A build pulls the catalog revision pinned in `catalog-release.txt`. The server starts after verifying the Neon schema and reading the published catalog. The service uses the 512 MB compute plan at $7 per month. On Hobby, the third custom domain adds $0.25 per month before usage charges. [Render pricing](https://render.com/pricing) · [Custom domain pricing](https://render.com/docs/custom-domains).

For a replacement deployment, use the following sequence.

1. Provision the Node web service from the intake repository's `main` branch and use the compute and runtime settings in the Blueprint.
2. Set the existing production `DATABASE_URL`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `REVIEWER_PASSWORD` and `MAIL_QUEUE_KEY` in Render’s secret settings. Use the current deployed reviewer password and encryption key so the change of host preserves the staff workflow. Leave `MAIL_DISABLED=1` until a verified sender is configured.
3. Verify the staged service is healthy at `/healthz`. Snapshot the three live DNS records. Attach the custom domains to the replacement service and switch each existing CNAME to the new Render hostname with Cloudflare proxying off. Verify TLS and a response from the new origin before switching the next host. Restore the saved record if a check fails. The first cutover kept a private DNS snapshot and the prior Mac tunnel available for rollback. [Render Cloudflare instructions](https://render.com/docs/configure-cloudflare-dns).
4. Recheck each domain over TLS. On the catalog, confirm the first HTML response contains the visible sections. On intake and review, confirm origin checks, uploads, approved content, private image access and one-time links. Use fictional test records and clean them up afterward.
5. When adding email, configure `SMTP_URL`, `MAIL_FROM` and `REPLY_TO`, then set `MAIL_DISABLED=0` and test delivery. Add named staff access before sharing the desk broadly.

### Curator email before artist invitations

Production queues an alert for the ArtSouthwest curator inbox when an artist submits a new profile or sends a revised submission. Set `REVIEW_NOTIFICATION_EMAIL` if a staging or production environment needs a different destination. The link opens the specific submission after staff sign-in. Email contains a link and instructions only. Curators review permissions and choose **Approve and publish** or **Reject and request changes**. A rejected revision leaves the earlier approved version visible.

On staging, route both the artist receipt and review alert to test recipients. Confirm delivery, signed-out sign-in and direct navigation, correction note, resubmission alert, and publication. If mail is disabled, curator alerts are held in the outbox. The curator can continue reviewing in the desk. Before enabling a newly configured mail worker, inspect the queue for any older alerts and confirm where they will be delivered. Review failed alerts under **Email queue**.

GitHub holds the source and GitHub Pages serves the design prototype. The live app uses Node for image processing, sessions, review and the mail worker. A static-only deployment would cover browsing pages. [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits).

### Spark route ranking

Spark first builds routes from published schedules, travel estimates and available stops. With two or more choices it can ask GPT-6 Luna for one of the supplied IDs. Only the catalog controls stops and times. The request includes the visitor's typed preference, interests, travel mode, hours and up to eight candidate routes. It omits account data and GPS fields. Keep personal information out of the preference field.

1. Start on practice. Use the matching Neon branch's [AI Gateway origin and server token](https://neon.com/docs/ai-gateway/authentication). Limit the token to `ai_gateway:invoke`. Save `NEON_AI_GATEWAY_BASE_URL` (the HTTPS origin without a path) and `NEON_AI_GATEWAY_TOKEN` under the service's private [Render environment settings](https://render.com/docs/configure-environment-variables). Keep credentials out of Git, client builds and logs.
2. Deploy that service. Open `/routes` in Taos and Santa Fe. Choose an eight-hour visit starting at 10 a.m. on an open day and request lunch. Check for `mode: "ai"` from `/api/routes`, the AI-assisted label and a lunch stop. Confirm that a one-choice route stays in catalog mode. Verify simulated quota, invalid answer and timeout cases with the server tests.
3. After practice passes, repeat with the production branch and separate token. Monitor [Neon credits](https://neon.com/docs/ai-gateway/prepaid-credits). Each environment allows up to 60 ranking attempts per day. Provider failures and invalid choices fall back to the catalog within the request's 8.5-second model timeout.
4. To disable ranking, remove both gateway settings and any `ITINERARY_OPENAI_API_KEY`, then deploy. Direct OpenAI remains optional when both gateway settings are absent. Never use a Neon credential in the direct OpenAI field.

SQLite backups and retention scripts apply to the local SQLite source. For hosted Neon, check the plan’s restore window, schedule secured database exports, and back up the private object bucket separately before real intake volume increases. Test a restore of a record and its media together.

## Venue rotation in rehearsal

Apply migration 11 with `npm run migrate:postgres` using the direct rehearsal connection before starting a catalog that exposes `directoryRosters`. The additive `directory_rosters` table contains the directory key, publication time and sorted public venue IDs. Startup records only membership changes, then reconstructs each schedule in memory. Page requests do not write to this table.

Check both cities across Galleries, Experiences, Dining and Lodging. Only gallery pages have a spotlight. If rollback is needed, redeploy the previous paired revision and retain the roster history for the next release.

## Image credits

Run `npm run migrate:postgres` on the direct rehearsal connection before deploying the paired catalog with migration 13. The additive `photo_credits` table is private. The domain server reads the catalog’s `photo-credits.json` outside the public directory at startup. It joins the exact packaged event files to the organizer manifest and stores one row per image path. A missing event record stops startup. Keep the table when rolling back the service pair.

For older uploads, match original IDs against the application, saved versions, approved submissions and editorial records. Preserve supplied credit text and read only credit fields from the original file. Use `recordUpload` in `server/photo-credits.mjs` to fill missing rows. Check every asset, editorial image and collector upload against its canonical media path. Confirm zero missing paths and zero empty credits before repeating on production. A source record identifies who supplied the image. It leaves the photographer unknown until verified. Check required credit placement, licenses and permissions independently.

New uploads store any embedded attribution with the file record. Artist and editorial edits can supply a separate credit. The public directory uses approved text only. Never expose original file metadata or private drafts through that page.
