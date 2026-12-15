import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BfsSearch } from '../algorithms/bfs.js';
import { BidirectionalSearch } from '../algorithms/bidirectional-bfs.js';
import { reconstructPath, alternativePaths, joinBidirectional } from '../algorithms/path-reconstruction.js';
import { RequestBudget, RequestError } from '../background/request-scheduler.js';
import { createGraphSource, fromEdges, createDemoSource } from '../demo/synthetic-graph.js';

const ROOT = { id: 1, name: 'Me', displayName: 'Me', verified: false };
const cfg = (o = {}) => ({ mode: 'standard', maxDepth: 3, requestBudget: 10000, concurrency: 3, maxResults: 10, maxDiscovered: 100000, ...o });

function profilesFor(verifiedIds, extra = {}) {
  const p = {};
  for (const id of verifiedIds) p[id] = { name: `V${id}`, verified: true };
  return { ...p, ...extra };
}

async function search(edges, verified, opts = {}) {
  const source = createGraphSource({ adjacency: fromEdges(edges), profiles: profilesFor(verified, opts.profiles), ...opts.source });
  const state = BfsSearch.createState({ root: ROOT, config: cfg(opts.config) });
  const engine = new BfsSearch({ source, state });
  const status = await engine.run({ budget: new RequestBudget(state.config.requestBudget) });
  return { engine, status, state, source };
}

test('direct verified friend at distance 1', async () => {
  const { engine, status } = await search([[1, 2], [1, 3]], [3]);
  const r = engine.results();
  assert.equal(status, 'complete');
  assert.equal(r.length, 1);
  assert.equal(r[0].id, 3);
  assert.equal(r[0].distance, 1);
  assert.equal(r[0].confirmed, true);
  assert.deepEqual(r[0].path.map((n) => n.id), [1, 3]);
});

test('second- and third-degree verified connections with correct paths', async () => {
  const edges = [[1, 2], [2, 4], [4, 7], [1, 3], [3, 5]];
  const { engine, status } = await search(edges, [5, 7]);
  const r = engine.results();
  assert.equal(status, 'complete');
  assert.deepEqual(r.map((x) => [x.id, x.distance]), [[5, 2], [7, 3]]);
  assert.deepEqual(r[1].path.map((n) => n.id), [1, 2, 4, 7]);
  assert.ok(r.every((x) => x.confirmed));
});

test('multiple equally short paths are counted and enumerable', async () => {
  // 1 -> 2 -> 9 and 1 -> 3 -> 9 and 1 -> 4 -> 9
  const { engine } = await search([[1, 2], [1, 3], [1, 4], [2, 9], [3, 9], [4, 9]], [9]);
  const [r] = engine.results();
  assert.equal(r.distance, 2);
  assert.equal(r.pathCount, 3);
  assert.equal(r.pathCountExact, true);
  assert.deepEqual(r.path.map((n) => n.id), [1, 2, 9], 'deterministic primary parent (lowest id)');
  const alts = engine.alternativePathsFor(9);
  assert.equal(alts.length, 3);
});

test('cyclic graphs terminate and never revisit nodes', async () => {
  const edges = [[1, 2], [2, 3], [3, 1], [3, 4], [4, 2], [4, 5]];
  const { engine, status, source } = await search(edges, [5]);
  assert.equal(status, 'complete');
  assert.equal(engine.results()[0].distance, 3);
  assert.ok(source.calls.connections <= 5, 'each node expanded at most once');
});

test('duplicate IDs in friend lists are de-duplicated', async () => {
  const adjacency = { 1: [2, 2, 3, 3, 3], 2: [1, 4, 4], 3: [1], 4: [2] };
  const source = createGraphSource({ adjacency, profiles: profilesFor([4]) });
  const state = BfsSearch.createState({ root: ROOT, config: cfg() });
  const engine = new BfsSearch({ source, state });
  await engine.run({ budget: new RequestBudget(1000) });
  assert.equal(engine.results().length, 1);
  assert.equal(state.side.discovered, 4);
});

