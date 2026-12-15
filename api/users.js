// users.roblox.com: username/ID resolution, batch profile lookup, authenticated user.

import { ENDPOINTS } from '../utils/constants.js';
import { parseUserRecord, toUserId, cleanText } from '../utils/validation.js';
import { RequestError } from '../background/request-scheduler.js';

const chunk = (arr, n) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

export function createUsersApi({ scheduler, cache }) {
  const call = (ep, url, body, ctx = {}) =>
    scheduler.request({
      url,
      method: ep.method,
      body,
      credentials: ep.credentials,
      signal: ctx.signal,
      onNetworkAttempt: ctx.budget ? () => ctx.budget.consume() : undefined,
    });

  const requireDataArray = (json) => {
    if (!json || !Array.isArray(json.data)) {
      throw new RequestError('unexpected', 'Unexpected response format from users.roblox.com.');
    }
    return json.data;
  };

  /**
   * Batch profile lookup. Returns Map(id -> profile).
   * profile = {id, name, displayName, verified: true|false|null, checkedAt, missing?}
   * IDs absent from the response (deleted/banned) are returned with missing: true.
   */
  async function getUsersByIds(ids, ctx = {}) {
    const unique = [...new Set(ids.map(toUserId).filter(Boolean))];
    const out = new Map();
    if (!unique.length) return out;

    const cached = cache ? await cache.getMany('profiles', unique) : new Map();
    for (const [id, p] of cached) out.set(id, p);
    const need = unique.filter((id) => !cached.has(id));

    for (const group of chunk(need, ENDPOINTS.usersByIds.batchSize)) {
      const json = await call(ENDPOINTS.usersByIds, ENDPOINTS.usersByIds.url(), { userIds: group, excludeBannedUsers: true }, ctx);
      const checkedAt = Date.now();
      const fresh = [];
      for (const raw of requireDataArray(json)) {
        const rec = parseUserRecord(raw);
        if (!rec || !group.includes(rec.id)) continue;
        const p = { ...rec, checkedAt };
        out.set(rec.id, p);
        // Only cache records whose verification status is known.
        if (p.verified !== null) fresh.push([rec.id, p]);
      }
      for (const id of group) {
        if (!out.has(id)) out.set(id, { id, name: String(id), displayName: String(id), verified: false, missing: true, checkedAt });
      }
      if (cache && fresh.length) await cache.setMany('profiles', fresh);
    }
    return out;
  }

  /** Resolve usernames. Returns Map(lowercased requested username -> profile). */
  async function getUsersByUsernames(usernames, ctx = {}) {
    const out = new Map();
    for (const group of chunk([...new Set(usernames)], ENDPOINTS.usersByUsernames.batchSize)) {
      const json = await call(
        ENDPOINTS.usersByUsernames,
        ENDPOINTS.usersByUsernames.url(),
        { usernames: group, excludeBannedUsers: true },
        ctx,
      );
      const checkedAt = Date.now();
      for (const raw of requireDataArray(json)) {
        const rec = parseUserRecord(raw);
        if (!rec) continue;
        const requested = cleanText(raw.requestedUsername, 32) || rec.name;
        out.set(requested.toLowerCase(), { ...rec, checkedAt });
      }
    }
    return out;
  }

  /** Resolve parsed user input ({kind:'id'|'username'}) to a profile, or throw not_found. */
  async function resolveUser(parsed, ctx = {}) {
    if (parsed.kind === 'id') {
      const p = (await getUsersByIds([parsed.id], ctx)).get(parsed.id);
      if (!p || p.missing) throw new RequestError('not_found', `No active Roblox account has ID ${parsed.id}.`);
      return p;
    }
    if (parsed.kind === 'username') {
      const p = (await getUsersByUsernames([parsed.username], ctx)).get(parsed.username.toLowerCase());
      if (!p) throw new RequestError('not_found', `No active Roblox account is named “${parsed.username}”.`);
      return p;
    }
    throw new RequestError('bad_request', parsed.reason || 'Invalid account.');
  }

  /**
   * The account signed in to roblox.com in this browser, or null when signed out.
   * Uses the browser's own session; the cookie is never read by the extension.
   */
  async function getAuthenticatedUser(ctx = {}) {
    try {
      const json = await call(ENDPOINTS.authenticatedUser, ENDPOINTS.authenticatedUser.url(), undefined, ctx);
      const id = toUserId(json?.id);
      if (!id) return null;
      return {
        id,
        name: cleanText(json.name, 32) || String(id),
        displayName: cleanText(json.displayName, 40) || cleanText(json.name, 32) || String(id),
      };
    } catch (e) {
      if (e.kind === 'auth' || e.kind === 'forbidden') return null;
      throw e;
    }
  }

  return { getUsersByIds, getUsersByUsernames, resolveUser, getAuthenticatedUser };
}
