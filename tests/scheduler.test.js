import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RequestScheduler, RequestBudget, parseRetryAfter, classifyStatus } from '../background/request-scheduler.js';

const res = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

const noSleep = async () => {};
const make = (fetchImpl, o = {}) => new RequestScheduler({ fetchImpl, sleep: noSleep, random: () => 0.5, ...o });

test('parses Retry-After seconds and HTTP dates', () => {
  assert.equal(parseRetryAfter('3'), 3000);
  const now = Date.parse('2026-12-15T00:00:00Z');
  assert.equal(parseRetryAfter('Tue, 15 Dec 2026 00:00:10 GMT', now), 10000);
  assert.equal(parseRetryAfter('garbage'), null);
  assert.equal(parseRetryAfter(null), null);
});

test('classifies HTTP status codes', () => {
  assert.equal(classifyStatus(400), 'bad_request');
  assert.equal(classifyStatus(401), 'auth');
  assert.equal(classifyStatus(403), 'forbidden');
  assert.equal(classifyStatus(404), 'not_found');
  assert.equal(classifyStatus(429), 'rate_limited');
  assert.equal(classifyStatus(503), 'server');
});

test('returns parsed JSON on success', async () => {
  const s = make(async () => res(200, { ok: 1 }));
  assert.deepEqual(await s.request({ url: 'https://x/1' }), { ok: 1 });
  assert.equal(s.stats.completed, 1);
});

test('retries 5xx with backoff, then succeeds', async () => {
  let n = 0;
  const waits = [];
  const s = make(async () => (n++ < 2 ? res(503, {}) : res(200, { ok: true })), { sleep: async (ms) => waits.push(ms) });
  assert.deepEqual(await s.request({ url: 'https://x' }), { ok: true });
  assert.equal(n, 3);
  assert.equal(waits.length, 2);
  assert.ok(waits[1] > waits[0], 'exponential backoff');
});

test('does not retry permanent errors (400/401/403/404)', async () => {
  for (const status of [400, 401, 403, 404]) {
    let n = 0;
    const s = make(async () => {
      n++;
      return res(status, { errors: [{ code: 1 }] });
    });
    await assert.rejects(s.request({ url: `https://x/${status}` }), (e) => e.status === status);
    assert.equal(n, 1, `status ${status} attempted once`);
  }
});

test('honours Retry-After on 429 and sets a global cooldown', async () => {
  let n = 0;
  let clock = 1000;
  const waits = [];
  const s = make(async () => (n++ === 0 ? res(429, {}, { 'retry-after': '2' }) : res(200, { ok: 1 })), {
    now: () => clock,
    sleep: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
  });
  assert.deepEqual(await s.request({ url: 'https://x' }), { ok: 1 });
  assert.deepEqual(waits, [2000]);
  assert.equal(s.stats.rateLimited, 1);
});

test('gives up with rate_limited after repeated 429s', async () => {
  const events = [];
  const s = make(async () => res(429, {}), { maxRateLimitRetries: 2, onEvent: (e) => events.push(e) });
  await assert.rejects(s.request({ url: 'https://x' }), (e) => e.kind === 'rate_limited');
  assert.equal(events.filter((e) => e.type === 'rate_limited').length, 3);
});

test('invalid JSON is reported, not thrown as a SyntaxError', async () => {
  const s = make(async () => res(200, '<html>'));
  await assert.rejects(s.request({ url: 'https://x' }), (e) => e.kind === 'invalid_json');
});

test('network errors retry then fail with kind network', async () => {
  const s = make(async () => {
    throw new TypeError('Failed to fetch');
  }, { maxRetries: 2 });
  await assert.rejects(s.request({ url: 'https://x' }), (e) => e.kind === 'network');
  assert.equal(s.stats.retried, 2);
});

test('times out slow requests', async () => {
  const s = make((url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))), {
    timeoutMs: 20,
    maxRetries: 0,
  });
  await assert.rejects(s.request({ url: 'https://x' }), (e) => e.kind === 'timeout');
});

test('external AbortSignal cancels without retrying', async () => {
  const ac = new AbortController();
  const s = make((url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))));
  const p = s.request({ url: 'https://x', signal: ac.signal });
  ac.abort();
  await assert.rejects(p, (e) => e.kind === 'aborted');
});

test('deduplicates identical in-flight requests', async () => {
  let n = 0;
  const s = make(async () => {
    n++;
    await new Promise((r) => setTimeout(r, 5));
    return res(200, { v: 1 });
  });
  const [a, b] = await Promise.all([s.request({ url: 'https://x' }), s.request({ url: 'https://x' })]);
  assert.deepEqual(a, b);
  assert.equal(n, 1);
  assert.equal(s.stats.deduped, 1);
});

test('enforces the concurrency limit', async () => {
  let active = 0;
  let peak = 0;
  const s = make(async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return res(200, {});
  }, { concurrency: 2 });
  await Promise.all(Array.from({ length: 8 }, (_, i) => s.request({ url: `https://x/${i}` })));
  assert.equal(peak, 2);
});

test('budget stops requests once exhausted and counts every attempt', async () => {
  const budget = new RequestBudget(2);
  const s = make(async () => res(200, {}));
  await s.request({ url: 'https://x/1', onNetworkAttempt: () => budget.consume() });
  await s.request({ url: 'https://x/2', onNetworkAttempt: () => budget.consume() });
  await assert.rejects(s.request({ url: 'https://x/3', onNetworkAttempt: () => budget.consume() }), (e) => e.kind === 'budget');
  assert.equal(budget.used, 2);
});

test('CSRF: retries a 403 once with the x-csrf-token supplied by Roblox', async () => {
  const seen = [];
  const s = make(async (url, init) => {
    seen.push(init.headers['x-csrf-token'] || null);
    return seen.length === 1 ? res(403, {}, { 'x-csrf-token': 'tok' }) : res(200, { ok: 1 });
  });
  await s.request({ url: 'https://x', method: 'POST', body: {}, credentials: 'include' });
  assert.deepEqual(seen, [null, 'tok']);
});
