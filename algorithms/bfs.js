// Layer-synchronous breadth-first search for the closest verified accounts.
//
// Correctness notes
//  * Layers are processed one at a time: every node at depth d is verified, then every
//    node at depth d is expanded, before anything at depth d+1 is touched. Requests inside
//    a layer run concurrently, but a node's distance is assigned when it is first seen,
//    and every node first seen while expanding layer d gets distance d+1 — so concurrency
//    cannot produce a wrong distance.
//  * A distance d is only "confirmed shortest" if every node in layers 0..d-2 had a
//    complete friend list (no privacy restrictions, failures, budget cut-offs). Otherwise
//    a shorter path might exist through an unread list, and the result is labelled
//    "shortest discovered so far".
//  * All state is plain JSON so it can be checkpointed and resumed after the MV3 service
//    worker is suspended.

import { reconstructPath, alternativePaths } from './path-reconstruction.js';
import { LIMITS } from '../utils/constants.js';

export const STOP_KINDS = ['auth', 'rate_limited', 'budget', 'aborted', 'network'];

export class SearchStop extends Error {
  constructor(kind, message, extra = {}) {
    super(message);
    this.kind = kind;
    Object.assign(this, extra);
  }
}

const byId = (a, b) => a - b;

/** Create an empty traversal "side" rooted at `rootId`. */
export function createSide(rootId) {
  return {
    depth: 0,
    frontier: [rootId],
    expanded: {}, // id -> 'ok' | 'inaccessible' | 'failed' | 'partial'  (current layer only)
    netFails: {}, // id -> count (current layer only)
    next: [],
    dist: { [rootId]: 0 },
    parent: {},
    alt: {},
    pathCount: { [rootId]: 1 },
    layers: {}, // depth -> {nodes, expanded, inaccessible, failed, capped, complete}
    discovered: 1,
  };
}

function layerStats(side, d) {
  if (!side.layers[d]) {
    side.layers[d] = { nodes: 0, expanded: 0, inaccessible: 0, failed: 0, capped: false, complete: false, verifyUnknown: 0 };
  }
  return side.layers[d];
}

/** True when layers 0..maxLayer of `side` were all fully expanded with complete lists. */
export function layersComplete(side, maxLayer) {
  for (let d = 0; d <= maxLayer; d++) {
    const l = side.layers[d];
    if (!l || !l.complete) return false;
  }
  return true;
}

/**
 * Expand every node in side.frontier (one BFS layer). Mutates side.
 * Throws SearchStop for conditions that must halt the search (auth, rate limit,
 * budget, abort, sustained network failure); state stays consistent and resumable.
 */