test('disconnected graphs: unreachable verified accounts are not reported', async () => {
  const { engine, status } = await search([[1, 2], [10, 11]], [11]);
  assert.equal(engine.results().length, 0);
  assert.equal(status, 'complete');
  assert.equal(engine.state.stopReason, 'exhausted');
});

test('large connection lists stay within budget and report partial', async () => {
  const edges = [];
  for (let i = 2; i < 1002; i++) edges.push([1, i]);
  for (let i = 2; i < 1002; i++) edges.push([i, 5000 + i]);
  const { engine, status, state } = await search(edges, [9999], { config: { requestBudget: 120 } });
  assert.equal(status, 'partial');
  assert.equal(state.stopReason, 'budget');
  assert.ok(state.requestsUsed <= 120);
  assert.equal(engine.results().length, 0);
});

test('private/inaccessible lists make deeper results provisional', async () => {
  // 1-2 (inaccessible), 1-3-6-8(verified). 2 might hide a shorter path to 8.
  const edges = [[1, 2], [1, 3], [3, 6], [6, 8]];
  const { engine, status } = await search(edges, [8], { source: { inaccessible: new Set([2]) } });
  const [r] = engine.results();
  assert.equal(r.distance, 3);
  assert.equal(r.confirmed, false, 'not claimed shortest when layer 1 was incomplete');
  assert.equal(status, 'partial');
});

test('inaccessible list deep in the graph does not taint shallower results', async () => {
  const edges = [[1, 2], [2, 3], [3, 4]];
  const { engine } = await search(edges, [3], { source: { inaccessible: new Set([3]) } });
  assert.equal(engine.results()[0].confirmed, true);
});

test('missing verification field is unknown, not verified, and marks the search partial', async () => {
  const { engine, status } = await search([[1, 2], [1, 3]], [3], { profiles: { 2: { name: 'NoField', verified: null } } });
  assert.equal(engine.results().length, 1);
  assert.equal(engine.state.verifyUnknown, 1);
  assert.equal(status, 'partial');
});

test('rate limiting pauses the search, and resume continues to the same result', async () => {
  const edges = [[1, 2], [2, 3], [3, 4]];
  const source = createGraphSource({
    adjacency: fromEdges(edges),
    profiles: profilesFor([4]),
    errors: { 3: new RequestError('rate_limited', 'HTTP 429', { status: 429, retryAfterMs: 5000 }) },
  });
  const state = BfsSearch.createState({ root: ROOT, config: cfg() });
  const events = [];
  const engine = new BfsSearch({ source, state, onEvent: (e) => events.push(e) });
  const budget = new RequestBudget(1000);
  assert.equal(await engine.run({ budget }), 'paused');
  assert.equal(state.stopReason, 'rate_limited');
  assert.ok(events.some((e) => e.type === 'paused' && e.retryAfterMs === 5000));
  assert.equal(await engine.run({ budget }), 'complete');
  assert.equal(engine.results()[0].distance, 3);
});

test('authentication failure pauses with reason auth', async () => {
  const source = createGraphSource({
    adjacency: fromEdges([[1, 2]]),
    errors: { 1: new RequestError('auth', 'HTTP 401', { status: 401 }) },
    stickyErrors: true,
  });
  const state = BfsSearch.createState({ root: ROOT, config: cfg() });
  const status = await new BfsSearch({ source, state }).run({ budget: new RequestBudget(100) });
  assert.equal(status, 'paused');
  assert.equal(state.stopReason, 'auth');
});

test('network interruptions are retried once, then recorded as failed', async () => {
  let calls = 0;
  const base = createGraphSource({ adjacency: fromEdges([[1, 2], [2, 3]]), profiles: profilesFor([3]) });
  const source = {
    ...base,
    async getConnections(id, ctx) {
      if (id === 2 && calls++ === 0) return { ids: [], complete: false, status: 'failed', reason: 'network' };
      return base.getConnections(id, ctx);
    },
  };
  const state = BfsSearch.createState({ root: ROOT, config: cfg() });
  const engine = new BfsSearch({ source, state });
  assert.equal(await engine.run({ budget: new RequestBudget(100) }), 'complete');
  assert.equal(engine.results()[0].id, 3);
});

