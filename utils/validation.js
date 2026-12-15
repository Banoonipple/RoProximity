// Input validation and defensive parsing of untrusted data (user input and API responses).

import { LIMITS, SEARCH_MODES, DEFAULT_SETTINGS, ALLOWED_IMAGE_HOST_SUFFIX } from './constants.js';

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const USER_ID_RE = /^[0-9]{1,19}$/;

/**
 * Parse what the user typed into the account box.
 * Accepts a username, a numeric ID, "id:123", or a roblox.com profile URL.
 * @returns {{kind:'id', id:number} | {kind:'username', username:string} | {kind:'invalid', reason:string}}
 */
export function parseUserInput(raw) {
  if (typeof raw !== 'string') return { kind: 'invalid', reason: 'Enter a Roblox username or user ID.' };
  let s = raw.trim();
  if (!s) return { kind: 'invalid', reason: 'Enter a Roblox username or user ID.' };

  const urlMatch = s.match(/roblox\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?users\/(\d+)/i);
  if (urlMatch) s = urlMatch[1];
  if (/^id:\s*/i.test(s)) s = s.replace(/^id:\s*/i, '');
  if (s.startsWith('@')) s = s.slice(1);

  if (USER_ID_RE.test(s)) {
    const id = Number(s);
    if (!Number.isSafeInteger(id) || id <= 0) return { kind: 'invalid', reason: 'That user ID is out of range.' };
    return { kind: 'id', id };
  }
  if (USERNAME_RE.test(s) && !s.startsWith('_') && !s.endsWith('_')) {
    return { kind: 'username', username: s };
  }
  return {
    kind: 'invalid',
    reason: 'Usernames are 3–20 letters, numbers or one underscore (not at the start or end).',
  };
}

export function isValidUserId(v) {
  return Number.isSafeInteger(v) && v > 0;
}

/** Coerce an unknown value into a positive user ID or null. */
export function toUserId(v) {
  const n = typeof v === 'string' && USER_ID_RE.test(v) ? Number(v) : v;
  return isValidUserId(n) ? n : null;
}

/** Strip control characters and clamp length. Rendering always uses textContent. */
export function cleanText(v, max = 64) {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '').slice(0, max);
}

/**
 * Validate a user object from users.roblox.com. Returns null if unusable.
 * hasVerifiedBadge is kept as null (unknown) when missing or malformed rather
 * than being assumed false.
 */
export function parseUserRecord(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const id = toUserId(obj.id);
  if (!id) return null;
  const name = cleanText(obj.name, 32);
  if (!name) return null;
  return {
    id,
    name,
    displayName: cleanText(obj.displayName, 40) || name,
    verified: typeof obj.hasVerifiedBadge === 'boolean' ? obj.hasVerifiedBadge : null,
  };
}

/** Only allow https images served from Roblox's CDN. */
export function safeImageUrl(v) {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:') return null;
    if (!u.hostname.endsWith(ALLOWED_IMAGE_HOST_SUFFIX)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const clampInt = (v, min, max, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
};

/** Merge stored settings with defaults and clamp every value to a safe range. */
export function sanitizeSettings(input) {
  const s = { ...DEFAULT_SETTINGS, ...(input && typeof input === 'object' ? input : {}) };
  const d = DEFAULT_SETTINGS;
  return {
    defaultMode: ['quick', 'standard', 'deep'].includes(s.defaultMode) ? s.defaultMode : d.defaultMode,
    deepMaxDepth: clampInt(s.deepMaxDepth, LIMITS.minDepth, LIMITS.maxDepthCap, d.deepMaxDepth),
    requestBudget: clampInt(s.requestBudget, LIMITS.minBudget, LIMITS.maxBudgetCap, d.requestBudget),
    concurrency: clampInt(s.concurrency, 1, LIMITS.maxConcurrencyCap, d.concurrency),
    maxResults: clampInt(s.maxResults, 1, LIMITS.maxResultsCap, d.maxResults),
    cacheTtlHours: clampInt(s.cacheTtlHours, 0, 24 * 14, d.cacheTtlHours),
    theme: ['dark', 'midnight', 'light'].includes(s.theme) ? s.theme : d.theme,
    animations: Boolean(s.animations),
    graphMaxVerified: clampInt(s.graphMaxVerified, 1, 50, d.graphMaxVerified),
    graphShowLabels: Boolean(s.graphShowLabels),
    graphShowAltEdges: Boolean(s.graphShowAltEdges),
    historyRetentionDays: clampInt(s.historyRetentionDays, 1, 365, d.historyRetentionDays),
    historyMaxEntries: clampInt(s.historyMaxEntries, 1, 500, d.historyMaxEntries),
    saveIncompleteSearches: Boolean(s.saveIncompleteSearches),
    injectProfileButtons: Boolean(s.injectProfileButtons),
    autoResumeAfterRateLimit: Boolean(s.autoResumeAfterRateLimit),
    demoMode: Boolean(s.demoMode),
  };
}

/**
 * Build the search configuration for a mode from (sanitized) settings.
 * Quick and Standard keep their own depth; their budget never exceeds the user's budget.
 */
export function buildSearchConfig(mode, settings, overrides = {}) {
  const preset = SEARCH_MODES[mode] || SEARCH_MODES.standard;
  const s = sanitizeSettings(settings);
  let maxDepth = preset.maxDepth;
  let requestBudget = Math.min(preset.requestBudget, s.requestBudget);
  if (mode === 'deep') {
    maxDepth = s.deepMaxDepth;
    requestBudget = s.requestBudget;
  }
  if (mode === 'target') {
    requestBudget = Math.max(preset.requestBudget, s.requestBudget);
  }
  if (overrides.maxDepth != null) maxDepth = clampInt(overrides.maxDepth, LIMITS.minDepth, LIMITS.maxDepthCap, maxDepth);
  if (overrides.requestBudget != null) {
    requestBudget = clampInt(overrides.requestBudget, LIMITS.minBudget, LIMITS.maxBudgetCap, requestBudget);
  }
  return {
    mode: preset.id,
    maxDepth,
    requestBudget,
    concurrency: s.concurrency,
    maxResults: s.maxResults,
    maxDiscovered: LIMITS.maxDiscoveredNodes,
  };
}
