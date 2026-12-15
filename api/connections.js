// friends.roblox.com: paginated friend ID lists.
// Responses contain IDs only; names and verification come from users.js / verification.js.

import { ENDPOINTS } from '../utils/constants.js';
import { toUserId } from '../utils/validation.js';
import { RequestError } from '../background/request-scheduler.js';

/**
 * Result shape:
 *   {ids:number[], complete:boolean, status:'ok'|'inaccessible'|'failed', reason?:string, fromCache?:boolean}
 *
 * Throws RequestError for conditions that must stop or pause the whole search:
 *   auth, rate_limited, budget, aborted.
 */
export function createConnectionsApi({ scheduler, cache }) {
  const ep = ENDPOINTS.friendsFind;

  async function getFriendIds(userId, ctx = {}) {
    const id = toUserId(userId);
    if (!id) return { ids: [], complete: false, status: 'failed', reason: 'invalid id' };

    if (cache) {
      const hit = await cache.get('connections', id);
      if (hit && Array.isArray(hit.ids)) return { ids: hit.ids, complete: true, status: 'ok', fromCache: true };
    }

    const ids = [];
    const seen = new Set();
    const seenCursors = new Set();
    let cursor = null;

    for (let page = 0; page < ep.maxPages; page++) {
      let json;
      try {
        json = await scheduler.request({
          url: ep.url(id, cursor, ep.pageSize),
          method: ep.method,
          credentials: ep.credentials,
          signal: ctx.signal,
          onNetworkAttempt: ctx.budget ? () => ctx.budget.consume() : undefined,
        });
      } catch (e) {
        // Without a valid session Roblox answers 403 "Request Context Failure" (error code 0).
        // That is an authentication problem for the whole search, not a private list.
        if (e.kind === 'forbidden' && e.body?.errors?.[0]?.code === 0) {
          throw new RequestError('auth', 'Roblox requires a signed-in session to read friend lists.', { status: 403 });
        }
        if (['auth', 'rate_limited', 'budget', 'aborted'].includes(e.kind)) {
          if (ids.length && e.kind !== 'aborted') e.partialIds = ids;
          throw e;
        }
        // 400 with Roblox error code 1 is returned for users whose list is unavailable
        // (including region privacy restrictions), as are 403/404.
        if (['bad_request', 'forbidden', 'not_found'].includes(e.kind)) {
          return { ids, complete: false, status: 'inaccessible', reason: `HTTP ${e.status}` };
        }
        return { ids, complete: false, status: 'failed', reason: e.kind };
      }

      const items = json?.PageItems;
      if (!Array.isArray(items)) {
        return { ids, complete: false, status: 'failed', reason: 'unexpected response format' };
      }
      for (const item of items) {
        const fid = toUserId(item?.id); // filters negative/invalid IDs seen on some legacy accounts
        if (fid && fid !== id && !seen.has(fid)) {
          seen.add(fid);
          ids.push(fid);
        }
      }
      const next = typeof json.NextCursor === 'string' && json.NextCursor ? json.NextCursor : null;
      const hasMore = json.HasMore === true || (json.HasMore === undefined && !!next);
      if (!hasMore || !next) {
        if (cache) await cache.set('connections', id, { ids });
        return { ids, complete: true, status: 'ok' };
      }
      if (seenCursors.has(next)) {
        return { ids, complete: false, status: 'failed', reason: 'pagination loop' };
      }
      seenCursors.add(next);
      cursor = next;
    }
    return { ids, complete: false, status: 'failed', reason: 'page limit reached' };
  }

  /** Public friend count (documented as working with or without auth). */
  async function getFriendCount(userId, ctx = {}) {
    const json = await scheduler.request({
      url: ENDPOINTS.friendsCount.url(userId),
      method: 'GET',
      credentials: ENDPOINTS.friendsCount.credentials,
      signal: ctx.signal,
      onNetworkAttempt: ctx.budget ? () => ctx.budget.consume() : undefined,
    });
    if (!json || !Number.isFinite(json.count)) throw new RequestError('unexpected', 'Unexpected friend count response.');
    return json.count;
  }

  return { getFriendIds, getFriendCount };
}