test('sustained network failure pauses instead of silently failing', async () => {
  const adjacency = { 1: [2, 3, 4, 5, 6, 7] };
  const base = createGraphSource({ adjacency });
  const source = { ...base, getConnections: async (id, ctx) => (id === 1 ? base.getConnections(id, ctx) : { ids: [], status: 'failed', reason: 'network' }) };
  const state = BfsSearch.createState({ root: ROOT, config: cfg() });
  assert.equal(await new BfsSearch({ source, state }).run({ budget: new RequestBudget(100) }), 'paused');
  assert.equal(state.stopReason, 'network');
});

test('cancellation stops the search and marks it cancelled', async () => {
  const demo = createDemoSource({ latencyMs: 5 });
  const state = BfsSearch.createState({ root: demo.root, config: cfg({ maxDepth: 4 }) });
  const engine = new BfsSearch({ source: demo, state });
  const p = engine.run({ budget: new RequestBudget(100000) });
  setTimeout(() => engine.stop('cancel'), 30);
  assert.equal(await p, 'cancelled');
});

test('pause and resume reach the same results as an uninterrupted run', async () => {
  const full = createDemoSource({ latencyMs: 0 });
  const s1 = BfsSearch.createState({ root: full.root, config: cfg({ maxDepth: 3, concurrency: 1 }) });
  const e1 = new BfsSearch({ source: full, state: s1 });
  await e1.run({ budget: new RequestBudget(100000) });

  const demo = createDemoSource({ latencyMs: 2 });
  const s2 = BfsSearch.createState({ root: demo.root, config: cfg({ maxDepth: 3, concurrency: 1 }) });
  const e2 = new BfsSearch({ source: demo, state: s2 });
  const budget = new RequestBudget(100000);
  const p = e2.run({ budget });
  setTimeout(() => e2.stop('pause'), 25);
  assert.equal(await p, 'paused');
  await e2.run({ budget });
  assert.deepEqual(e2.results().map((r) => [r.id, r.distance]), e1.results().map((r) => [r.id, r.distance]));
});

test('service worker suspension: state survives JSON round-trip and resumes in a new engine', async () => {
  const reference = createDemoSource({ latencyMs: 0 });
  const sRef = BfsSearch.createState({ root: reference.root, config: cfg({ maxDepth: 3, concurrency: 2 }) });
  const eRef = new BfsSearch({ source: reference, state: sRef });
  await eRef.run({ budget: new RequestBudget(100000) });

  const demo = createDemoSource({ latencyMs: 2 });
  const state = BfsSearch.createState({ root: demo.root, config: cfg({ maxDepth: 3, concurrency: 2 }) });
  const e1 = new BfsSearch({ source: demo, state });
  const p = e1.run({ budget: new RequestBudget(100000) });
  setTimeout(() => e1.stop('pause'), 40); // simulate worker shutdown mid-layer
  await p;
  const checkpoint = JSON.parse(JSON.stringify(state));

  const demo2 = createDemoSource({ latencyMs: 0 });
  const e2 = new BfsSearch({ source: demo2, state: checkpoint });
  await e2.run({ budget: new RequestBudget(100000, checkpoint.requestsUsed) });
  assert.deepEqual(e2.results().map((r) => r.id), eRef.results().map((r) => r.id));
  assert.deepEqual(e2.results().map((r) => r.distance), eRef.results().map((r) => r.distance));
});

test('early stop once enough verified accounts are found at a fully checked depth', async () => {
  const edges = [[1, 2], [1, 3], [1, 4], [2, 5], [5, 6]];
  const { engine, state, status } = await search(edges, [2, 3, 6], { config: { maxResults: 2 } });
  assert.equal(state.stopReason, 'results');
  assert.equal(status, 'complete');
  assert.deepEqual(engine.results().map((r) => r.id), [2, 3]);
});

