// Offline demonstration mode and test fixtures.
// Everything here is SYNTHETIC. Demo IDs live in a reserved range and every demo
// search/history entry is flagged `demo: true` so it can never pass as real data.

import { RequestError } from '../background/request-scheduler.js';

export const DEMO_ID_BASE = 9_000_000_000_000;
export const isDemoId = (id) => id >= DEMO_ID_BASE;

/** Deterministic PRNG (mulberry32). */
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generic in-memory data source over an adjacency map. Used by tests and the demo.
 * opts:
 *   adjacency    {id: [ids]}           undirected edges are the caller's responsibility
 *   profiles     {id: {name, displayName, verified}}
 *   inaccessible Set of ids whose friend list is unavailable
 *   failing      Set of ids whose friend list fails (server error)
 *   errors       {id: RequestError}    thrown when that id is requested (once unless sticky)
 *   latencyMs    simulated latency
 *   pageSize     ids per simulated request (budget accounting)
 */
export function createGraphSource(opts) {
  const {
    adjacency,
    profiles = {},
    inaccessible = new Set(),
    failing = new Set(),
    errors = {},
    latencyMs = 0,
    pageSize = 50,
    stickyErrors = false,
  } = opts;
  const calls = { connections: 0, profiles: 0 };
  const thrown = new Set();

  const wait = (signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new RequestError('aborted', 'aborted'));
      if (!latencyMs) return resolve();
      const t = setTimeout(resolve, latencyMs);
      signal?.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new RequestError('aborted', 'aborted'));
      }, { once: true });
    });

  return {
    synthetic: true,
    calls,
    async getConnections(id, ctx = {}) {
      calls.connections++;
      await wait(ctx.signal);
      if (errors[id] && (stickyErrors || !thrown.has(id))) {
        thrown.add(id);
        throw errors[id];
      }
      const ids = adjacency[id] || [];
      const pages = Math.max(1, Math.ceil(ids.length / pageSize));
      for (let i = 0; i < pages; i++) ctx.budget?.consume();
      if (inaccessible.has(id)) return { ids: [], complete: false, status: 'inaccessible', reason: 'HTTP 400' };
      if (failing.has(id)) return { ids: [], complete: false, status: 'failed', reason: 'server' };
      return { ids: [...ids], complete: true, status: 'ok' };
    },
    async getProfiles(ids, ctx = {}) {
      calls.profiles++;
      await wait(ctx.signal);
      ctx.budget?.consume();
      const out = new Map();
      for (const id of ids) {
        const p = profiles[id];
        out.set(id, {
          id,
          name: p?.name ?? `User${id}`,
          displayName: p?.displayName ?? p?.name ?? `User${id}`,
          verified: p && 'verified' in p ? p.verified : false,
          checkedAt: Date.now(),
        });
      }
      return out;
    },
    async getHeadshots() {
      return new Map();
    },
  };
}

/** Build an undirected adjacency map from an edge list. */
export function fromEdges(edges) {
  const adj = {};
  const add = (a, b) => {
    (adj[a] ||= []);
    if (!adj[a].includes(b)) adj[a].push(b);
  };
  for (const [a, b] of edges) {
    add(a, b);
    add(b, a);
  }
  return adj;
}

const ADJ = ['Swift', 'Pixel', 'Neon', 'Lunar', 'Turbo', 'Frost', 'Echo', 'Nova', 'Blaze', 'Cosmic', 'Quantum', 'Shadow'];
const NOUN = ['Builder', 'Gamer', 'Fox', 'Knight', 'Coder', 'Racer', 'Wizard', 'Pilot', 'Ninja', 'Artist', 'Studio', 'Maker'];

/**
 * A small-world synthetic graph (~2,500 accounts) with a few verified "creators".
 * Root is DEMO_ID_BASE + 0.
 */
export function createDemoSource({ seed = 7, size = 2500, latencyMs = 35 } = {}) {
  const rand = prng(seed);
  const id = (i) => DEMO_ID_BASE + i;
  const edges = [];
  // Ring lattice + random shortcuts (Watts–Strogatz style).
  for (let i = 0; i < size; i++) {
    for (let k = 1; k <= 3; k++) edges.push([id(i), id((i + k) % size)]);
    if (rand() < 0.35) edges.push([id(i), id(Math.floor(rand() * size))]);
  }
  // Give the root a realistic handful of friends spread across the graph.
  for (let k = 0; k < 18; k++) edges.push([id(0), id(Math.floor(rand() * size))]);
  const adjacency = fromEdges(edges.filter(([a, b]) => a !== b));

  const profiles = {};
  for (let i = 0; i < size; i++) {
    const name = i === 0 ? 'DemoPlayer' : `Demo_${ADJ[Math.floor(rand() * ADJ.length)]}${NOUN[Math.floor(rand() * NOUN.length)]}${i}`;
    profiles[id(i)] = { name, displayName: name.replace(/^Demo_/, '').replace(/\d+$/, ''), verified: i !== 0 && rand() < 0.012 };
  }
  const inaccessible = new Set();
  for (let i = 1; i < size; i++) if (rand() < 0.02) inaccessible.add(id(i));

  const source = createGraphSource({ adjacency, profiles, inaccessible, latencyMs });
  source.demo = true;
  source.root = { id: id(0), name: 'DemoPlayer', displayName: 'Demo Player', verified: false, checkedAt: Date.now() };
  source.resolve = (input) => {
    const s = String(input || '').toLowerCase();
    for (const [pid, p] of Object.entries(profiles)) {
      if (p.name.toLowerCase() === s || pid === s) {
        return { id: Number(pid), name: p.name, displayName: p.displayName, verified: p.verified, checkedAt: Date.now() };
      }
    }
    return null;
  };
  source.randomTarget = () => {
    const ids = Object.keys(profiles).filter((k) => profiles[k].verified);
    const pick = ids[Math.floor(rand() * ids.length)];
    return source.resolve(pick);
  };
  return source;
}
