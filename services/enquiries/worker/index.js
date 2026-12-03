const ORIGIN = 'https://maths.arijasad.com';
const RECIPIENT = 'arijasadmaths@gmail.com';
const BODY_LIMIT = 16384;
const YEAR = 365 * 86400000;
const RETRY_WINDOW = 23 * 3600000;
const MAX_ATTEMPTS = 12;
const SERVICES = new Set([
  'A Level Mathematics', 'Further Mathematics', 'TMUA preparation', 'STEP preparation',
  'ESAT mathematics preparation', 'Cambridge mathematics interview preparation',
  'Oxford mathematics interview preparation', 'Engineering interview preparation',
  'University mathematics', 'Maths challenges and Olympiads', 'Other mathematics support'
]);
const FIELDS = [
  ['name', 'Name', 160, true], ['email', 'Email', 254, true],
  ['service', 'Type of support', 100, true], ['message', 'Current preparation and goals', 8000, true],
  ['student_name', 'Student', 160], ['level', 'Year group or level', 200],
  ['location', 'Location or time zone', 200], ['frequency', 'Preferred lesson frequency', 200],
  ['deadline', 'Examination or deadline', 200]
];
const encoder = new TextEncoder();
const hex = buffer => Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('');
const digest = async text => hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
const emailValid = value => typeof value === 'string' && value.length <= 254 &&
  /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(value) && !/[\x00-\x1f\x7f]/.test(value);
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

function reply(data, status = 200, origin = null, extra = {}) {
  return new Response(data === null ? null : JSON.stringify(data), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Vary': 'Origin',
      ...(origin === ORIGIN ? { 'Access-Control-Allow-Origin': ORIGIN } : {}), ...extra }
  });
}

async function readBody(request) {
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json'))
    throw new HttpError(415, 'Please use the enquiry form or email directly.');
  if (Number(request.headers.get('content-length') || 0) > BODY_LIMIT)
    throw new HttpError(413, 'Please shorten your enquiry.');
  if (!request.body) throw new HttpError(400, 'Please complete the enquiry form.');
  const reader = request.body.getReader();
  const parts = []; let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > BODY_LIMIT) { await reader.cancel(); throw new HttpError(413, 'Please shorten your enquiry.'); }
    parts.push(value);
  }
  const body = new Uint8Array(size); let offset = 0;
  for (const part of parts) { body.set(part, offset); offset += part.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); }
  catch (_) { throw new HttpError(400, 'Please check your enquiry and try again.'); }
}

function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Invalid enquiry.');
  if (input._honey) throw new HttpError(400, 'Please email your enquiry directly.');
  if (typeof input.submission_id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.submission_id))
    throw new HttpError(400, 'Please refresh the page and try again.');
  const details = {};
  for (const [key, label, maximum, required] of FIELDS) {
    const value = input[key] === undefined ? '' : input[key];
    if (typeof value !== 'string' || value.length > maximum || (required && !value.trim()))
      throw new HttpError(400, 'Please check: ' + label + '.');
    details[key] = value.trim();
  }
  if (!emailValid(details.email)) throw new HttpError(400, 'Please enter a valid email address.');
  if (!SERVICES.has(details.service)) throw new HttpError(400, 'Please choose a type of support.');
  return { id: input.submission_id.toLowerCase(), details };
}

