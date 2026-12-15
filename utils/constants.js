// Central configuration. Endpoint definitions live here so the API adapter can be
// updated in one place if Roblox changes paths or response formats.

export const EXTENSION_NAME = 'RoProximity';

/**
 * Roblox web API endpoints used by the adapter (all read-only).
 * Verified against create.roblox.com/docs/cloud/legacy/* in December 2026.
 *
 * `credentials`:
 *   'include' - the request is sent with the browser's existing roblox.com session.
 *               The extension never reads, stores or forwards the cookie itself.
 *   'omit'    - documented as working without authentication; sent anonymously.
 */
export const ENDPOINTS = {
  authenticatedUser: {
    method: 'GET',
    url: () => 'https://users.roblox.com/v1/users/authenticated',
    credentials: 'include',
  },
  usersByIds: {
    method: 'POST',
    url: () => 'https://users.roblox.com/v1/users',
    credentials: 'omit',
    batchSize: 100,
  },
  usersByUsernames: {
    method: 'POST',
    url: () => 'https://users.roblox.com/v1/usernames/users',
    credentials: 'omit',
    batchSize: 100,
  },
  friendsFind: {
    method: 'GET',
    // Paginated friend IDs. Profile fields (name, displayName, hasVerifiedBadge)
    // were removed from Friends API responses, so only `id` is read here.
    url: (userId, cursor, limit) => {
      const u = new URL(`https://friends.roblox.com/v1/users/${encodeURIComponent(userId)}/friends/find`);
      u.searchParams.set('limit', String(limit));
      if (cursor) u.searchParams.set('cursor', cursor);
      return u.toString();
    },
    credentials: 'include',
    pageSize: 50, // values above 50 return an empty page
    maxPages: 40, // Roblox caps friends at 1,000 => 20 pages; leave headroom
  },
  friendsCount: {
    method: 'GET',
    url: (userId) => `https://friends.roblox.com/v1/users/${encodeURIComponent(userId)}/friends/count`,
    credentials: 'include',
  },
  avatarHeadshots: {
    method: 'GET',
    url: (userIds, size = '150x150') => {
      const u = new URL('https://thumbnails.roblox.com/v1/users/avatar-headshot');
      u.searchParams.set('userIds', userIds.join(','));
      u.searchParams.set('size', size);
      u.searchParams.set('format', 'Png');
      u.searchParams.set('isCircular', 'false');
      return u.toString();
    },
    credentials: 'omit',
    batchSize: 100,
  },
};

export const PROFILE_URL = (userId) => `https://www.roblox.com/users/${encodeURIComponent(userId)}/profile`;

/** Hosts that thumbnail image URLs are allowed to point at. */
export const ALLOWED_IMAGE_HOST_SUFFIX = '.rbxcdn.com';

export const SEARCH_MODES = {
  quick: {
    id: 'quick',
    label: 'Quick',
    description: 'Up to 2 degrees, small request budget.',
    maxDepth: 2,
    requestBudget: 400,
  },
  standard: {
    id: 'standard',
    label: 'Standard',
    description: 'Up to 3 degrees, moderate request budget.',
    maxDepth: 3,
    requestBudget: 2500,
  },
  deep: {
    id: 'deep',
    label: 'Deep',
    description: 'Configurable depth. Graph size grows exponentially with depth.',
    maxDepth: 4,
    requestBudget: 8000,
  },
  target: {
    id: 'target',
    label: 'Target',
    description: 'Shortest accessible chain to one specific account.',
    maxDepth: 6,
    requestBudget: 3000,
  },
};

export const LIMITS = {
  maxDepthCap: 6,
  minDepth: 1,
  maxBudgetCap: 50000,
  minBudget: 20,
  maxConcurrencyCap: 4,
  maxResultsCap: 100,
  maxDiscoveredNodes: 200000,
  maxAltParents: 4,
  activityLogSize: 250,
};

export const DEFAULT_SETTINGS = {
  defaultMode: 'standard',
  deepMaxDepth: 4,
  requestBudget: 2500, // used by Deep mode; Quick/Standard use their own presets unless lower
  concurrency: 2,
  maxResults: 10,
  cacheTtlHours: 24,
  theme: 'dark',
  animations: true,
  graphMaxVerified: 15,
  graphShowLabels: true,
  graphShowAltEdges: false,
  historyRetentionDays: 30,
  historyMaxEntries: 50,
  saveIncompleteSearches: true,
  injectProfileButtons: true,
  autoResumeAfterRateLimit: true,
  demoMode: false,
};

export const SCHEDULER_DEFAULTS = {
  timeoutMs: 15000,
  maxRetries: 4,
  maxRateLimitRetries: 3,
  baseDelayMs: 800,
  maxDelayMs: 30000,
  defaultRateLimitWaitMs: 15000,
};

export const STATUS = {
  IDLE: 'idle',
  RUNNING: 'running',
  PAUSED: 'paused',
  COMPLETE: 'complete',
  PARTIAL: 'partial',
  CANCELLED: 'cancelled',
  ERROR: 'error',
};

export const MSG = {
  START: 'rp:start',
  START_TARGET: 'rp:startTarget',
  PAUSE: 'rp:pause',
  RESUME: 'rp:resume',
  CANCEL: 'rp:cancel',
  GET_STATE: 'rp:getState',
  GET_RESULTS: 'rp:getResults',
  GET_GRAPH: 'rp:getGraph',
  GET_HISTORY: 'rp:getHistory',
  DELETE_HISTORY: 'rp:deleteHistory',
  CLEAR_HISTORY: 'rp:clearHistory',
  CLEAR_CACHE: 'rp:clearCache',
  WHOAMI: 'rp:whoami',
  RESOLVE_USER: 'rp:resolveUser',
  DIAGNOSTICS: 'rp:diagnostics',
  OPEN_DASHBOARD: 'rp:openDashboard',
  OPEN_TARGET: 'rp:openTarget',
  STATE_UPDATE: 'rp:state',
};

export const PORT_NAME = 'roproximity-ui';
