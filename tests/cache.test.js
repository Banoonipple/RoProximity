import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TTLCache, MemoryBackend } from '../storage/cache.js';
import { CheckpointStore, HistoryStore } from '../storage/checkpoints.js';

class KVBackend extends MemoryBackend {
  async get(store, key) {
    return (await this.getMany(store, [key]))[0];
  }
  async put(store, key, v) {
    return this.putMany(store, [[key, v]]);
  }
  async all(store) {
    return [...this._s(store).values()];
  }
}

test('cache returns fresh entries and tracks hits/misses', async () => {
  const c = new TTLCache(new MemoryBackend(), { defaultTtlMs: 1000, now: () => 0 });
  await c.set('profiles', 1, { name: 'a' });
  assert.deepEqual(await c.get('profiles', 1), { name: 'a' });
  assert.equal(await c.get('profiles', 2), undefined);
  assert.equal(c.stats.hits, 1);
  assert.equal(c.stats.misses, 1);
  assert.equal(c.hitRate, 0.5);
});

test('cache entries expire after their TTL and are evicted', async () => {
  let now = 0;
  const backend = new MemoryBackend();
  const c = new TTLCache(backend, { defaultTtlMs: 1000, now: () => now });
  await c.set('connections', 5, { ids: [1] });
  now = 999;
  assert.ok(await c.get('connections', 5));
  now = 1000;
  assert.equal(await c.get('connections', 5), undefined);
  assert.equal(c.stats.expired, 1);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(await backend.count('connections'), 0);
});

test('per-store TTL and TTL 0 disables caching', async () => {
  const c = new TTLCache(new MemoryBackend(), { defaultTtlMs: 1000, now: () => 0 });
  c.setTtl('thumbnails', 0);
  await c.set('thumbnails', 1, 'x');
  assert.equal(await c.get('thumbnails', 1), undefined);
});

test('cache survives backend failures', async () => {
  const broken = { getMany: async () => { throw new Error('quota'); }, putMany: async () => { throw new Error('quota'); }, delete: async () => {} };
  const c = new TTLCache(broken);
  await c.set('profiles', 1, 'x');
  assert.equal(await c.get('profiles', 1), undefined);
});

test('checkpoint store saves, throttles and loads', async () => {
  let now = 0;
  const cp = new CheckpointStore(new KVBackend(), { now: () => now, minIntervalMs: 1000 });
  await cp.save({ kind: 'bfs', searchState: { a: 1 } });
  assert.equal(await cp.maybeSave(() => ({ kind: 'bfs', searchState: { a: 2 } })), false);
  now = 1500;
  assert.equal(await cp.maybeSave(() => ({ kind: 'bfs', searchState: { a: 3 } })), true);
  assert.equal((await cp.load()).searchState.a, 3);
  await cp.clear();
  assert.equal(await cp.load(), null);
});

test('history store prunes by age and count', async () => {
  const now = 100 * 86400000;
  const h = new HistoryStore(new KVBackend(), { now: () => now });
  await h.add({ id: 'old', startedAt: now - 40 * 86400000, finishedAt: now - 40 * 86400000 });
  for (let i = 0; i < 4; i++) await h.add({ id: `n${i}`, startedAt: now - i, finishedAt: now - i });
  const removed = await h.prune({ retentionDays: 30, maxEntries: 3 });
  assert.equal(removed, 2);
  assert.deepEqual((await h.list()).map((r) => r.id), ['n0', 'n1', 'n2']);
});
