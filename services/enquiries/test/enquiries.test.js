import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { createWorker } from '../worker/index.js';

const migrationRoot = new URL('../drizzle/', import.meta.url);
const migration = readdirSync(migrationRoot).filter(name => name.endsWith('.sql')).sort()
  .map(name => readFileSync(new URL(name, migrationRoot), 'utf8')).join('\n');
const origin = 'https://maths.arijasad.com';
function valid() {
  return { submission_id: crypto.randomUUID(), name: 'Test parent', email: 'parent@example.org',
    service: 'Oxford mathematics interview preparation', message: 'Help with unfamiliar interview problems.',
    student_name: 'Test student', level: 'Year 13', location: 'UK', frequency: '', deadline: '', _honey: '' };
}
function harness(sender = async () => new Response(JSON.stringify({ id: 'mail-1' }))) {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec(migration);
  const db = { fail: null,
    prepare(sql) {
      const statement = { sql, parameters: [], bind(...parameters) { return { ...this, parameters }; },
        async first() { if (db.fail?.(sql)) throw Error('database unavailable'); return sqlite.prepare(sql).get(...this.parameters) || null; },
        async all() { if (db.fail?.(sql)) throw Error('database unavailable'); return { results: sqlite.prepare(sql).all(...this.parameters) }; },
        async run() { if (db.fail?.(sql)) throw Error('database unavailable'); return { meta: sqlite.prepare(sql).run(...this.parameters) }; } };
      return statement;
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(statement => {
          if (db.fail?.(statement.sql)) throw Error('database unavailable');
          return { success: true, results: sqlite.prepare(statement.sql).all(...statement.parameters) };
        });
        sqlite.exec('COMMIT'); return results;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    }
  };
  let clock = Date.parse('2026-12-02T23:00:00Z');
  const queue = [], sends = [];
  const worker = createWorker({ now: () => clock, send: async (...args) => { sends.push(args); return sender(...args); } });
  const env = { DB: db, RATE_LIMIT_SECRET: 'test-rate-secret-is-more-than-32-characters',
    OPS_TOKEN: 'test-operations-secret-is-over-32-characters', RESEND_API_KEY: 'test-key-not-a-secret', MAIL_FROM: 'enquiries@notify.example.org' };
  const ctx = { waitUntil(promise) { queue.push(promise); } };
  return { sqlite, db, worker, env, ctx, sends,
    advance(ms) { clock += ms; },
    rows() { return sqlite.prepare('SELECT * FROM enquiries').all(); },
    async drain() { while (queue.length) await Promise.all(queue.splice(0)); },
    submit(data = valid(), headers = {}) { return worker.fetch(new Request('https://backend.example/api/enquiries', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'CF-Connecting-IP': '192.0.2.10', ...headers }, body: JSON.stringify(data)
    }), env, ctx); },
    async scheduled() { worker.scheduled({}, env, ctx); while (queue.length) await Promise.all(queue.splice(0)); }
  };
}

test('saves a durable receipt before the email service responds', async () => {
  let release; const pending = new Promise(resolve => { release = resolve; });
  const h = harness(() => pending); const input = valid();
  const response = await h.submit(input);
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { success: true, saved: true, id: input.submission_id });
  assert.equal(h.rows().length, 1);
  assert.equal(JSON.parse(h.rows()[0].details_json).message, input.message);
  release(new Response(JSON.stringify({ id: 'saved-mail' }))); await h.drain();
  assert.equal(h.rows()[0].notification_status, 'accepted');
  assert.equal(h.rows()[0].mail_id, 'saved-mail');
});

test('a mail failure keeps the enquiry and a retryable outbox state', async () => {
  const h = harness(async () => new Response('private provider error', { status: 503 }));
  const response = await h.submit(); await h.drain();
  assert.equal(response.status, 201); assert.equal(h.rows().length, 1);
  assert.equal(h.rows()[0].notification_status, 'pending');
  assert.equal(h.rows()[0].last_error, 'mail_http_503');
  assert.equal(h.rows()[0].notification_attempts, 1);
});

test('database failures never acknowledge storage or send an alert', async () => {
  const h = harness(); const input = valid();
  h.db.fail = sql => sql.includes('INSERT INTO enquiries');
  assert.equal((await h.submit(input)).status, 503); await h.drain();
  assert.equal(h.rows().length, 0); assert.equal(h.sends.length, 0);
  h.db.fail = null;
  assert.equal((await h.submit(input)).status, 201); await h.drain();
  assert.equal(h.rows().length, 1); assert.equal(h.sends.length, 1);
});

