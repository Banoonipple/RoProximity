// Central request scheduler: conservative concurrency, timeouts, deduplication,
// Retry-After handling and exponential backoff with jitter. Pure module (no chrome.*)
// so it can be unit tested in Node.

import { SCHEDULER_DEFAULTS } from '../utils/constants.js';

export class RequestError extends Error {
  /**
   * kind: bad_request | auth | forbidden | not_found | rate_limited | server | network |
   *       timeout | invalid_json | unexpected | aborted | budget
   */
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'RequestError';
    this.kind = kind;
    this.status = extra.status ?? null;
    this.retryAfterMs = extra.retryAfterMs ?? null;
    this.body = extra.body ?? null;
  }

  get retryable() {
    return ['rate_limited', 'server', 'network', 'timeout'].includes(this.kind);
  }
}

/** Parse a Retry-After header (delta-seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null || value === '') return null;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, Math.min(secs * 1000, 10 * 60 * 1000));
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, Math.min(date - now, 10 * 60 * 1000));
  return null;
}

export function classifyStatus(status) {
  if (status === 400) return 'bad_request';
  if (status === 401) return 'auth';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status >= 500 && status <= 599) return 'server';
  return 'unexpected';
}

const defaultSleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new RequestError('aborted', 'Request cancelled.'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new RequestError('aborted', 'Request cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

export class RequestScheduler {
  constructor(opts = {}) {
    this.fetchImpl = opts.fetchImpl || ((...a) => fetch(...a));
    this.concurrency = Math.max(1, opts.concurrency || 2);
    this.timeoutMs = opts.timeoutMs ?? SCHEDULER_DEFAULTS.timeoutMs;
    this.maxRetries = opts.maxRetries ?? SCHEDULER_DEFAULTS.maxRetries;
    this.maxRateLimitRetries = opts.maxRateLimitRetries ?? SCHEDULER_DEFAULTS.maxRateLimitRetries;
    this.baseDelayMs = opts.baseDelayMs ?? SCHEDULER_DEFAULTS.baseDelayMs;
    this.maxDelayMs = opts.maxDelayMs ?? SCHEDULER_DEFAULTS.maxDelayMs;
    this.defaultRateLimitWaitMs = opts.defaultRateLimitWaitMs ?? SCHEDULER_DEFAULTS.defaultRateLimitWaitMs;
    this.sleep = opts.sleep || defaultSleep;
    this.random = opts.random || Math.random;
    this.now = opts.now || Date.now;
    this.onEvent = opts.onEvent || (() => {});

    this.active = 0;
    this.waiting = [];
    this.inflight = new Map();
    this.cooldownUntil = 0;
    this.csrfToken = null;
    this.stats = { completed: 0, failed: 0, retried: 0, rateLimited: 0, deduped: 0 };
  }

  setConcurrency(n) {
    this.concurrency = Math.max(1, Math.floor(n) || 1);
    this._drain();
  }

  resetStats() {
    this.stats = { completed: 0, failed: 0, retried: 0, rateLimited: 0, deduped: 0 };
  }

  get queued() {
    return this.waiting.length;
  }

  /**
   * Perform a JSON request.
   * @param {object} req {url, method, body, credentials, signal, onNetworkAttempt}
   *   onNetworkAttempt is called once per real HTTP attempt (used for budgets).
   */
  request(req) {
    const method = req.method || 'GET';
    const key = `${method} ${req.url} ${req.body ? JSON.stringify(req.body) : ''} ${req.credentials || ''}`;
    const existing = this.inflight.get(key);
    if (existing) {
      this.stats.deduped++;
      return existing;
    }
    const p = this._run({ ...req, method }).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  async _run(req) {
    let attempt = 0;
    let rateLimitHits = 0;
    let csrfRetried = false;
    for (;;) {
      if (req.signal?.aborted) throw new RequestError('aborted', 'Request cancelled.');
      await this._waitCooldown(req.signal);
      await this._acquire(req.signal);
      let result;
      try {
        req.onNetworkAttempt?.();
        result = await this._once(req);
      } catch (err) {
        result = { error: err };
      } finally {
        this._release();
      }

      if (!result.error) {
        this.stats.completed++;
        return result.data;
      }
      const err = result.error;
      if (err.kind === 'aborted' || err.kind === 'budget') throw err;

      // Roblox CSRF protocol: a 403 carrying x-csrf-token means "retry with this token".
      if (err.kind === 'forbidden' && err.csrfToken && !csrfRetried) {
        this.csrfToken = err.csrfToken;
        csrfRetried = true;
        continue;
      }

      if (err.kind === 'rate_limited') {
        this.stats.rateLimited++;
        rateLimitHits++;
        const wait = err.retryAfterMs ?? this._backoff(rateLimitHits, this.defaultRateLimitWaitMs);
        this.cooldownUntil = Math.max(this.cooldownUntil, this.now() + wait);
        this.onEvent({ type: 'rate_limited', waitMs: wait, hits: rateLimitHits });
        if (rateLimitHits > this.maxRateLimitRetries) {
          this.stats.failed++;
          throw err;
        }
        this.stats.retried++;
        continue;
      }

      if (err.retryable && attempt < this.maxRetries) {
        attempt++;
        this.stats.retried++;
        const wait = this._backoff(attempt, this.baseDelayMs);
        this.onEvent({ type: 'retry', kind: err.kind, attempt, waitMs: wait });
        await this.sleep(wait, req.signal);
        continue;
      }
      this.stats.failed++;
      throw err;
    }
  }

  _backoff(attempt, base) {
    const exp = Math.min(this.maxDelayMs, base * 2 ** (attempt - 1));
    return Math.round(exp * (0.5 + this.random() * 0.5));
  }

  async _waitCooldown(signal) {
    const wait = this.cooldownUntil - this.now();
    if (wait > 0) await this.sleep(wait, signal);
  }

  _acquire(signal) {
    if (this.active < this.concurrency) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, signal };
      const onAbort = () => {
        const i = this.waiting.indexOf(entry);
        if (i >= 0) this.waiting.splice(i, 1);
        reject(new RequestError('aborted', 'Request cancelled.'));
      };
      entry.cleanup = () => signal?.removeEventListener('abort', onAbort);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(entry);
    });
  }

  _release() {
    this.active--;
    this._drain();
  }

  _drain() {
    while (this.active < this.concurrency && this.waiting.length) {
      const next = this.waiting.shift();
      next.cleanup?.();
      this.active++;
      next.resolve();
    }
  }

  async _once(req) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const onAbort = () => controller.abort();
    req.signal?.addEventListener('abort', onAbort, { once: true });

    const headers = { Accept: 'application/json' };
    if (req.body !== undefined) headers['Content-Type'] = 'application/json';
    if (req.method !== 'GET' && this.csrfToken && req.credentials === 'include') {
      headers['x-csrf-token'] = this.csrfToken;
    }

    let res;
    try {
      res = await this.fetchImpl(req.url, {
        method: req.method,
        headers,
        body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
        credentials: req.credentials || 'omit',
        signal: controller.signal,
        cache: 'no-store',
        redirect: 'error',
      });
    } catch (e) {
      if (req.signal?.aborted) throw new RequestError('aborted', 'Request cancelled.');
      if (timedOut) throw new RequestError('timeout', `Request timed out after ${this.timeoutMs} ms.`);
      throw new RequestError('network', 'Network error — check your connection.');
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
    }

    let text = '';
    try {
      text = await res.text();
    } catch {
      throw new RequestError('network', 'Connection dropped while reading the response.');
    }

    if (!res.ok) {
      const kind = classifyStatus(res.status);
      let body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      const err = new RequestError(kind, `HTTP ${res.status}`, {
        status: res.status,
        body,
        retryAfterMs: kind === 'rate_limited' ? parseRetryAfter(res.headers?.get?.('retry-after'), this.now()) : null,
      });
      if (kind === 'forbidden') err.csrfToken = res.headers?.get?.('x-csrf-token') || null;
      throw err;
    }

    if (!text) return { data: null };
    try {
      return { data: JSON.parse(text) };
    } catch {
      throw new RequestError('invalid_json', 'Roblox returned a response that was not valid JSON.', {
        status: res.status,
      });
    }
  }
}

/** Request budget shared by everything that hits the network during one search. */
export class RequestBudget {
  constructor(limit, used = 0) {
    this.limit = limit;
    this.used = used;
  }
  get remaining() {
    return Math.max(0, this.limit - this.used);
  }
  get exhausted() {
    return this.used >= this.limit;
  }
  consume() {
    if (this.used >= this.limit) throw new RequestError('budget', 'Request budget exhausted.');
    this.used++;
  }
}