async function rateLimit(db, request, secret, now) {
  // Cloudflare supplies this header. Do not trust a caller-supplied forwarding chain.
  const address = request.headers.get('cf-connecting-ip');
  if (!address) throw new HttpError(503, 'Please email your enquiry directly while the form is unavailable.');
  const hour = Math.floor(now / 3600000);
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bucket = hour + ':' + hex(await crypto.subtle.sign('HMAC', key, encoder.encode(hour + ':' + address)));
  // Atomic increments prevent concurrent requests bypassing the limit. No raw IP is stored.
  const results = await db.batch([
    db.prepare('INSERT INTO rate_limits (bucket, count, expires_at) VALUES (?, 1, ?) ON CONFLICT(bucket) DO UPDATE SET count = count + 1 RETURNING count')
      .bind(bucket, (hour + 2) * 3600000),
    db.prepare('INSERT INTO rate_limits (bucket, count, expires_at) VALUES (?, 1, ?) ON CONFLICT(bucket) DO UPDATE SET count = count + 1 RETURNING count')
      .bind('global:' + hour, (hour + 2) * 3600000)
  ]);
  if (results[0].results[0].count > 10 || results[1].results[0].count > 100)
    throw new HttpError(429, 'Please email your enquiry directly, or try again later.');
}

async function safeBackground(task) {
  try { await task; } catch (_) { /* Saved records and expired claims remain available to the retry job. Never log enquiry details. */ }
}

