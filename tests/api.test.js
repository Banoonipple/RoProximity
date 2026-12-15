import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RequestScheduler, RequestBudget } from '../background/request-scheduler.js';
import { createRobloxApi } from '../api/roblox-api.js';
import { TTLCache, MemoryBackend } from '../storage/cache.js';
import { parseUserInput, parseUserRecord, safeImageUrl, sanitizeSettings, buildSearchConfig } from '../utils/validation.js';
import { csvField, pathToText } from '../utils/formatting.js';

const res = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  text: async () => JSON.stringify(body),
});

function mockRoblox(handler) {
  const log = [];
  const fetchImpl = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    log.push({ url: String(url), method: init.method, credentials: init.credentials, body });
    return handler(new URL(url), init, body);
  };
  const scheduler = new RequestScheduler({ fetchImpl, sleep: async () => {}, maxRetries: 1 });
  const cache = new TTLCache(new MemoryBackend());
  return { api: createRobloxApi({ scheduler, cache }), log, cache };
}

test('friends/find pagination collects IDs only and stops at HasMore=false', async () => {
  const { api, log } = mockRoblox((u) => {
    const cursor = u.searchParams.get('cursor');
    assert.equal(u.searchParams.get('limit'), '50');
    if (!cursor) return res(200, { PreviousCursor: null, PageItems: [{ id: 2 }, { id: 3 }], NextCursor: 'c1', HasMore: true });
    return res(200, { PreviousCursor: 'c0', PageItems: [{ id: 3 }, { id: 4 }, { id: -1 }], NextCursor: null, HasMore: false });
  });
  const r = await api.connections.getFriendIds(1, {});
  assert.deepEqual(r, { ids: [2, 3, 4], complete: true, status: 'ok' });
  assert.equal(log.length, 2);
  assert.equal(log[0].credentials, 'include');
  assert.match(log[0].url, /^https:\/\/friends\.roblox\.com\/v1\/users\/1\/friends\/find/);
});

test('friend lists are cached', async () => {
  const { api, log } = mockRoblox(() => res(200, { PageItems: [{ id: 2 }], NextCursor: null, HasMore: false }));
  await api.connections.getFriendIds(1, {});
  const r = await api.connections.getFriendIds(1, {});
  assert.equal(r.fromCache, true);
  assert.equal(log.length, 1);
});

test('private / restricted friend lists are reported as inaccessible, not as errors', async () => {
  const { api } = mockRoblox(() => res(400, { errors: [{ code: 1, message: 'The target user is invalid or does not exist.' }] }));
  const r = await api.connections.getFriendIds(1, {});
  assert.equal(r.status, 'inaccessible');
  assert.equal(r.complete, false);
});

test('authentication failure propagates so the search can pause', async () => {
  const { api } = mockRoblox(() => res(401, {}));
  await assert.rejects(api.connections.getFriendIds(1, {}), (e) => e.kind === 'auth');
});

test('403 "Request Context Failure" (signed out) is treated as an auth problem', async () => {
  const { api } = mockRoblox(() => res(403, { errors: [{ code: 0, message: 'Request Context Failure: response code is not 200' }] }));
  await assert.rejects(api.connections.getFriendIds(1, {}), (e) => e.kind === 'auth');
});

test('unexpected friend response format is a failed (not crashed) lookup', async () => {
  const { api } = mockRoblox(() => res(200, { data: 'nope' }));
  const r = await api.connections.getFriendIds(1, {});
  assert.equal(r.status, 'failed');
});

test('pagination cursor loops are detected', async () => {
  const { api } = mockRoblox(() => res(200, { PageItems: [{ id: 2 }], NextCursor: 'same', HasMore: true }));
  const r = await api.connections.getFriendIds(1, {});
  assert.equal(r.reason, 'pagination loop');
});

test('verification uses POST /v1/users in batches of 100 with hasVerifiedBadge', async () => {
  const { api, log } = mockRoblox((u, init, body) => {
    assert.equal(u.href, 'https://users.roblox.com/v1/users');
    return res(200, {
      data: body.userIds.map((id) => ({ id, name: `u${id}`, displayName: `U${id}`, hasVerifiedBadge: id % 50 === 0 })),
    });
  });
  const ids = Array.from({ length: 250 }, (_, i) => i + 1);
  const r = await api.verification.checkVerification(ids, {});
  assert.equal(log.length, 3);
  assert.ok(log.every((l) => l.method === 'POST' && l.body.userIds.length <= 100 && l.credentials === 'omit'));
  assert.equal([...r.values()].filter((v) => v.verified).length, 5);
});