test('a failed transaction rolls back even if insertion ran first', async () => {
  const h = harness(); let checks = 0;
  h.db.fail = sql => sql.startsWith('SELECT payload_hash') && ++checks === 2;
  assert.equal((await h.submit()).status, 503);
  assert.equal(h.rows().length, 0); assert.equal(h.sends.length, 0);
});

test('repeated and concurrent submissions save one record and send one alert', async () => {
  const h = harness(); const input = valid();
  const responses = await Promise.all([h.submit(input), h.submit(input)]); await h.drain();
  assert.ok(responses.every(response => response.ok));
  assert.equal(h.rows().length, 1); assert.equal(h.sends.length, 1);
  assert.equal((await h.submit(input)).status, 200); await h.drain();
  assert.equal(h.sends.length, 1);
});

test('an ID cannot be reused for a different enquiry', async () => {
  const h = harness(); const input = valid(); await h.submit(input); await h.drain();
  assert.equal((await h.submit({ ...input, message: 'Different details' })).status, 409);
  assert.equal(h.rows().length, 1);
  assert.equal(JSON.parse(h.rows()[0].details_json).message, input.message);
});

test('alerts use the fixed owner inbox and validated visitor Reply-To', async () => {
  const h = harness(); const input = { ...valid(), to: 'attacker@example.org', _subject: 'Unexpected subject' };
  await h.submit(input); await h.drain();
  const [url, options] = h.sends[0], email = JSON.parse(options.body);
  assert.equal(url, 'https://api.resend.com/emails');
  assert.deepEqual(email.to, ['arijasadmaths@gmail.com']);
  assert.equal(email.reply_to, input.email); assert.equal(email.from, h.env.MAIL_FROM);
  assert.match(email.subject, /^New tuition enquiry: /);
  assert.equal(options.headers['Idempotency-Key'], 'enquiry/' + input.submission_id);
  assert.equal(email.html, undefined);
});

test('a scheduled retry retains its payload and idempotency key', async () => {
  let calls = 0;
  const h = harness(async () => ++calls === 1 ? new Response('', { status: 500 }) : new Response(JSON.stringify({ id: 'retried' })));
  await h.submit(); await h.drain();
  h.env.MAIL_FROM = 'changed@notify.example.org'; h.advance(300000); await h.scheduled();
  assert.equal(h.sends.length, 2); assert.equal(h.rows()[0].notification_status, 'accepted');
  assert.equal(h.sends[0][1].body, h.sends[1][1].body);
  assert.equal(h.sends[0][1].headers['Idempotency-Key'], h.sends[1][1].headers['Idempotency-Key']);
});

test('missing mail credentials still saves the enquiry for recovery', async () => {
  const h = harness(); delete h.env.RESEND_API_KEY;
  assert.equal((await h.submit()).status, 201); await h.drain();
  assert.equal(h.sends.length, 0); assert.equal(h.rows()[0].notification_status, 'pending');
  assert.equal(h.rows()[0].last_error, 'mail_configuration_missing');
});

test('missing storage or rate protection fails closed', async () => {
  for (const key of ['DB', 'RATE_LIMIT_SECRET']) {
    const h = harness(); delete h.env[key];
    assert.equal((await h.submit()).status, 503); assert.equal(h.rows().length, 0);
  }
  const h = harness(); assert.equal((await h.submit(valid(), { 'CF-Connecting-IP': '' })).status, 503);
});

test('rate limits are atomic and do not retain raw IP addresses', async () => {
  const h = harness(); delete h.env.RESEND_API_KEY;
  const input = valid(); assert.equal((await h.submit(input)).status, 201);
  const responses = await Promise.all(Array.from({ length: 10 }, () => h.submit())); await h.drain();
  assert.equal(responses.filter(r => r.status === 201).length, 9);
  assert.equal(responses.filter(r => r.status === 429).length, 1);
  assert.equal(h.rows().length, 10);
  assert.equal((await h.submit(input)).status, 200); await h.drain();
  assert.doesNotMatch(JSON.stringify(h.sqlite.prepare('SELECT * FROM rate_limits').all()), /192\.0\.2\.10/);
});