export function createWorker({ send = (...args) => fetch(...args), now = () => Date.now() } = {}) {
  async function notify(env, id) {
    const stamp = now();
    if (!env.RESEND_API_KEY || !emailValid(env.MAIL_FROM)) {
      await env.DB.prepare("UPDATE enquiries SET last_error = 'mail_configuration_missing' WHERE id = ? AND notification_status = 'pending'").bind(id).run();
      return;
    }
    const token = crypto.randomUUID();
    const record = await env.DB.prepare(`UPDATE enquiries SET
        notification_status = 'sending', notification_attempts = notification_attempts + 1,
        first_attempt_at = COALESCE(first_attempt_at, ?), claim_until = ?, claim_token = ?
      WHERE id = ? AND expires_at > ? AND next_attempt_at <= ?
        AND notification_attempts < ? AND (first_attempt_at IS NULL OR first_attempt_at > ?)
        AND (notification_status = 'pending' OR (notification_status = 'sending' AND claim_until <= ?))
      RETURNING *`).bind(stamp, stamp + 60000, token, id, stamp, stamp, MAX_ATTEMPTS, stamp - RETRY_WINDOW, stamp).first();
    if (!record) return;
    let payload = record.mail_payload;
    if (!payload) {
      const details = JSON.parse(record.details_json);
      payload = JSON.stringify({
        from: env.MAIL_FROM, to: [RECIPIENT], reply_to: details.email,
        subject: 'New tuition enquiry: ' + details.service,
        text: 'Enquiry reference: ' + id + '\nSaved: ' + new Date(record.created_at).toISOString() + '\n\n' +
          FIELDS.filter(([key]) => details[key]).map(([key, label]) => label + ': ' + details[key]).join('\n\n')
      });
      // Freeze the payload so retries keep the same idempotency key AND email content.
      await env.DB.prepare('UPDATE enquiries SET mail_payload = ? WHERE id = ? AND claim_token = ?').bind(payload, id, token).run();
    }
    const controller = new AbortController();
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error('mail_timeout')); }, 10000);
      });
      const request = (async () => {
        const response = await send('https://api.resend.com/emails', {
          method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY,
            'Content-Type': 'application/json', 'Idempotency-Key': 'enquiry/' + id },
          body: payload, signal: controller.signal
        });
        if (!response.ok) throw new Error('mail_http_' + response.status);
        const result = await response.json();
        if (!result || typeof result.id !== 'string' || result.id.length > 200) throw new Error('mail_invalid_ack');
        return result.id;
      })();
      const mailId = await Promise.race([request, deadline]);
      // "accepted" means the provider accepted the email, not proof of inbox delivery.
      await env.DB.prepare(`UPDATE enquiries SET notification_status = 'accepted', mail_id = ?,
        mail_accepted_at = ?, claim_until = 0, claim_token = NULL, last_error = NULL
        WHERE id = ? AND claim_token = ?`).bind(mailId, now(), id, token).run();
    } catch (error) {
      const reason = /^mail_(timeout|http_[0-9]{3}|invalid_ack)$/.test(error.message) ? error.message : 'mail_send_failed';
      const exhausted = record.notification_attempts >= MAX_ATTEMPTS;
      await env.DB.prepare(`UPDATE enquiries SET notification_status = ?, next_attempt_at = ?,
        claim_until = 0, claim_token = NULL, last_error = ? WHERE id = ? AND claim_token = ?`)
        .bind(exhausted ? 'needs_review' : 'pending', now() + Math.min(3600000, 60000 * 2 ** (record.notification_attempts - 1)), reason, id, token).run();
    } finally { clearTimeout(timer); }
  }

  async function maintain(env) {
    const stamp = now();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM rate_limits WHERE expires_at <= ?').bind(stamp),
      env.DB.prepare('DELETE FROM enquiries WHERE expires_at <= ?').bind(stamp),
      env.DB.prepare(`UPDATE enquiries SET notification_status = 'needs_review', last_error = 'retry_window_exhausted'
        WHERE notification_status IN ('pending', 'sending') AND claim_until <= ?
          AND (notification_attempts >= ? OR first_attempt_at <= ?)`)
        .bind(stamp, MAX_ATTEMPTS, stamp - RETRY_WINDOW)
    ]);
    const due = await env.DB.prepare(`SELECT id FROM enquiries WHERE expires_at > ? AND next_attempt_at <= ?
      AND (notification_status = 'pending' OR (notification_status = 'sending' AND claim_until <= ?))
      ORDER BY created_at LIMIT 10`).bind(stamp, stamp, stamp).all();
    // Keep each scheduled invocation bounded and avoid a burst of concurrent mail requests.
    for (const row of due.results) await notify(env, row.id);
  }

  async function authorized(request, env) {
    if (!env.OPS_TOKEN || env.OPS_TOKEN.length < 32) return false;
    const supplied = request.headers.get('authorization') || '';
    if (supplied.length > 512) return false;
    const a = await digest(supplied), b = await digest('Bearer ' + env.OPS_TOKEN);
    let difference = 0;
    for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return difference === 0;
  }

  function isOwner(request, env) {
    const email = (request.headers.get('oai-authenticated-user-email') || '').toLowerCase();
    return !!request.headers.get('oai-authenticated-user-id') &&
      (env.OWNER_EMAILS || '').toLowerCase().split(',').map(value => value.trim()).includes(email);
  }

  async function mcp(request, env) {
    let input;
    try { input = await readBody(request); } catch (_) { return reply({ error: 'Invalid request' }, 400); }
    const result = value => reply({ jsonrpc: '2.0', id: input.id ?? null, result: value });
    const failure = (code, message) => reply({ jsonrpc: '2.0', id: input.id ?? null, error: { code, message } });
    if (input.method === 'server/discover') return result({ supportedVersions: ['2026-07-28'], capabilities: { tools: {} } });
    if (input.method === 'tools/list') return result({ tools: [
      { name: 'enquiry_health', description: 'Owner only: count saved tuition enquiries by email-notification state. Contains no enquiry contents.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, openWorldHint: false } },
      { name: 'list_enquiries', description: 'Owner only: read the 20 most recent saved website enquiries, including contact details and notification state.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, openWorldHint: false } },
      { name: 'retry_enquiry_alerts', description: 'Owner only: retry due notification emails to the fixed tuition inbox and remove form copies whose 365-day retention has expired. Enquiries remain saved if emailing fails.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true } }
    ] });
    if (input.method !== 'tools/call') return failure(-32601, 'Method not found');
    if (!isOwner(request, env)) return failure(-32001, 'Owner authentication required');
    if (Object.keys(input.params?.arguments || {}).length) return failure(-32602, 'This tool takes no arguments');
    try {
      let data;
      if (input.params?.name === 'enquiry_health') {
        data = await env.DB.prepare('SELECT notification_status AS status, COUNT(*) AS count FROM enquiries GROUP BY notification_status').all();
      } else if (input.params?.name === 'list_enquiries') {
        const rows = await env.DB.prepare('SELECT id, created_at, details_json, notification_status, last_error FROM enquiries ORDER BY created_at DESC LIMIT 20').all();
        data = rows.results.map(row => ({ id: row.id, created_at: row.created_at, details: JSON.parse(row.details_json), notification_status: row.notification_status, last_error: row.last_error }));
      } else if (input.params?.name === 'retry_enquiry_alerts') {
        await maintain(env);
        data = { completed: true };
      } else return failure(-32601, 'Tool not found');
      return result({ content: [{ type: 'text', text: JSON.stringify(data) }] });
    } catch (_) { return result({ isError: true, content: [{ type: 'text', text: 'The operation could not be completed. Saved enquiries remain in the database.' }] }); }
  }

  return {
    async fetch(request, env, ctx) {
      const path = new URL(request.url).pathname;
      const origin = request.headers.get('origin');
      if (path === '/' && request.method === 'GET') return Response.redirect(ORIGIN + '/contact.html', 302);
      if (path === '/mcp' && request.method === 'POST') return mcp(request, env);
      if (path === '/health' && request.method === 'GET') return reply({ ok: true });
      if (path === '/ops/retry' && request.method === 'POST') {
        if (!await authorized(request, env)) return reply({ success: false }, 401);
        ctx.waitUntil(safeBackground(maintain(env)));
        return reply({ queued: true }, 202);
      }
      if (path !== '/api/enquiries') return reply({ success: false }, 404);
      if (origin !== ORIGIN) return reply({ success: false }, 403);
      if (request.method === 'OPTIONS') return reply(null, 204, origin, {
        'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600'
      });
      if (request.method !== 'POST') return reply({ success: false }, 405, origin, { Allow: 'POST, OPTIONS' });
      try {
        if (!env.DB || !env.RATE_LIMIT_SECRET || env.RATE_LIMIT_SECRET.length < 32)
          throw new HttpError(503, 'Please email your enquiry directly while the form is unavailable.');
        const { id, details } = validate(await readBody(request));
        const json = JSON.stringify(details);
        const hash = await digest(json);
        const stamp = now();
        const previous = await env.DB.prepare('SELECT payload_hash, expires_at FROM enquiries WHERE id = ?').bind(id).first();
        if (previous) {
          if (previous.payload_hash !== hash || previous.expires_at <= stamp)
            throw new HttpError(409, 'Please refresh the page before sending a different enquiry.');
          ctx.waitUntil(safeBackground(notify(env, id)));
          return reply({ success: true, saved: true, id }, 200, origin);
        }
        await rateLimit(env.DB, request, env.RATE_LIMIT_SECRET, stamp);
        // A single insert saves both the enquiry and its pending email state.
        // The read in the same transaction also handles concurrent retries safely.
        const saved = await env.DB.batch([
          env.DB.prepare(`INSERT INTO enquiries (id, payload_hash, details_json, created_at, expires_at)
            VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`).bind(id, hash, json, stamp, stamp + YEAR),
          env.DB.prepare('SELECT payload_hash, expires_at FROM enquiries WHERE id = ?').bind(id)
        ]);
        const receipt = saved[1].results[0];
        if (!receipt) throw new HttpError(503, 'We could not save your enquiry. Please email directly.');
        if (receipt.payload_hash !== hash) throw new HttpError(409, 'Please refresh the page before sending a different enquiry.');
        ctx.waitUntil(safeBackground(notify(env, id)));
        return reply({ success: true, saved: true, id }, 201, origin);
      } catch (error) {
        const status = error instanceof HttpError ? error.status : 503;
        const message = error instanceof HttpError ? error.message : 'We could not confirm that your enquiry was saved. Please email directly.';
        return reply({ success: false, message }, status, origin, status === 429 ? { 'Retry-After': '3600' } : {});
      }
    },
    scheduled(_controller, env, ctx) { ctx.waitUntil(maintain(env)); }
  };
}

export default createWorker();

