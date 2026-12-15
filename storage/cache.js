// Expiring key/value cache on top of a pluggable backend (IndexedDB in the extension,
// in-memory in tests). Tracks hit/miss statistics for the diagnostics view.

export class MemoryBackend {
  constructor() {
    this.stores = new Map();
  }
  _s(store) {
    if (!this.stores.has(store)) this.stores.set(store, new Map());
    return this.stores.get(store);
  }
  async getMany(store, keys) {
    const s = this._s(store);
    return keys.map((k) => s.get(k));
  }
  async putMany(store, entries) {
    const s = this._s(store);
    for (const [k, v] of entries) s.set(k, v);
  }
  async delete(store, key) {
    this._s(store).delete(key);
  }
  async clear(store) {
    this._s(store).clear();
  }
  async count(store) {
    return this._s(store).size;
  }
  async keys(store) {
    return [...this._s(store).keys()];
  }
}

export class TTLCache {
  /**
   * @param {object} backend  MemoryBackend | IdbBackend
   * @param {object} opts {ttlMs: {store: ms}, defaultTtlMs, now}
   */
  constructor(backend, opts = {}) {
    this.backend = backend;
    this.ttlMs = opts.ttlMs || {};
    this.defaultTtlMs = opts.defaultTtlMs ?? 24 * 3600 * 1000;
    this.now = opts.now || Date.now;
    this.stats = { hits: 0, misses: 0, expired: 0 };
  }

  setTtl(store, ms) {
    this.ttlMs[store] = ms;
  }

  _ttl(store) {
    return this.ttlMs[store] ?? this.defaultTtlMs;
  }

  /** Returns Map(key -> value) for fresh entries only. */
  async getMany(store, keys) {
    const out = new Map();
    if (!keys.length) return out;
    const ttl = this._ttl(store);
    if (ttl <= 0) {
      this.stats.misses += keys.length;
      return out;
    }
    let rows;
    try {
      rows = await this.backend.getMany(store, keys);
    } catch {
      this.stats.misses += keys.length;
      return out;
    }
    const now = this.now();
    const stale = [];
    keys.forEach((k, i) => {
      const row = rows[i];
      if (row && typeof row === 'object' && Number.isFinite(row.t) && now - row.t < ttl) {
        out.set(k, row.v);
        this.stats.hits++;
      } else {
        if (row) {
          this.stats.expired++;
          stale.push(k);
        }
        this.stats.misses++;
      }
    });
    for (const k of stale) this.backend.delete(store, k).catch(() => {});
    return out;
  }

  async get(store, key) {
    const m = await this.getMany(store, [key]);
    return m.get(key);
  }

  async setMany(store, entries) {
    if (this._ttl(store) <= 0 || !entries.length) return;
    const t = this.now();
    try {
      await this.backend.putMany(store, entries.map(([k, v]) => [k, { v, t }]));
    } catch {
      // Cache writes are best-effort; a full disk must not break the search.
    }
  }

  async set(store, key, value) {
    return this.setMany(store, [[key, value]]);
  }

  async clear(store) {
    await this.backend.clear(store);
  }

  get hitRate() {
    const total = this.stats.hits + this.stats.misses;
    return total ? this.stats.hits / total : 0;
  }

  resetStats() {
    this.stats = { hits: 0, misses: 0, expired: 0 };
  }
}

export const CACHE_STORES = ['profiles', 'connections', 'thumbnails'];
