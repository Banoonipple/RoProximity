// Owns the single active search: builds the data source, runs the engine, persists
// checkpoints, records history, and publishes throttled state snapshots to the UI.

import { BfsSearch } from '../algorithms/bfs.js';
import { BidirectionalSearch } from '../algorithms/bidirectional-bfs.js';
import { RequestBudget, RequestError } from './request-scheduler.js';
import { createRobloxSource } from '../api/roblox-api.js';
import { createDemoSource, isDemoId } from '../demo/synthetic-graph.js';
import { parseUserInput, buildSearchConfig, sanitizeSettings, toUserId } from '../utils/validation.js';
import { LIMITS, STATUS } from '../utils/constants.js';
import { ordinalDepth } from '../utils/formatting.js';

const TERMINAL = ['complete', 'partial', 'cancelled', 'error'];

export class SearchManager {
  constructor({ api, scheduler, cache, checkpoints, history, getSettings, schedule, broadcast, now = Date.now }) {
    this.api = api;
    this.scheduler = scheduler;
    this.cache = cache;
    this.checkpoints = checkpoints;
    this.history = history;
    this.getSettings = getSettings;
    this.schedule = schedule; // {resumeAt(ms), clearResume(), watchdog(on)}
    this.broadcast = broadcast;
    this.now = now;

    this.engine = null;
    this.meta = null;
    this.source = null;
    this.budget = null;
    this.running = null;
    this.activity = [];
    this.headshots = new Map();
    this.base = { completed: 0, failed: 0, hits: 0, misses: 0 };
    this.lastBroadcast = 0;
    this.broadcastTimer = null;
    this.rootFriendCount = null;
  }

  // ---------- lifecycle ----------

  /** Restore a checkpoint after the service worker restarts. */
  async restore() {
    const cp = await this.checkpoints.load();
    if (!cp || !cp.searchState || !cp.meta) return;
    this.meta = cp.meta;
    this.activity = Array.isArray(cp.activity) ? cp.activity : [];
    this.base = cp.totals || this.base;
    this.source = this._sourceFor(this.meta);
    this.engine = this._engineFor(this.meta.kind, cp.searchState);
    this.budget = new RequestBudget(cp.searchState.config.requestBudget, cp.searchState.requestsUsed || 0);
    const st = cp.searchState;
    if (st.status === STATUS.RUNNING) {
      this.log('info', 'Resuming saved search after the extension restarted.');
      this._run();
    } else {
      this._publish(true);
    }
  }

  _sourceFor(meta) {
    if (meta.demo) return createDemoSource();
    return createRobloxSource(this.api);
  }

  _engineFor(kind, state) {
    const onEvent = (e) => this._onEngineEvent(e);
    return kind === 'target'
      ? new BidirectionalSearch({ source: this.source, state, onEvent, now: this.now })
      : new BfsSearch({ source: this.source, state, onEvent, now: this.now });
  }

  isActive() {
    return !!this.engine && !TERMINAL.includes(this.engine.state.status);
  }

  // ---------- commands ----------

  async start({ input, mode = 'standard', maxDepth, demo }) {
    if (this.isActive()) throw new Error('A search is already in progress. Stop it before starting a new one.');
    const settings = sanitizeSettings(await this.getSettings());
    const useDemo = demo ?? settings.demoMode;
    const config = buildSearchConfig(mode, settings, { maxDepth });
    const source = useDemo ? createDemoSource() : createRobloxSource(this.api);
    const root = await this._resolveRoot(input, useDemo, source);
    await this._begin({ kind: 'bfs', mode: config.mode, demo: useDemo, root, config, source });
    return this.snapshot();
  }

  async startTarget({ input, target, maxDepth, demo }) {
    if (this.isActive()) throw new Error('A search is already in progress. Stop it before starting a new one.');
    const settings = sanitizeSettings(await this.getSettings());
    const useDemo = demo ?? settings.demoMode;
    const config = buildSearchConfig('target', settings, { maxDepth });
    const source = useDemo ? createDemoSource() : createRobloxSource(this.api);
    const root = await this._resolveRoot(input, useDemo, source);
    let targetProfile;
    if (useDemo) {
      targetProfile = target ? source.resolve(target) : source.randomTarget();
      if (!targetProfile) throw new Error('That account is not in the synthetic demo graph. Leave the target empty to pick a demo creator.');
    } else {
      targetProfile = await this._resolveReal(target);
    }
    await this._begin({ kind: 'target', mode: 'target', demo: useDemo, root, target: targetProfile, config, source });
    return this.snapshot();
  }

