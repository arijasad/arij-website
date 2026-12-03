# Stored tuition enquiries

The Contact page saves enquiries in Cloudflare D1 through ChatGPT Sites, then sends an immediate email alert through Resend. It no longer submits enquiries through FormSubmit.

## Production configuration

- Public form: https://maths.arijasad.com/contact.html
- Submission endpoint: https://arij-maths-enquiries.arijasad25.chatgpt.site/api/enquiries
- Sites project: `appgprj_6b10ae62c9e08191aa5f63f51ed9c96f`
- Backend source deployed as Sites version 2: `a8034641e94d24b2108b9e621827d25761ea70af`
- Database binding: `DB`
- Notification recipient: `arijasadmaths@gmail.com`
- Notification sender: `enquiries@notify.arijasad.com`
- Recovery schedule: `Automation_cf4ed421c2908191985c9beb551dc60d`, hourly at minute 10, Europe/London.

The schedule calls the owner-authenticated `retry_enquiry_alerts` tool, then checks `enquiry_health`. Initial notifications are attempted immediately; only failed alerts wait for recovery. The schedule also applies the existing retention policy and reports failures or records needing review. Its writer was exercised successfully before scheduling. The first scheduled invocation is due at 10:10 on 3 December 2026.

## Behaviour

- A submission receives a successful receipt only after the enquiry and pending notification state are committed to D1.
- A random UUID makes retries safe after a lost response. A changed payload requires a new UUID. Concurrent requests cannot create two records with the same ID.
- Email goes only to the fixed tuition inbox. Reply-To uses the validated visitor email; visitors cannot change the notification destination or sender.
- Email failure leaves the enquiry saved. A retryable outbox, expiring claims and a stable provider idempotency key prevent duplicate alerts during uncertain attempts.
- Automatic retries stop after 12 attempts or 23 hours from the first attempt. The row becomes `needs_review` and remains available to the owner. This avoids retrying outside Resend's 24-hour deduplication window.
- `accepted` means Resend accepted the email. It is not proof of inbox delivery.
- There is no public enquiry list or detail route. The connected owner-only tools provide counts, the latest 20 enquiries and recovery. The hosting database dashboard provides full owner access.
- `/ops/retry` requires a separate operations secret and returns no enquiry contents.
- Validation, a honeypot, a 16 KiB streaming body limit and database-backed rate limits protect the endpoint. Per-IP limits use an hourly HMAC; the database does not store raw IP addresses. CORS is an origin restriction, not bot authentication.
- Maintenance removes form copies after 365 days and expired rate-limit records.
- The browser waits at most 15 seconds for acknowledgement, preserves typed information on failure, and offers direct email and copying. It redirects only after a matching saved receipt. Without the required browser APIs or JavaScript, direct email remains available.
- The Oxford and Engineering options, prominent form placement and consent-based analytics remain in place. Enquiry contents are not sent to analytics.

## Secure runtime settings

Keep these values in native Sites runtime settings, never in browser JavaScript, Git, PR comments or chat:

| Name | Purpose |
| --- | --- |
| `RESEND_API_KEY` | Sending-only key restricted to the verified domain |
| `MAIL_FROM` | Verified notification sender |
| `RATE_LIMIT_SECRET` | Independent random value of at least 32 characters |
| `OPS_TOKEN` | Separate independent random operations secret |
| `OWNER_EMAILS` | Verified owner account email allowlist |

Sites supplies authenticated identity headers for MCP calls. Both an authenticated user ID and an allowlisted email are required. Public requests cannot supply those trusted headers. Cloudflare supplies `CF-Connecting-IP` for rate limiting; the worker fails closed without it.

## Deployment and maintenance

Reuse the existing project and its source repository. The Sites manifest binds D1 as the string `"DB"` and enables MCP. `npm run db:generate` produces the Drizzle migrations; `npm run build` includes them with the Worker artifact. Sites applies the generated schema during deployment. Never substitute the legacy SQL migration for the generated migration history in an existing database.

Push the exact backend source state before saving and publishing a Sites version. A frontend-only edit does not redeploy the backend. Preserve the public submission route and owner-only data access.

The standalone Cloudflare alternative is documented in `wrangler.example.jsonc`. It has a deliberately invalid database ID and must not be deployed unchanged. The production service described above uses Sites, not that alternative.

To investigate a missing alert, call `enquiry_health`, inspect the owner's saved record, then run `retry_enquiry_alerts` if appropriate. A `needs_review` record requires checking provider delivery before any manual resend. Do not rotate an idempotency key blindly.

## Validation

On 3 December 2026, a real public submission returned HTTP 201 with its matching saved receipt, was visible through the owner-only tool, and reached the tuition Gmail inbox. Gmail reported passing SPF and DKIM. Repeating the same submission returned HTTP 200; the database still held one record and Gmail held one corresponding alert. The recovery writer completed successfully.

Production access checks returned:
- approved-origin preflight: HTTP 204 with the exact allowed origin;
- GET on the submission endpoint: HTTP 405;
- invalid origin: HTTP 403;
- anonymous private MCP read: HTTP 401;
- attempted forged owner headers: HTTP 401.

The backend's 17 tests use the generated schema and real SQL against SQLite with mocked remote mail. The frontend's 15 submission tests and 20 analytics tests pass. They cover storage rollback, email failure, concurrent retries, ID conflicts, fixed recipients, recovery, missing configuration, rate limits, access restrictions, input limits, claim expiry, retention, stalled requests, duplicate submits and consent-based measurement.

Run with Node 24:

```sh
node --check worker/index.js
node --test test/enquiries.test.js
```

From the website root:

```sh
node --test scripts/enquiry-form.test.cjs scripts/site-analytics.test.cjs
```

## Provider references

- [Cloudflare D1 transactional batches](https://developers.cloudflare.com/d1/worker-api/d1-database/)
- [Resend idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys)
- [Verified sending domains](https://resend.com/docs/dashboard/domains/introduction)
