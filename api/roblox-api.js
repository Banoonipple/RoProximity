// Roblox API adapter. Everything that knows about Roblox endpoints is behind this
// facade; the search engine only sees the generic "data source" interface below.

import { createUsersApi } from './users.js';
import { createConnectionsApi } from './connections.js';
import { createVerificationApi } from './verification.js';
import { createThumbnailsApi } from './thumbnails.js';

export function createRobloxApi({ scheduler, cache }) {
  const users = createUsersApi({ scheduler, cache });
  const connections = createConnectionsApi({ scheduler, cache });
  const verification = createVerificationApi({ users });
  const thumbnails = createThumbnailsApi({ scheduler, cache });
  return { users, connections, verification, thumbnails };
}

/**
 * Data source consumed by the BFS engines.
 *   getConnections(id, ctx) -> {ids, complete, status, reason}
 *   getProfiles(ids, ctx)   -> Map(id -> {id, name, displayName, verified, checkedAt, missing?})
 *   getHeadshots(ids, ctx)  -> Map(id -> url)
 */
export function createRobloxSource(api) {
  return {
    synthetic: false,
    getConnections: (id, ctx) => api.connections.getFriendIds(id, ctx),
    getProfiles: (ids, ctx) => api.users.getUsersByIds(ids, ctx),
    getHeadshots: (ids, ctx) => api.thumbnails.getHeadshots(ids, ctx),
  };
}