  async _resolveRoot(input, demo, source) {
    if (demo) return source.root;
    const auth = await this.api.users.getAuthenticatedUser();
    if (!auth) {
      throw new Error('Authentication required. Sign in to roblox.com in this browser — Roblox only returns friend lists to signed-in sessions. RoProximity never asks for your password or cookie.');
    }
    if (!input || !String(input).trim()) return { ...(await this._resolveReal(String(auth.id))) };
    return this._resolveReal(input);
  }

  async _resolveReal(input) {
    const parsed = parseUserInput(String(input ?? ''));
    if (parsed.kind === 'invalid') throw new Error(parsed.reason);
    try {
      return await this.api.users.resolveUser(parsed);
    } catch (e) {
      throw new Error(friendlyError(e));
    }
  }

  async _begin({ kind, mode, demo, root, target, config, source }) {
    this.scheduler.setConcurrency(config.concurrency);
    this.scheduler.resetStats();
    this.cache.resetStats();
    this.base = { completed: 0, failed: 0, hits: 0, misses: 0 };
    this.activity = [];
    this.headshots = new Map();
    this.rootFriendCount = null;
    this.source = source;
    this.meta = {
      id: `s_${this.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      kind,
      mode,
      demo,
      root: { id: root.id, name: root.name, displayName: root.displayName },
      target: target ? { id: target.id, name: target.name, displayName: target.displayName, verified: target.verified === true } : null,
      config,
    };
    const state =
      kind === 'target'
        ? BidirectionalSearch.createState({ root, target, config, now: this.now() })
        : BfsSearch.createState({ root, config, now: this.now() });
    this.engine = this._engineFor(kind, state);
    this.budget = new RequestBudget(config.requestBudget);
    if (demo) this.log('warn', 'DEMO MODE — synthetic accounts only. No Roblox requests are made.');
    this.log('info', kind === 'target'
      ? `Target search: ${root.name} → ${target.name} (max ${config.maxDepth} connections).`
      : `${mode[0].toUpperCase()}${mode.slice(1)} search from ${root.name}: depth ≤ ${config.maxDepth}, budget ${config.requestBudget} requests.`);
    if (!demo) {
      this.api.connections.getFriendCount(root.id).then((n) => (this.rootFriendCount = n)).catch(() => {});
    }
    await this._checkpoint(true);
    this._run();
  }

  pause() {
    if (!this.engine || this.engine.state.status !== STATUS.RUNNING) return this.snapshot();
    this.engine.stop('pause');
    return this.snapshot();
  }

  async resume() {
    if (!this.engine) return this.snapshot();
    const st = this.engine.state;
    if (st.status !== STATUS.PAUSED) return this.snapshot();
    this.schedule.clearResume();
    this.log('info', 'Search resumed.');
    this._run();
    return this.snapshot();
  }

  async cancel() {
    if (!this.engine) return this.snapshot();
    const st = this.engine.state;
    if (st.status === STATUS.RUNNING) {
      this.engine.stop('cancel');
      await this.running;
    } else if (st.status === STATUS.PAUSED) {
      st.status = 'cancelled';
      st.stopReason = 'cancelled';
      st.finishedAt = this.now();
      await this._onFinished();
    }
    return this.snapshot();
  }

  _run() {
    if (this.running) return this.running;
    this.schedule.watchdog(true);
    this._publish(true);
    this.running = (async () => {
      try {
        await this.engine.run({ budget: this.budget });
      } catch (e) {
        this.engine.state.status = 'error';
        this.engine.state.stopReason = friendlyError(e);
        this.log('error', `Search stopped: ${friendlyError(e)}`);
      } finally {
        this.running = null;
      }
      const st = this.engine.state;
      if (TERMINAL.includes(st.status)) await this._onFinished();
      else await this._checkpoint(true);
      if (!this.isActive() || st.status === STATUS.PAUSED) this.schedule.watchdog(false);
      this._publish(true);
    })();
    return this.running;
  }

  async _onFinished() {
    const st = this.engine.state;
    this.schedule.clearResume();
    this.schedule.watchdog(false);
    await this._loadHeadshots();
    const settings = sanitizeSettings(await this.getSettings());
    const msg = {
      complete: 'Search complete within configured limits.',
      partial: 'Search incomplete. Results represent discovered connections only.',
      cancelled: 'Search cancelled.',
      error: `Search stopped: ${st.stopReason}`,
    }[st.status];
    if (msg) this.log(st.status === 'complete' ? 'success' : 'warn', msg);
    if (st.stopReason === 'budget') this.log('warn', 'Request budget reached.');
    if (st.status !== 'cancelled' && (st.status === 'complete' || settings.saveIncompleteSearches)) {
      try {
        await this.history.add(this.historyEntry());
        await this.history.prune({ retentionDays: settings.historyRetentionDays, maxEntries: settings.historyMaxEntries });
      } catch {
        this.log('warn', 'Could not save this search to history.');
      }
    }
    await this._checkpoint(true);
  }

  // ---------- engine events ----------

  _onEngineEvent(e) {
    const st = this.engine?.state;
    switch (e.type) {
      case 'phase':
        if (this.meta?.kind === 'target') this.log('info', `Expanding ${e.side === 'f' ? 'your side' : 'target side'} (combined radius ${e.depth})…`);
        else if (e.phase === 'verify') this.log('info', e.depth === 0 ? 'Checking official verification status…' : `Checking official verification status of ${ordinalDepth(e.depth)}…`);
        else this.log('info', `Searching ${ordinalDepth(e.depth + 1)}…`);
        if (st?.kind === 'bfs' && st.side.depth === 1 && st.side.discovered === 1 && this.rootFriendCount > 0) {
          this.log('error', `Roblox returned no friends for ${this.meta.root.name}, although the account has ${this.rootFriendCount}. The friend list may be restricted, or your roblox.com session may have expired.`);
        }
        break;
      case 'verified':
        this.log('success', `Verified account found: ${e.name} (${e.distance} connection${e.distance === 1 ? '' : 's'} away).`);
        this._loadHeadshots().catch(() => {});
        break;
      case 'log':
        this._logDedup(e.level, e.message);
        break;
      case 'paused':
        this._onPaused(e);
        break;
      case 'error':
        this.log('error', e.message);
        break;
      default:
        break;
    }
    this._publish(false);
    this.checkpoints
      .maybeSave(() => this._checkpointRecord())
      .catch(() => {});
  }

  async _onPaused(e) {
    const settings = sanitizeSettings(await this.getSettings());
    if (e.reason === 'rate_limited') {
      const wait = Math.max(60000, e.retryAfterMs || 0);
      this.log('warn', 'Roblox rate limit reached. Search temporarily paused.');
      if (settings.autoResumeAfterRateLimit) {
        this.schedule.resumeAt(this.now() + wait);
        this.log('info', `Will resume automatically in about ${Math.round(wait / 60000)} min.`);
      }
    } else if (e.reason === 'auth') {
      this.log('error', 'Authentication required. Sign in to roblox.com in this browser, then press Resume.');
    } else if (e.reason === 'network') {
      this.log('error', 'Network connection lost. Search paused — press Resume when you are back online.');
    } else if (e.reason === 'user') {
      this.log('info', 'Search paused.');
    }
  }

  log(level, message) {
    this.activity.push({ t: this.now(), level, message: String(message).slice(0, 300) });
    if (this.activity.length > LIMITS.activityLogSize) this.activity.splice(0, this.activity.length - LIMITS.activityLogSize);
    this._publish(false);
  }

  _logDedup(level, message) {
    const last = this.activity[this.activity.length - 1];
    if (last && last.message === message && this.now() - last.t < 5000) return;
    this.log(level, message);
  }

  async _loadHeadshots() {
    if (!this.engine || this.meta?.demo || !this.source?.getHeadshots) return;
    const ids = new Set([this.meta.root.id]);
    if (this.meta.kind === 'bfs') for (const r of this.engine.results(LIMITS.maxResultsCap)) ids.add(r.id);
    else {
      ids.add(this.meta.target.id);
      for (const n of this.engine.result().path) ids.add(n.id);
    }
    const need = [...ids].filter((id) => !this.headshots.has(id));
    if (!need.length) return;
    const m = await this.source.getHeadshots(need, {});
    for (const [id, url] of m) this.headshots.set(id, url);
    this._publish(true);
  }

  // ---------- persistence ----------

  totals() {
    const s = this.scheduler.stats;
    const c = this.cache.stats;
    return {
      completed: this.base.completed + s.completed,
      failed: this.base.failed + s.failed,
      hits: this.base.hits + c.hits,
      misses: this.base.misses + c.misses,
    };
  }

  _checkpointRecord() {
    return {
      meta: this.meta,
      searchState: this.engine.state,
      activity: this.activity.slice(-80),
      totals: this.totals(),
    };
  }

  async _checkpoint(force) {
    if (!this.engine) return;
    try {
      if (force) await this.checkpoints.save(this._checkpointRecord());
      else await this.checkpoints.maybeSave(() => this._checkpointRecord());
    } catch {
      this.log('warn', 'Could not save search progress locally.');
    }
  }

  // ---------- read models ----------

  _requestStats() {
    const t = this.totals();
    if (this.meta?.demo) {
      return { ok: this.engine.state.requestsUsed, failed: 0, cacheHitRate: null };
    }
    const lookups = t.hits + t.misses;
    return { ok: t.completed, failed: t.failed, cacheHitRate: lookups ? t.hits / lookups : null };
  }

  _row(r) {
    return { ...r, avatar: this.headshots.get(r.id) || null, profileUrlAllowed: !this.meta.demo && !isDemoId(r.id) };
  }

  snapshot({ resultLimit } = {}) {
    if (!this.engine || !this.meta) return { search: null, activity: this.activity.slice(-60) };
    const st = this.engine.state;
    const stats = this.engine.stats();
    const out = {
      search: {
        ...this.meta,
        rootAvatar: this.headshots.get(this.meta.root.id) || null,
        status: st.status,
        stopReason: st.stopReason,
        startedAt: st.startedAt,
        finishedAt: st.finishedAt,
        stats: { ...stats, ...this._requestStats() },
      },
      activity: this.activity.slice(-60),
    };
    if (this.meta.kind === 'bfs') {
      out.search.results = this.engine.results(resultLimit ?? st.config.maxResults).map((r) => this._row(r));
      out.search.distribution = this.engine.depthDistribution();
      const top = this.engine.results(1)[0];
      out.search.closest = top ? { name: top.name, distance: top.distance } : null;
    } else {
      const res = this.engine.result();
      out.search.targetResult = { ...res, path: res.path.map((n) => ({ ...n, avatar: this.headshots.get(n.id) || null })) };
      out.search.target = { ...this.meta.target, avatar: this.headshots.get(this.meta.target.id) || null };
    }
    return out;
  }

  allResults() {
    if (!this.engine || this.meta.kind !== 'bfs') return [];
    return this.engine.results(Infinity).map((r) => this._row(r));
  }

  alternativePaths(id) {
    if (!this.engine || this.meta.kind !== 'bfs') return [];
    return this.engine.alternativePathsFor(toUserId(id), 5);
  }

  graph(opts) {
    if (!this.engine) return null;
    if (this.meta.kind === 'bfs') {
      const g = this.engine.graph(opts);
      return { ...g, demo: this.meta.demo, nodes: g.nodes.map((n) => ({ ...n, avatar: this.headshots.get(n.id) || null })) };
    }
    const r = this.engine.result();
    const nodes = r.path.map((n, i) => ({ ...n, depth: i, isRoot: i === 0, isTarget: i === r.path.length - 1 }));
    const edges = r.path.slice(1).map((n, i) => ({ from: r.path[i].id, to: n.id, alt: false }));
    return { root: this.meta.root.id, nodes, edges, demo: this.meta.demo, kind: 'target' };
  }

  historyEntry() {
    const snap = this.snapshot({ resultLimit: LIMITS.maxResultsCap });
    const s = snap.search;
    return {
      id: s.id,
      kind: s.kind,
      mode: s.mode,
      demo: s.demo,
      root: s.root,
      target: s.target || null,
      config: s.config,
      status: s.status,
      stopReason: s.stopReason,
      startedAt: s.startedAt,
      finishedAt: s.finishedAt || this.now(),
      stats: s.stats,
      results: (s.results || []).map(({ avatar, ...r }) => r),
      distribution: s.distribution || null,
      targetResult: s.targetResult ? { ...s.targetResult, path: s.targetResult.path.map(({ avatar, ...n }) => n) } : null,
    };
  }

  // ---------- publishing ----------

  _publish(force) {
    const send = () => {
      this.broadcastTimer = null;
      this.lastBroadcast = this.now();
      try {
        this.broadcast(this.snapshot());
      } catch {
        // no listeners
      }
    };
    if (force) {
      clearTimeout(this.broadcastTimer);
      return send();
    }
    if (this.broadcastTimer) return;
    const wait = Math.max(0, 300 - (this.now() - this.lastBroadcast));
    this.broadcastTimer = setTimeout(send, wait);
  }
}

export function friendlyError(e) {
  if (!e) return 'Unknown error.';
  if (e instanceof RequestError || e.kind) {
    switch (e.kind) {
      case 'auth':
        return 'Authentication required. Sign in to roblox.com in this browser.';
      case 'rate_limited':
        return 'Roblox rate limit reached. Try again in a minute.';
      case 'network':
        return 'Network error — check your internet connection.';
      case 'timeout':
        return 'Roblox did not respond in time.';
      case 'not_found':
        return e.message.startsWith('HTTP') ? 'Account or resource unavailable.' : e.message;
      case 'forbidden':
        return 'Access denied by Roblox.';
      case 'invalid_json':
      case 'unexpected':
        return 'Roblox returned an unexpected response. The API may have changed.';
      case 'server':
        return 'Roblox is having temporary problems. Try again shortly.';
      default:
        return e.message;
    }
  }
  return e.message || String(e);
}