test('missing hasVerifiedBadge is unknown (null), and missing users are flagged', async () => {
  const { api } = mockRoblox(() => res(200, { data: [{ id: 1, name: 'a', displayName: 'A' }] }));
  const r = await api.users.getUsersByIds([1, 2], {});
  assert.equal(r.get(1).verified, null);
  assert.equal(r.get(2).missing, true);
});

test('malformed users response throws unexpected', async () => {
  const { api } = mockRoblox(() => res(200, { nope: true }));
  await assert.rejects(api.users.getUsersByIds([1], {}), (e) => e.kind === 'unexpected');
});

test('username resolution', async () => {
  const { api } = mockRoblox((u, init, body) => {
    assert.equal(u.pathname, '/v1/usernames/users');
    return res(200, { data: body.usernames.filter((n) => n !== 'ghost').map((n, i) => ({ requestedUsername: n, id: 100 + i, name: n, displayName: n, hasVerifiedBadge: false })) });
  });
  const p = await api.users.resolveUser(parseUserInput('Builderman'), {});
  assert.equal(p.id, 100);
  await assert.rejects(api.users.resolveUser(parseUserInput('ghost'), {}), (e) => e.kind === 'not_found');
});

test('authenticated user returns null when signed out', async () => {
  const { api } = mockRoblox(() => res(401, {}));
  assert.equal(await api.users.getAuthenticatedUser(), null);
});

test('headshots only accept https rbxcdn URLs', async () => {
  const { api } = mockRoblox(() =>
    res(200, {
      data: [
        { targetId: 1, state: 'Completed', imageUrl: 'https://tr.rbxcdn.com/abc/150/150/AvatarHeadshot/Png' },
        { targetId: 2, state: 'Completed', imageUrl: 'javascript:alert(1)' },
        { targetId: 3, state: 'Pending', imageUrl: null },
      ],
    }),
  );
  const m = await api.thumbnails.getHeadshots([1, 2, 3]);
  assert.deepEqual([...m.keys()], [1]);
});

test('API calls consume the request budget; cache hits do not', async () => {
  const { api } = mockRoblox(() => res(200, { PageItems: [], NextCursor: null, HasMore: false }));
  const budget = new RequestBudget(10);
  await api.connections.getFriendIds(1, { budget });
  await api.connections.getFriendIds(1, { budget });
  assert.equal(budget.used, 1);
});

test('input parsing', () => {
  assert.deepEqual(parseUserInput(' Builderman '), { kind: 'username', username: 'Builderman' });
  assert.deepEqual(parseUserInput('156'), { kind: 'id', id: 156 });
  assert.deepEqual(parseUserInput('https://www.roblox.com/users/156/profile'), { kind: 'id', id: 156 });
  assert.deepEqual(parseUserInput('@Roblox'), { kind: 'username', username: 'Roblox' });
  assert.equal(parseUserInput('<script>').kind, 'invalid');
  assert.equal(parseUserInput('_bad').kind, 'invalid');
  assert.equal(parseUserInput('').kind, 'invalid');
});

test('user record sanitization', () => {
  assert.equal(parseUserRecord({ id: 'x', name: 'a' }), null);
  const r = parseUserRecord({ id: 5, name: 'a‮b', displayName: '', hasVerifiedBadge: 'yes' });
  assert.equal(r.name, 'ab');
  assert.equal(r.displayName, 'ab');
  assert.equal(r.verified, null);
  assert.equal(safeImageUrl('http://tr.rbxcdn.com/x'), null);
  assert.equal(safeImageUrl('https://evil.com/x'), null);
});

test('settings are clamped and search configs derive from modes', () => {
  const s = sanitizeSettings({ concurrency: 99, deepMaxDepth: 0, theme: 'neon' });
  assert.equal(s.concurrency, 4);
  assert.equal(s.deepMaxDepth, 1);
  assert.equal(s.theme, 'dark');
  assert.equal(buildSearchConfig('quick', {}).maxDepth, 2);
  assert.equal(buildSearchConfig('standard', {}).maxDepth, 3);
  assert.equal(buildSearchConfig('deep', { deepMaxDepth: 5, requestBudget: 9000 }).maxDepth, 5);
  assert.ok(buildSearchConfig('quick', { requestBudget: 100 }).requestBudget <= 100);
});

test('CSV export escaping guards against formula injection', () => {
  assert.equal(csvField('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvField('a,b'), '"a,b"');
  assert.equal(pathToText([{ name: 'Me' }, { name: 'V', verified: true }]), 'Me → V ✓');
});