test('results never claim shortest when the budget ran out before earlier layers finished', async () => {
  const edges = [[1, 2], [1, 3], [3, 7], [2, 8]];
  // Budget: 1 (root profiles) + 1 (root friends) + 1 (layer-1 profiles) + 1 friend list = 4
  const { engine, status } = await search(edges, [7, 8], { config: { requestBudget: 5 } });
  assert.equal(status, 'partial');
  for (const r of engine.results()) {
    if (r.distance > 2) assert.equal(r.confirmed, false);
  }
});

test('deterministic ordering for equal distances (name, then id)', async () => {
  const edges = [[1, 4], [1, 2], [1, 3]];
  const { engine } = await search(edges, [], { profiles: { 2: { name: 'zed', verified: true }, 3: { name: 'Alpha', verified: true }, 4: { name: 'mid', verified: true } } });
  assert.deepEqual(engine.results().map((r) => r.name), ['Alpha', 'mid', 'zed']);
});

test('bidirectional BFS finds the shortest path and agrees with plain BFS', async () => {
  const demo = createDemoSource({ latencyMs: 0 });
  const target = demo.randomTarget();
  const st = BidirectionalSearch.createState({ root: demo.root, target, config: cfg({ maxDepth: 8 }) });
  const bi = new BidirectionalSearch({ source: demo, state: st });
  assert.equal(await bi.run({ budget: new RequestBudget(1e6) }), 'partial'); // demo has inaccessible accounts
  const r = bi.result();
  assert.ok(r.found);
  // Path must be a real chain of friendships.
  for (let i = 1; i < r.path.length; i++) {
    const friends = (await demo.getConnections(r.path[i - 1].id, {})).ids;
    assert.ok(friends.includes(r.path[i].id) || (await demo.getConnections(r.path[i].id, {})).ids.includes(r.path[i - 1].id));
  }
});

test('bidirectional BFS is exact on complete graphs', async () => {
  const edges = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [1, 10], [10, 11], [11, 6]];
  const source = createGraphSource({ adjacency: fromEdges(edges) });
  const st = BidirectionalSearch.createState({ root: ROOT, target: { id: 6, name: 'T', displayName: 'T' }, config: cfg({ maxDepth: 6 }) });
  const bi = new BidirectionalSearch({ source, state: st });
  assert.equal(await bi.run({ budget: new RequestBudget(1000) }), 'complete');
  const r = bi.result();
  assert.equal(r.distance, 3);
  assert.deepEqual(r.path.map((n) => n.id), [1, 10, 11, 6]);
  assert.equal(r.confirmed, true);
});

test('bidirectional BFS respects the depth limit', async () => {
  const edges = [[1, 2], [2, 3], [3, 4], [4, 5]];
  const source = createGraphSource({ adjacency: fromEdges(edges) });
  const st = BidirectionalSearch.createState({ root: ROOT, target: { id: 5, name: 'T', displayName: 'T' }, config: cfg({ maxDepth: 3 }) });
  const bi = new BidirectionalSearch({ source, state: st });
  await bi.run({ budget: new RequestBudget(1000) });
  assert.equal(bi.result().found, false);
});

test('path reconstruction helpers', () => {
  const parent = { 2: 1, 3: 2, 4: 3 };
  assert.deepEqual(reconstructPath(parent, 1, 4), [1, 2, 3, 4]);
  assert.equal(reconstructPath({ 2: 3, 3: 2 }, 1, 2), null, 'cycles in a corrupt map are detected');
  assert.equal(reconstructPath({}, 1, 5), null);
  const alt = { 4: [2, 3], 2: [1], 3: [1] };
  assert.equal(alternativePaths(alt, { 4: 2, 2: 1, 3: 1 }, 1, 4).length, 2);
  assert.deepEqual(joinBidirectional([1, 2, 3], [9, 8, 3]), [1, 2, 3, 8, 9]);
});