test('only the website origin can submit and no public route reveals enquiries', async () => {
  const h = harness();
  for (const supplied of ['', 'https://evil.example', 'https://maths.arijasad.com.evil.example']) {
    const response = await h.submit(valid(), { Origin: supplied });
    assert.equal(response.status, 403); assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
  const preflight = await h.worker.fetch(new Request('https://backend.example/api/enquiries', { method: 'OPTIONS', headers: { Origin: origin } }), h.env, h.ctx);
  assert.equal(preflight.status, 204); assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.equal(preflight.headers.get('access-control-allow-credentials'), null);
  for (const path of ['/api/enquiries', '/api/enquiries/123', '/admin', '/enquiries', '/ops/retry']) {
    const response = await h.worker.fetch(new Request('https://backend.example' + path, { headers: { Origin: origin } }), h.env, h.ctx);
    assert.ok([404, 405].includes(response.status));
    assert.doesNotMatch(await response.text(), /Test parent|parent@example/);
  }
  assert.equal(h.rows().length, 0);
});

test('invalid and oversized enquiries are rejected before persistence', async () => {
  const h = harness();
  for (const changes of [ { name: '' }, { email: 'bad\r\nBcc: other@example.org' }, { service: 'Unknown' },
    { message: 'a'.repeat(8001) }, { student_name: {} }, { _honey: 'spam' }, { submission_id: 'not-a-uuid' } ]) {
    assert.equal((await h.submit({ ...valid(), ...changes })).status, 400);
  }
  assert.equal((await h.submit({ ...valid(), message: 'a'.repeat(17000) })).status, 413);
  assert.equal((await h.submit(valid(), { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal(h.rows().length, 0); assert.equal(h.sends.length, 0);
});

test('expired email claims retry, but uncertain sends stop before provider deduplication expires', async () => {
  const h = harness(); delete h.env.RESEND_API_KEY; await h.submit(); await h.drain();
  h.env.RESEND_API_KEY = 'test-key';
  h.sqlite.exec("UPDATE enquiries SET notification_status='sending', claim_until=0");
  await h.scheduled(); assert.equal(h.sends.length, 1); assert.equal(h.rows()[0].notification_status, 'accepted');
  h.sqlite.exec("UPDATE enquiries SET notification_status='sending', claim_until=0");
  h.advance(24 * 3600000); await h.scheduled();
  assert.equal(h.sends.length, 1); assert.equal(h.rows()[0].notification_status, 'needs_review');
  assert.equal(h.rows().length, 1);
});

test('scheduled maintenance expires stored copies and temporary rate-limit records', async () => {
  const h = harness(); await h.submit(); await h.drain();
  h.advance(366 * 86400000); await h.scheduled();
  assert.equal(h.rows().length, 0);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM rate_limits').get().n, 0);
});

test('manual retry requires the secret and never returns enquiry contents', async () => {
  const h = harness();
  for (const auth of ['', 'Bearer wrong']) {
    const response = await h.worker.fetch(new Request('https://backend.example/ops/retry', { method: 'POST', headers: { Authorization: auth } }), h.env, h.ctx);
    assert.equal(response.status, 401);
  }
  const response = await h.worker.fetch(new Request('https://backend.example/ops/retry', { method: 'POST', headers: { Authorization: 'Bearer ' + h.env.OPS_TOKEN } }), h.env, h.ctx);
  assert.equal(response.status, 202); assert.deepEqual(await response.json(), { queued: true }); await h.drain();
});

test('MCP enquiry reads and retries require the authenticated owner', async () => {
  const h = harness(); h.env.OWNER_EMAILS = 'owner@example.org';
  await h.submit(); await h.drain();
  async function call(name, headers = {}) {
    const response = await h.worker.fetch(new Request('https://backend.example/mcp', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } })
    }), h.env, h.ctx);
    return response.json();
  }
  for (const headers of [{}, { 'oai-authenticated-user-email': 'owner@example.org' },
    { 'oai-authenticated-user-id': 'other', 'oai-authenticated-user-email': 'stranger@example.org' }]) {
    for (const name of ['list_enquiries', 'enquiry_health', 'retry_enquiry_alerts']) {
      const result = await call(name, headers);
      assert.equal(result.error.code, -32001);
      assert.doesNotMatch(JSON.stringify(result), /Test parent|parent@example/);
    }
  }
  const owner = { 'oai-authenticated-user-id': 'owner-id', 'oai-authenticated-user-email': 'owner@example.org' };
  const list = await call('list_enquiries', owner);
  assert.equal(JSON.parse(list.result.content[0].text)[0].details.email, 'parent@example.org');
  const retry = await call('retry_enquiry_alerts', owner);
  assert.equal(JSON.parse(retry.result.content[0].text).completed, true);
  assert.equal(h.sends.length, 1);
});

