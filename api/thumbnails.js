// thumbnails.roblox.com: avatar headshots (batch).

import { ENDPOINTS } from '../utils/constants.js';
import { toUserId, safeImageUrl } from '../utils/validation.js';

export function createThumbnailsApi({ scheduler, cache }) {
  const ep = ENDPOINTS.avatarHeadshots;

  /** Returns Map(id -> https image URL). Pending/blocked thumbnails are omitted. */
  async function getHeadshots(ids, ctx = {}) {
    const unique = [...new Set(ids.map(toUserId).filter(Boolean))];
    const out = new Map();
    if (!unique.length) return out;
    const cached = cache ? await cache.getMany('thumbnails', unique) : new Map();
    for (const [id, url] of cached) out.set(id, url);
    const need = unique.filter((id) => !cached.has(id));

    for (let i = 0; i < need.length; i += ep.batchSize) {
      const group = need.slice(i, i + ep.batchSize);
      let json;
      try {
        json = await scheduler.request({ url: ep.url(group), method: 'GET', credentials: ep.credentials, signal: ctx.signal });
      } catch (e) {
        if (e.kind === 'aborted') throw e;
        continue; // avatars are cosmetic; failures fall back to placeholders
      }
      const fresh = [];
      for (const row of Array.isArray(json?.data) ? json.data : []) {
        const id = toUserId(row?.targetId);
        const url = row?.state === 'Completed' ? safeImageUrl(row.imageUrl) : null;
        if (id && url && group.includes(id)) {
          out.set(id, url);
          fresh.push([id, url]);
        }
      }
      if (cache && fresh.length) await cache.setMany('thumbnails', fresh);
    }
    return out;
  }

  return { getHeadshots };
}
