const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'enquiry-form.js'), 'utf8');

function harness(fetch, mode = 'legacy', withAbort = true, withCrypto = true) {
  const pendingKey = 'arij_maths_pending_enquiry_v2';
  const records = new Map();
  const listeners = new Map();
  const nodes = {};
  const timers = new Map();
  const calls = [], redirects = [], copied = [];
  let nextTimer = 0, uuid = 0, analyticsSubmits = 0;
  function node(id) {
    const value = { hidden: true, dataset: {}, textContent: '', disabled: false,
      addEventListener(type, fn) { const key = id + ':' + type; listeners.set(key, [...(listeners.get(key) || []), fn]); },
      setAttribute(name, value) { this[name] = value; }, focus() { this.focused = true; } };
    nodes[id] = value;
    return value;
  }
  const form = node('#enquiry-form-fields');
  const status = node('#enquiry-status');
  const email = node('#enquiry-email-fallback');
  const copy = node('#copy-enquiry');
  const copyStatus = node('#copy-status');
  const submit = node('submit');
  const next = node('next');
  next.value = 'https://maths.arijasad.com/thank-you.html';
  form.dataset = { enquiryEndpoint: 'https://formsubmit.co/ajax/arijasadmaths@gmail.com', enquiryMode: mode };
  form.data = { name: 'Test parent', email: 'test@example.org', service: 'Oxford mathematics interview preparation', message: 'Help with interview problems', _honey: '', _next: next.value, _autoresponse: 'Receipt' };
  form.querySelector = (selector) => selector === '[name="_next"]' ? next : submit;
  form.checkValidity = () => true;
  form.reportValidity = () => { form.reported = true; };
  const document = node('document');
  document.querySelector = (selector) => nodes[selector];
  // The existing site.js listener runs first at document level.
  document.addEventListener('submit', (event) => {
    if (event.defaultPrevented) return;
    analyticsSubmits++;
    records.set(pendingKey, 'pending-' + analyticsSubmits);
    next.value = 'https://maths.arijasad.com/thank-you.html?enquiry_return=pending-' + analyticsSubmits;
  });
  const window = { sessionStorage: { removeItem: key => records.delete(key) },
    location: { assign: url => redirects.push(url) },
    crypto: withCrypto ? { randomUUID: () => '12345678-1234-4234-8234-' + String(++uuid).padStart(12, '0') } : undefined,
    setTimeout(fn, ms) { assert.equal(ms, 15000); timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout(id) { timers.delete(id); } };
  if (fetch) window.fetch = (...args) => { calls.push(args); return fetch(...args); };
  class FormData { constructor(f) { this.data = { ...f.data, _next: next.value }; } forEach(fn) { Object.entries(this.data).forEach(([k,v]) => fn(v,k)); } }
  vm.runInNewContext(source, { document, window, FormData, AbortController: withAbort ? AbortController : undefined,
    navigator: { clipboard: { writeText: async text => copied.push(text) } }, console });
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  async function send() {
    const event = { target: form, defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
    for (const fn of listeners.get('#enquiry-form-fields:submit') || []) fn(event);
    if (!event.stopped) for (const fn of listeners.get('document:submit') || []) fn(event);
    await flush();
    return event;
  }
  return { form, status, email, copy, copyStatus, submit, next, records, calls, redirects, copied, timers, send, flush,
    analyticsSubmits: () => analyticsSubmits,
    async expire() { for (const fn of [...timers.values()]) fn(); await flush(); },
    async clickCopy() { for (const fn of listeners.get('#copy-enquiry:click') || []) await fn(); } };
}
const ok = (result = { success: 'true', message: 'Form successfully submitted' }) => ({ ok: true, json: async () => result });

test('provider acknowledgement redirects with the existing analytics reference', async () => {
  const h = harness(async () => ok());
  await h.send();
  assert.equal(h.redirects[0], h.next.value);
  assert.equal(h.records.size, 1);
  assert.equal(h.status.dataset.state, 'success');
  assert.equal(h.submit.disabled, true);
  const data = JSON.parse(h.calls[0][1].body);
  assert.equal(data.service, 'Oxford mathematics interview preparation');
  assert.equal(data._next, undefined);
  assert.equal(data._autoresponse, undefined);
});
for (const [label, response] of [
  ['HTTP failure', { ok: false }],
  ['provider rejection', ok({ success: false })],
  ['malformed response', { ok: true, json: async () => { throw Error('invalid'); } }],
  ['activation required', ok({ success: true, message: 'Please activate your form' })],
  ['missing acknowledgement', ok({})]
]) test(label + ' preserves details and offers email without a success redirect', async () => {
  const h = harness(async () => response);
  const before = { ...h.form.data };
  await h.send();
  assert.equal(h.status.dataset.state, 'error');
  assert.deepEqual(h.form.data, before);
  assert.equal(h.submit.disabled, false);
  assert.equal(h.copy.hidden, false);
  assert.equal(h.redirects.length, 0);
  assert.equal(h.records.size, 0);
  assert.equal(h.calls.length, 1);
});

test('a hung request times out, including without AbortController; a late result cannot redirect', async () => {
  for (const withAbort of [true, false]) {
    let resolve;
    const h = harness(() => new Promise(r => { resolve = r; }), 'legacy', withAbort);
    await h.send();
    assert.equal(h.submit.disabled, true);
    await h.expire();
    assert.equal(h.status.dataset.state, 'error');
    assert.equal(h.submit.disabled, false);
    assert.equal(h.records.size, 0);
    resolve(ok());
    await h.flush();
    assert.equal(h.redirects.length, 0);
    assert.equal(h.calls.length, 1);
  }
});

test('a stalled response body also times out', async () => {
  const h = harness(async () => ({ ok: true, json: () => new Promise(() => {}) }));
  await h.send(); await h.expire();
  assert.equal(h.status.dataset.state, 'error');
  assert.equal(h.submit.disabled, false);
});

test('duplicate submits do not send twice or overwrite the confirmation reference', async () => {
  let resolve;
  const h = harness(() => new Promise(r => { resolve = r; }));
  await h.send(); const next = h.next.value;
  await h.send();
  assert.equal(h.calls.length, 1);
  assert.equal(h.next.value, next);
  assert.equal(h.analyticsSubmits(), 1);
  resolve(ok()); await h.flush(); await h.send();
  assert.equal(h.calls.length, 1);
});

test('email and copy fallbacks include the typed enquiry', async () => {
  const h = harness(async () => { throw Error('offline'); });
  await h.send(); await h.clickCopy();
  assert.match(decodeURIComponent(h.email.href), /Oxford mathematics interview preparation/);
  assert.match(h.copied[0], /Help with interview problems/);
  assert.doesNotMatch(h.copied[0], /_honey|_next/);
});

test('honeypot and invalid fields do not submit', async () => {
  const h = harness(async () => ok()); h.form.data._honey = 'spam';
  await h.send(); assert.equal(h.calls.length, 0);
  h.form.data._honey = ''; h.form.checkValidity = () => false;
  await h.send(); assert.equal(h.calls.length, 0); assert.equal(h.form.reported, true);
});

test('without fetch the normal form action remains available', async () => {
  const h = harness(null); const event = await h.send();
  assert.equal(event.defaultPrevented, false);
});

test('stored mode needs a matching saved receipt and reuses its ID on retry', async () => {
  let attempt = 0;
  const h = harness(async (_url, options) => {
    const data = JSON.parse(options.body);
    return ok({ success: true, saved: ++attempt > 1, id: data.submission_id });
  }, 'stored');
  await h.send(); assert.equal(h.redirects.length, 0);
  await h.send(); assert.equal(h.redirects.length, 1);
  assert.equal(JSON.parse(h.calls[0][1].body).submission_id, JSON.parse(h.calls[1][1].body).submission_id);
});

test('stored mode offers direct email and blocks native submission when required APIs are unavailable', async () => {
  for (const h of [harness(null, 'stored'), harness(async () => ok(), 'stored', true, false)]) {
    assert.equal(h.submit.disabled, true);
    assert.match(h.status.textContent, /direct email/);
    const event = await h.send();
    assert.equal(event.defaultPrevented, true);
    assert.equal(h.calls.length, 0);
    assert.equal(h.analyticsSubmits(), 0);
  }
});

test('stored mode rejects a mismatched receipt and gives edited enquiries a new ID', async () => {
  const h = harness(async () => ok({ success: true, saved: true, id: 'wrong-id' }), 'stored');
  await h.send(); h.form.data.message = 'A different question'; await h.send();
  assert.equal(h.redirects.length, 0);
  assert.notEqual(JSON.parse(h.calls[0][1].body).submission_id, JSON.parse(h.calls[1][1].body).submission_id);
});

