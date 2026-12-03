# Stored tuition enquiries

Status: prepared for ChatGPT Sites deployment; not yet connected to the public form. Source access and secure runtime settings are now available in the managed environment.

The public Contact page currently uses the guarded FormSubmit AJAX flow from commit `10d9b14840093d22aa648326ffb6c1567ca9dde1`. This service replaces that dependency only after its deployed submission and email delivery have been verified.

## Behaviour

- `POST /api/enquiries` accepts JSON from `https://maths.arijasad.com` and returns a receipt only after D1 commits the enquiry and pending notification state.
- The visitor's random UUID makes a retry safe after a lost response. A changed payload requires a new UUID. Concurrent requests cannot create two records with the same ID.
- Email is attempted immediately after storage, through Resend, to the fixed address `arijasadmaths@gmail.com`. Reply-To is the validated visitor email. Visitor input cannot change the destination or sender.
- Email failure leaves the enquiry saved. The owner-only retry tool processes due retries with backoff; link it to an hourly maintenance task after deployment. First alerts are attempted immediately and do not wait for that task. Claims prevent concurrent workers sending the same alert; a stable provider idempotency key protects uncertain attempts.
- After 12 attempts or 23 hours from the first attempt, automatic sending stops and the row is marked `needs_review`. This avoids retrying outside Resend's 24-hour deduplication window. The saved enquiry remains available in the owner's database dashboard.
- `accepted` means Resend accepted the email, not proof it reached the inbox. The end-to-end release test must check the actual tuition inbox.
- There is no public enquiry list or detail route. Inspect rows using the hosting provider's authenticated database dashboard. `/ops/retry` requires the independent operations secret and returns no enquiry contents.
- Validation, a honeypot, a 16 KiB streaming body limit and database-backed rate limits protect the endpoint. Per-IP limits use an hourly HMAC, never a stored raw IP. CORS is an origin restriction, not bot authentication.
- Maintenance removes form copies after 365 days and temporary rate-limit records after expiry. Configure the scheduled maintenance job before the website cutover. A public submission endpoint does not give the public access to enquiry records or the owner-only MCP tools.

## Configuration

Bind the private D1 database as `DB`. Apply `migrations/0001_enquiries.sql` before serving requests. Migrations are separate from request handling.

Set these values in the hosting provider's secure runtime settings, never in browser JavaScript, Git, PR comments, or chat:

| Name | Value |
| --- | --- |
| `RESEND_API_KEY` | Sending-only key restricted to the verified sending domain |
| `MAIL_FROM` | `enquiries@notify.arijasad.com`, after that subdomain is verified |
| `RATE_LIMIT_SECRET` | Independent cryptographically random value of at least 32 characters |
| `OPS_TOKEN` | Another independent cryptographically random value of at least 32 characters |

Verify `notify.arijasad.com` in Resend by adding the exact sending DNS records shown in that account. Do not replace the root domain's existing mail records. Receiving mail through Resend is unnecessary. Leave email open/click tracking disabled.

The worker trusts Cloudflare's `CF-Connecting-IP` header for rate limiting and fails closed without it. A different host must supply an equivalent authenticated address source before deployment; do not accept an arbitrary caller-supplied forwarding header.

## Deployment

The initial local source connection failed. The managed environment now opens the reserved project successfully. `.openai/hosting.json` binds D1 as `DB` and enables the owner-only MCP tools. `npm run db:generate` produces the Drizzle migrations used by Sites; `npm run build` creates the Worker artifact. Keep secrets in native Sites runtime settings.

The included `wrangler.example.jsonc` is a standalone Cloudflare Workers deployment route with a native five-minute cron. It contains a deliberately invalid database-ID placeholder and must be copied to the ignored `wrangler.jsonc` and filled with the provisioned D1 ID before use. This route requires the owner's Cloudflare account.

With the official Wrangler CLI installed and authenticated, from this directory:

```sh
wrangler d1 create arij-maths-enquiries
# Copy wrangler.example.jsonc to wrangler.jsonc and add the returned database ID.
wrangler d1 migrations apply DB --remote
wrangler secret put RESEND_API_KEY
wrangler secret put MAIL_FROM
wrangler secret put RATE_LIMIT_SECRET
wrangler secret put OPS_TOKEN
wrangler deploy
```

These commands are a prepared runbook, not a record of completed deployment. Do not add secrets to command arguments. If continuing with Sites instead, use the reserved project's supported source workflow, provision its DB binding and migrations, and configure an equivalent scheduled retry/retention job before cutover. The current Sites manifest binds `DB`; source and generated schema are ready for hosted migration.

## Website cutover

1. Verify a deployed test enquiry produces a private DB row before the mail attempt finishes, then verify the corresponding alert reaches `arijasadmaths@gmail.com`.
2. Check a repeated UUID does not create a second row or alert. Check an invalid origin and anonymous GET cannot read records. Check the scheduled retry job runs.
3. Set the Contact form's `data-enquiry-endpoint` to the verified HTTPS `/api/enquiries` endpoint and `data-enquiry-mode` to `stored`. The existing submission script checks the returned `saved` flag and matching UUID before redirecting.
4. Remove the FormSubmit action and hidden `_autoresponse`, `_template`, and `_subject` fields. Retain `_next` for the existing analytics return reference and `_honey` for spam protection. Do not leave a native form POST pointing at the JSON API: disable submission when JavaScript is unavailable and keep a direct email link visible with a `noscript` explanation.
5. Update the Contact disclosure and privacy notice to name the actual database host and Resend, explain storage separately from email notification, and document 365-day form-copy retention. Keep enquiry contents out of analytics. Review the thank-you page so it confirms storage without promising an automatic visitor email.
6. Publish the website cutover only after the real storage and inbox tests pass. Keep the tested timeout, copy and email fallback.

## Checks

```sh
node --check worker/index.js
node --test test/enquiries.test.js
```

Requires Node 24 for the built-in SQLite test harness. The tests use the generated Drizzle migration. Set `OWNER_EMAILS` in secure runtime settings to the verified owner email addresses; Sites supplies authenticated identity headers for MCP calls. The tests execute the actual schema and SQL against SQLite and replace only the remote mail service. They cover committed storage, transaction rollback, email failure, concurrent retries, ID conflicts, fixed recipients, scheduled retries, missing configuration, rate limits, public access restrictions, input limits, claim expiry, retention and operations authentication. They do not substitute for hosted D1, scheduled-trigger, browser, DNS or real inbox testing.

## Provider references

- [Cloudflare D1 batches are transactional](https://developers.cloudflare.com/d1/worker-api/d1-database/)
- [Resend's 24-hour idempotency window](https://resend.com/docs/dashboard/emails/idempotency-keys)
- [Verified sending domains and subdomains](https://resend.com/docs/dashboard/domains/introduction)

