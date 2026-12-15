// Bidirectional BFS for Target Search.
//
// Roblox friendships are mutual, so the graph is undirected and searching backwards
// from the target uses the same friend-list lookup. Each step expands one *entire*
// layer of the side with the smaller frontier. After a layer, any newly discovered node
// already seen by the other side is a meeting point; the best path is the minimum of
// dF + dB over those meetings. Because no meeting existed before this layer, that
// minimum equals the true shortest distance — provided every expanded layer on both
// sides had complete friend lists. Otherwise the result is "shortest discovered".

import { createSide, expandLayer, advanceSide, layersComplete, STOP_KINDS } from './bfs.js';
import { reconstructPath, joinBidirectional } from './path-reconstruction.js';

export class BidirectionalSearch {
  constructor({ source, state, onEvent = () => {}, now = Date.now }) {
    this.source = source;
    this.state = state;
    this.onEvent = onEvent;
    this.now = now;
    this.controller = null;
    this.stopKind = null;
    this.runStartedAt = null;
  }

  static createState({ root, target, config, now = Date.now() }) {
    return {
      v: 1,
      kind: 'target',
      root: root.id,
      target: target.id,
      config: { ...config },
      f: createSide(root.id),
      b: createSide(target.id),
      active: null, // side currently mid-expansion ('f' | 'b')
      profiles: {
        [root.id]: { n: root.name, d: root.displayName, v: root.verified, t: root.checkedAt ?? null },
        [target.id]: { n: target.name, d: target.displayName, v: target.verified, t: target.checkedAt ?? null },
      },
      meet: null,
      pathIds: root.id === target.id ? [root.id] : null,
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

  stop(kind) {
    this.stopKind = kind;
    this.controller?.abort();
  }

  async run({ budget }) {
    const st = this.state;
    if (['complete', 'partial', 'cancelled'].includes(st.status)) return st.status;
    this.controller = new AbortController();
    this.stopKind = null;
    this.runStartedAt = this.now();
    st.status = 'running';
    st.stopReason = null;
    const ctx = { signal: this.controller.signal, budget };
    try {
      if (st.root === st.target) return await this._finish('same');
      for (;;) {
        if (!st.active) {
          if (st.f.depth + st.b.depth >= st.config.maxDepth) return await this._finish('depth');
          if (!st.f.frontier.length || !st.b.frontier.length) return await this._finish('exhausted');
          st.active = st.f.frontier.length <= st.b.frontier.length ? 'f' : 'b';
        }
        const side = st[st.active];
        const other = st[st.active === 'f' ? 'b' : 'f'];
        this.onEvent({ type: 'phase', phase: 'expand', depth: st.f.depth + st.b.depth, side: st.active });
        await expandLayer(side, {
          source: this.source,
          ctx,
          concurrency: st.config.concurrency,
          maxDiscovered: Math.floor(st.config.maxDiscovered / 2),
          onNode: () => {
            st.processed++;
            this._sync(budget);
            this.onEvent({ type: 'progress' });
          },
          log: (lvl, msg) => this.onEvent({ type: 'log', level: lvl, message: msg }),
        });
        // Find the best meeting point among nodes discovered in this layer.
        let best = null;
        for (const id of side.next) {
          if (other.dist[id] === undefined) continue;
          const total = side.dist[id] + other.dist[id];
          if (!best || total < best.total || (total === best.total && id < best.id)) best = { id, total };
        }
        advanceSide(side);
        st.active = null;
        if (best) {
          st.meet = best.id;
          const fPath = reconstructPath(st.f.parent, st.root, best.id);
          const bPath = reconstructPath(st.b.parent, st.target, best.id);
          st.pathIds = joinBidirectional(fPath, bPath);
          return await this._finish('found', ctx);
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

  _expandedComplete() {
    const st = this.state;
    return (st.f.depth === 0 || layersComplete(st.f, st.f.depth - 1)) && (st.b.depth === 0 || layersComplete(st.b, st.b.depth - 1));
  }

  async _finish(reason, ctx) {
    const st = this.state;
    st.stopReason = reason;
    if (st.pathIds && ctx) {
      // Names and verification status for path members only.
      const need = st.pathIds.filter((id) => !st.profiles[id]);
      if (need.length) {
        try {
          const profiles = await this.source.getProfiles(need, ctx);
          for (const [id, p] of profiles) st.profiles[id] = { n: p.name, d: p.displayName, v: p.verified, t: p.checkedAt ?? null };
        } catch (e) {
          if (e.kind === 'aborted') throw e;
        }
      }
    }
    const complete = !st.budgetExhausted && this._expandedComplete();
    st.status = complete ? 'complete' : 'partial';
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
      st.stopReason = this.stopKind === 'pause' ? 'user' : 'aborted';
      this.onEvent({ type: 'paused', reason: st.stopReason });
      return st.status;
    }
    if (e.kind === 'budget') {
      this._sync(budget);
      st.budgetExhausted = true;
      st.active = null;
      st.stopReason = 'budget';
      st.status = 'partial';
      st.finishedAt = this.now();
      this.onEvent({ type: 'finished', status: 'partial', reason: 'budget' });
      return st.status;
    }
    if (STOP_KINDS.includes(e.kind)) {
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

  elapsedMs() {
    return this.state.activeMs + (this.runStartedAt ? this.now() - this.runStartedAt : 0);
  }

  nodeInfo(id) {
    const p = this.state.profiles[id];
    return { id, name: p?.n || String(id), displayName: p?.d || p?.n || String(id), verified: p?.v === true };
  }

  stats() {
    const st = this.state;
    let inaccessible = 0;
    for (const s of [st.f, st.b]) for (const l of Object.values(s.layers)) inaccessible += l.inaccessible;
    const active = st.active ? st[st.active] : null;
    return {
      discovered: st.f.discovered + st.b.discovered,
      processed: st.processed,
      queueRemaining: active ? active.frontier.length - Object.keys(active.expanded).length : st.f.frontier.length + st.b.frontier.length,
      depth: st.f.depth + st.b.depth,
      phase: 'expand',
      verifiedFound: 0,
      inaccessible,
      completedLayers: st.f.depth + st.b.depth,
      requestsUsed: st.requestsUsed,
      requestBudget: st.config.requestBudget,
      elapsedMs: this.elapsedMs(),
      verifyUnknown: 0,
    };
  }

  /** {found, distance, path, confirmed} */
  result() {
    const st = this.state;
    if (!st.pathIds) {
      return { found: false, distance: null, path: [], confirmed: st.status === 'complete', target: this.nodeInfo(st.target) };
    }
    return {
      found: true,
      distance: st.pathIds.length - 1,
      path: st.pathIds.map((id) => this.nodeInfo(id)),
      confirmed: st.status === 'complete',
      target: this.nodeInfo(st.target),
    };
  }
}
