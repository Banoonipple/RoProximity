// Search checkpoints and search history persistence.
// The backend only needs get/put/delete/keys/all (IdbBackend or a test double).

const ACTIVE_KEY = 'active';

export class CheckpointStore {
  constructor(backend, { now = Date.now, minIntervalMs = 3000 } = {}) {
    this.backend = backend;
    this.now = now;
    this.minIntervalMs = minIntervalMs;
    this.lastSave = 0;
    this.pending = null;
  }

  /** Save immediately. `record` = {kind, searchState, meta}. */
  async save(record) {
    this.lastSave = this.now();
    await this.backend.put('checkpoints', ACTIVE_KEY, { ...record, savedAt: this.lastSave });
  }

  /** Save at most once per minIntervalMs; returns true if a save happened. */
  async maybeSave(getRecord) {
    if (this.now() - this.lastSave < this.minIntervalMs) return false;
    await this.save(getRecord());
    return true;
  }

  async load() {
    try {
      return (await this.backend.get('checkpoints', ACTIVE_KEY)) || null;
    } catch {
      return null;
    }
  }

  async clear() {
    await this.backend.delete('checkpoints', ACTIVE_KEY);
  }
}

export class HistoryStore {
  constructor(backend, { now = Date.now } = {}) {
    this.backend = backend;
    this.now = now;
  }

  async add(entry) {
    await this.backend.put('history', entry.id, entry);
  }

  async list() {
    const rows = (await this.backend.all('history')) || [];
    return rows.sort((a, b) => (b.finishedAt || b.startedAt) - (a.finishedAt || a.startedAt));
  }

  async get(id) {
    return this.backend.get('history', id);
  }

  async remove(id) {
    await this.backend.delete('history', id);
  }

  async clear() {
    await this.backend.clear('history');
  }

  /** Drop entries older than the retention window and beyond the max count. */
  async prune({ retentionDays, maxEntries }) {
    const rows = await this.list();
    const cutoff = this.now() - retentionDays * 86400000;
    const remove = rows.filter((r, i) => i >= maxEntries || (r.finishedAt || r.startedAt) < cutoff);
    for (const r of remove) await this.remove(r.id);
    return remove.length;
  }
}