export async function expandLayer(side, opts) {
  const { source, ctx, concurrency = 2, maxDiscovered = LIMITS.maxDiscoveredNodes, onNode = () => {}, log = () => {} } = opts;
  const d = side.depth;
  const stats = layerStats(side, d);
  stats.nodes = side.frontier.length;
  const index = new Map(side.frontier.map((id, i) => [id, i]));
  let consecutiveNet = 0;
  let stop = null;

  const apply = (id, ids) => {
    for (const nid of ids) {
      const nd = side.dist[nid];
      if (nd === undefined) {
        if (side.discovered >= maxDiscovered) {
          stats.capped = true;
          continue;
        }
        side.dist[nid] = d + 1;
        side.parent[nid] = id;
        side.alt[nid] = [id];
        side.pathCount[nid] = side.pathCount[id] || 1;
        side.next.push(nid);
        side.discovered++;
      } else if (nd === d + 1) {
        side.pathCount[nid] = (side.pathCount[nid] || 0) + (side.pathCount[id] || 1);
        const alt = side.alt[nid] || (side.alt[nid] = []);
        if (!alt.includes(id)) {
          if (alt.length < LIMITS.maxAltParents) alt.push(id);
          // Deterministic primary parent: earliest in (sorted) frontier order.
          const cur = side.parent[nid];
          if ((index.get(id) ?? Infinity) < (index.get(cur) ?? Infinity)) side.parent[nid] = id;
        }
      }
    }
  };

  const pending = () => side.frontier.filter((id) => !side.expanded[id] && (side.netFails[id] || 0) < 2);

  for (let pass = 0; pass < 3 && !stop; pass++) {
    const queue = pending();
    if (!queue.length) break;
    let qi = 0;
    const worker = async () => {
      while (!stop && qi < queue.length) {
        const id = queue[qi++];
        let res;
        try {
          res = await source.getConnections(id, ctx);
        } catch (e) {
          if (STOP_KINDS.includes(e.kind)) {
            if (e.kind === 'budget' && e.partialIds) {
              apply(id, e.partialIds);
              side.expanded[id] = 'partial';
              stats.failed++;
            }
            stop = stop || e;
            ctx.abortSiblings?.();
            return;
          }
          res = { ids: [], complete: false, status: 'failed', reason: e.kind || 'error' };
        }
        if (res.status === 'failed' && (res.reason === 'network' || res.reason === 'timeout')) {
          side.netFails[id] = (side.netFails[id] || 0) + 1;
          consecutiveNet++;
          if (consecutiveNet >= 5) {
            stop = stop || new SearchStop('network', 'Repeated network failures.');
            return;
          }
          if (side.netFails[id] < 2) continue; // retried in the next pass
        } else {
          consecutiveNet = 0;
        }
        apply(id, res.ids || []);
        side.expanded[id] = res.status === 'ok' ? 'ok' : res.status;
        stats.expanded++;
        if (res.status === 'inaccessible') {
          stats.inaccessible++;
          log('warn', 'Some connections are inaccessible.', { id });
        } else if (res.status === 'failed') {
          stats.failed++;
        }
        onNode(id, res);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  }

  if (stop) {
    if (stop instanceof SearchStop) throw stop;
    throw new SearchStop(stop.kind, stop.message, { retryAfterMs: stop.retryAfterMs });
  }

  // Anything still unexpanded failed on the network twice.
  for (const id of side.frontier) {
    if (!side.expanded[id]) {
      side.expanded[id] = 'failed';
      stats.expanded++;
      stats.failed++;
    }
  }
  stats.complete = stats.inaccessible === 0 && stats.failed === 0 && !stats.capped;
}

/** Move a side to its next layer. */
export function advanceSide(side, order = byId) {
  side.depth++;
  side.frontier = side.next.sort(order);
  side.next = [];
  side.expanded = {};
  side.netFails = {};
}

export class BfsSearch {
  /**
   * @param {object} p
   *   source  data source (see api/roblox-api.js createRobloxSource)
   *   state   from BfsSearch.createState() or a restored checkpoint
   *   onEvent ({type, ...}) => void
   */
  constructor({ source, state, onEvent = () => {}, now = Date.now }) {
    this.source = source;
    this.state = state;
    this.onEvent = onEvent;
    this.now = now;
    this.controller = null;
    this.stopKind = null;
    this.runStartedAt = null;
  }

  static createState({ root, config, now = Date.now() }) {
    const side = createSide(root.id);
    return {
      v: 1,
      kind: 'bfs',
      root: root.id,
      config: { ...config },
      side,
      phase: 'verify',
      verifyCursor: 0,
      profiles: { [root.id]: compactProfile(root) },
      verified: [],
      verifyUnknown: 0,
      status: 'running',
      stopReason: null,
      startedAt: now,
      finishedAt: null,
      activeMs: 0,
      requestsUsed: 0,
      budgetExhausted: false,
      processed: 0,
    };
  }

  /** Request a pause or cancellation; the running loop stops at the next await. */
  stop(kind) {
    this.stopKind = kind;
    this.controller?.abort();
  }

  log(level, message, extra) {
    this.onEvent({ type: 'log', level, message, ...extra });
  }

  async run({ budget }) {
    const st = this.state;
    if (['complete', 'partial', 'cancelled'].includes(st.status)) return st.status;
    this.controller = new AbortController();
    this.stopKind = null;
    this.runStartedAt = this.now();
    st.status = 'running';
    st.stopReason = null;
    const ctx = { signal: this.controller.signal, budget, abortSiblings: () => {} };

    try {
      for (;;) {
        if (st.phase === 'verify') {
          this.onEvent({ type: 'phase', phase: 'verify', depth: st.side.depth });
          await this._verifyLayer(ctx);
          if (this._enoughResults()) return this._finish('results');
          if (st.side.depth >= st.config.maxDepth) return this._finish('depth');
          st.phase = 'expand';
          // Expand verified accounts first within a layer (deterministic), then by ID.
          st.side.frontier.sort((a, b) => (this._isVerified(b) - this._isVerified(a)) || a - b);
        }
        if (st.phase === 'expand') {
          this.onEvent({ type: 'phase', phase: 'expand', depth: st.side.depth });
          await expandLayer(st.side, {
            source: this.source,
            ctx,
            concurrency: st.config.concurrency,
            maxDiscovered: st.config.maxDiscovered,
            onNode: () => {
              st.processed++;
              this._sync(budget);
              this.onEvent({ type: 'progress' });
            },
            log: (lvl, msg) => this.log(lvl, msg),
          });
          if (!st.side.next.length) {
            advanceSide(st.side);
            return this._finish('exhausted');
          }
          advanceSide(st.side);
          st.phase = 'verify';
          st.verifyCursor = 0;
        }
      }
    } catch (e) {
      return this._handleStop(e, budget);
    } finally {
      this._sync(budget);
      st.activeMs += this.now() - this.runStartedAt;
      this.runStartedAt = null;
    }
  }

  _sync(budget) {
    if (budget) {
      this.state.requestsUsed = budget.used;
      if (budget.exhausted) this.state.budgetExhausted = true;
    }
  }

  _isVerified(id) {
    return this.state.profiles[id]?.v === true ? 1 : 0;
  }

  async _verifyLayer(ctx) {
    const st = this.state;
    const frontier = st.side.frontier;
    const stats = layerStats(st.side, st.side.depth);
    const BATCH = 100;
    while (st.verifyCursor < frontier.length) {
      const group = frontier.slice(st.verifyCursor, st.verifyCursor + BATCH).filter((id) => !st.profiles[id] || st.profiles[id].v === undefined);
      if (group.length) {
        let profiles;
        try {
          profiles = await this.source.getProfiles(group, ctx);
        } catch (e) {
          if (STOP_KINDS.includes(e.kind)) throw e;
          profiles = new Map();
          this.log('warn', 'Could not check verification for some accounts.');
        }
        for (const id of group) {
          const p = profiles.get(id);
          if (!p) {
            st.profiles[id] = { n: String(id), d: String(id), v: null, t: null };
            st.verifyUnknown++;
            stats.verifyUnknown++;
            continue;
          }
          st.profiles[id] = compactProfile(p);
          if (p.verified === null) {
            st.verifyUnknown++;
            stats.verifyUnknown++;
          }
          if (p.verified === true && id !== st.root && !st.verified.includes(id)) {
            st.verified.push(id);
            this.onEvent({ type: 'verified', id, name: p.name, distance: st.side.dist[id] });
          }
        }
      }
      st.verifyCursor += BATCH;
      this.onEvent({ type: 'progress' });
    }
  }

  _enoughResults() {
    const st = this.state;
    const d = st.side.depth;
    return st.verified.filter((id) => st.side.dist[id] <= d).length >= st.config.maxResults;
  }

  _isComplete() {
    const st = this.state;
    if (st.budgetExhausted || st.verifyUnknown > 0) return false;
    if (st.verifyCursor < st.side.frontier.length && st.phase === 'verify') return false;
    for (let d = 0; d < st.side.depth; d++) if (!st.side.layers[d]?.complete) return false;
    return true;
  }

  _finish(reason) {
    const st = this.state;
    st.stopReason = reason;
    st.status = this._isComplete() ? 'complete' : 'partial';
    st.finishedAt = this.now();
    this.onEvent({ type: 'finished', status: st.status, reason });
    return st.status;
  }

  _handleStop(e, budget) {
    const st = this.state;
    if (e.kind === 'aborted' || this.stopKind) {
      if (this.stopKind === 'cancel') {
        st.status = 'cancelled';
        st.stopReason = 'cancelled';
        st.finishedAt = this.now();
        this.onEvent({ type: 'finished', status: 'cancelled', reason: 'cancelled' });
        return st.status;
      }
      st.status = 'paused';
      st.stopReason = this.stopKind === 'pause' ? 'user' : this.stopKind || 'aborted';
      this.onEvent({ type: 'paused', reason: st.stopReason });
      return st.status;
    }
    if (e.kind === 'budget') {
      this._sync(budget);
      st.budgetExhausted = true;
      return this._finish('budget');
    }
    if (['auth', 'rate_limited', 'network'].includes(e.kind)) {
      st.status = 'paused';
      st.stopReason = e.kind;
      this.onEvent({ type: 'paused', reason: e.kind, retryAfterMs: e.retryAfterMs ?? null });
      return st.status;
    }
    st.status = 'error';
    st.stopReason = e.message || 'error';
    this.onEvent({ type: 'error', message: st.stopReason });
    return st.status;
  }

  // ---------- read models ----------

  elapsedMs() {
    const st = this.state;
    return st.activeMs + (this.runStartedAt ? this.now() - this.runStartedAt : 0);
  }

  stats() {
    const st = this.state;
    const side = st.side;
    const expandedNow = st.phase === 'expand' ? Object.keys(side.expanded).length : 0;
    let inaccessible = 0;
    let completedLayers = 0;
    for (const [d, l] of Object.entries(side.layers)) {
      inaccessible += l.inaccessible;
      if (l.complete && Number(d) < side.depth) completedLayers++;
    }
    return {
      discovered: side.discovered,
      processed: st.processed,
      queueRemaining: st.phase === 'expand' ? side.frontier.length - expandedNow : side.frontier.length - Math.min(st.verifyCursor, side.frontier.length),
      depth: side.depth,
      phase: st.phase,
      verifiedFound: st.verified.length,
      inaccessible,
      completedLayers,
      requestsUsed: st.requestsUsed,
      requestBudget: st.config.requestBudget,
      elapsedMs: this.elapsedMs(),
      verifyUnknown: st.verifyUnknown,
      layers: Object.entries(side.layers).map(([d, l]) => ({ depth: Number(d), complete: l.complete, inaccessible: l.inaccessible, failed: l.failed })),
    };
  }

  nodeInfo(id) {
    const p = this.state.profiles[id];
    return { id, name: p?.n || String(id), displayName: p?.d || p?.n || String(id), verified: p?.v === true };
  }

  /** Sorted verified results with paths and certainty labels. */
  results(limit = Infinity) {
    const st = this.state;
    const side = st.side;
    const rows = st.verified.map((id) => {
      const distance = side.dist[id];
      const pathIds = reconstructPath(side.parent, st.root, id) || [st.root, id];
      const p = st.profiles[id] || {};
      return {
        id,
        name: p.n || String(id),
        displayName: p.d || p.n || String(id),
        distance,
        path: pathIds.map((x) => this.nodeInfo(x)),
        pathCount: side.pathCount[id] || 1,
        pathCountExact: layersComplete(side, distance - 1),
        confirmed: distance <= 1 || layersComplete(side, distance - 2),
        checkedAt: p.t || null,
      };
    });
    rows.sort((a, b) => a.distance - b.distance || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id - b.id);
    return rows.slice(0, limit);
  }

  alternativePathsFor(id, limit = 5) {
    const st = this.state;
    return alternativePaths(st.side.alt, st.side.parent, st.root, id, limit).map((p) => p.map((x) => this.nodeInfo(x)));
  }

  depthDistribution() {
    const st = this.state;
    const out = {};
    for (const id of st.verified) {
      const d = st.side.dist[id];
      out[d] = (out[d] || 0) + 1;
    }
    return out;
  }

  /** Nodes/edges for the union of paths to the closest `maxVerified` results. */
  graph({ maxVerified = 15, includeAlt = false } = {}) {
    const st = this.state;
    const nodes = new Map();
    const edges = new Map();
    const addNode = (id) => {
      if (!nodes.has(id)) nodes.set(id, { ...this.nodeInfo(id), depth: st.side.dist[id], isRoot: id === st.root });
    };
    const addEdge = (a, b, alt) => {
      const k = `${a}-${b}`;
      if (!edges.has(k)) edges.set(k, { from: a, to: b, alt });
    };
    addNode(st.root);
    for (const r of this.results(maxVerified)) {
      const ids = r.path.map((n) => n.id);
      ids.forEach(addNode);
      for (let i = 1; i < ids.length; i++) addEdge(ids[i - 1], ids[i], false);
      if (includeAlt) {
        for (const alt of alternativePaths(st.side.alt, st.side.parent, st.root, r.id, 3)) {
          alt.forEach(addNode);
          for (let i = 1; i < alt.length; i++) addEdge(alt[i - 1], alt[i], true);
        }
      }
    }
    return { root: st.root, nodes: [...nodes.values()], edges: [...edges.values()] };
  }
}

export function compactProfile(p) {
  return { n: p.name, d: p.displayName, v: p.verified, t: p.checkedAt ?? null, ...(p.missing ? { m: 1 } : {}) };
}
