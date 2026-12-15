// MV3 service worker entry point. Wires storage, scheduler, API and the search manager,
// and exposes a small message API to the popup, dashboard and content script.
//
// Lifecycle: Chrome may stop this worker when idle. Search progress is checkpointed to
// IndexedDB; on the next wake-up (UI opened, alarm fired, browser start) the checkpoint is
// restored and a running search continues. A chrome.alarms watchdog wakes the worker
// about once a minute while a search is marked running — a supported scheduling API,
// not a keep-alive hack.

import { RequestScheduler } from './request-scheduler.js';
import { SearchManager, friendlyError } from './search-manager.js';
import { createRobloxApi } from '../api/roblox-api.js';
import { TTLCache, CACHE_STORES } from '../storage/cache.js';
import { IdbBackend } from '../storage/database.js';
import { CheckpointStore, HistoryStore } from '../storage/checkpoints.js';
import { MSG, PORT_NAME, ENDPOINTS, DEFAULT_SETTINGS } from '../utils/constants.js';
import { sanitizeSettings, toUserId } from '../utils/validation.js';
import { csvField } from '../utils/formatting.js';

const RESUME_ALARM = 'rp-resume-after-rate-limit';
const WATCHDOG_ALARM = 'rp-watchdog';

const backend = new IdbBackend();
const cache = new TTLCache(backend);
const checkpoints = new CheckpointStore(backend);
const history = new HistoryStore(backend);
const ports = new Set();
let schedulerEvents = [];

const scheduler = new RequestScheduler({
  onEvent: (e) => {
    schedulerEvents.push({ t: Date.now(), ...e });
    if (schedulerEvents.length > 50) schedulerEvents = schedulerEvents.slice(-50);
  },
});
const api = createRobloxApi({ scheduler, cache });

async function getSettings() {
  const { settings } = await chrome.storage.sync.get('settings');
  return sanitizeSettings(settings);
}

function applyCacheSettings(settings) {
  const ttl = settings.cacheTtlHours * 3600 * 1000;
  for (const s of CACHE_STORES) cache.setTtl(s, ttl);
  // Verification badges can change; never cache them longer than 24h.
  cache.setTtl('profiles', Math.min(ttl, 24 * 3600 * 1000));
}

const manager = new SearchManager({
  api,
  scheduler,
  cache,
  checkpoints,
  history,
  getSettings,
  schedule: {
    resumeAt: (when) => chrome.alarms.create(RESUME_ALARM, { when }),
    clearResume: () => chrome.alarms.clear(RESUME_ALARM),
    watchdog: (on) => (on ? chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 1 }) : chrome.alarms.clear(WATCHDOG_ALARM)),
  },
  broadcast: (state) => {
    for (const port of ports) {
      try {
        port.postMessage({ type: MSG.STATE_UPDATE, state });
      } catch {
        ports.delete(port);
      }
    }
  },
});

const ready = (async () => {
  const settings = await getSettings();
  applyCacheSettings(settings);
  scheduler.setConcurrency(settings.concurrency);
  await manager.restore();
})().catch((e) => console.warn('[RoProximity] restore failed', e?.message));

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install') {
    await chrome.storage.sync.set({ settings: { ...DEFAULT_SETTINGS } });
  }
});

chrome.runtime.onStartup.addListener(() => {
  // Importing this module already triggers restore(); nothing else needed.
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.settings) {
    const s = sanitizeSettings(changes.settings.newValue);
    applyCacheSettings(s);
    if (!manager.isActive()) scheduler.setConcurrency(s.concurrency);
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  await ready;
  if (alarm.name === RESUME_ALARM) {
    const st = manager.engine?.state;
    if (st?.status === 'paused' && st.stopReason === 'rate_limited') await manager.resume();
  }
  // WATCHDOG_ALARM: waking the worker is enough; restore() resumes running searches.
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME || port.sender?.id !== chrome.runtime.id) return;
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  ready.then(() => port.postMessage({ type: MSG.STATE_UPDATE, state: manager.snapshot() }));
});

async function openDashboard(hash = '') {
  const url = chrome.runtime.getURL(`dashboard/dashboard.html${hash}`);
  await chrome.tabs.create({ url });
}

async function diagnostics() {
  const counts = {};
  for (const s of [...CACHE_STORES, 'history']) {
    try {
      counts[s] = await backend.count(s);
    } catch {
      counts[s] = null;
    }
  }
  const cp = await checkpoints.load();
  let auth = null;
  try {
    const u = await api.users.getAuthenticatedUser();
    auth = u ? { signedIn: true, name: u.name, id: u.id } : { signedIn: false };
  } catch (e) {
    auth = { signedIn: null, error: friendlyError(e) };
  }
  return {
    version: chrome.runtime.getManifest().version,
    userAgent: navigator.userAgent,
    auth,
    scheduler: { ...scheduler.stats, concurrency: scheduler.concurrency, active: scheduler.active, queued: scheduler.queued },
    schedulerEvents: schedulerEvents.slice(-20),
    cache: { ...cache.stats, hitRate: cache.hitRate, counts },
    checkpoint: cp ? { savedAt: cp.savedAt, status: cp.searchState?.status, approxBytes: JSON.stringify(cp).length } : null,
    endpoints: Object.entries(ENDPOINTS).map(([key, ep]) => ({
      key,
      method: ep.method,
      credentials: ep.credentials,
      host: new URL(key === 'avatarHeadshots' ? ep.url([1]) : ep.url(1, null, 1)).host,
    })),
    activity: manager.activity.slice(-120),
  };
}

function exportSearch(entry, format) {
  if (!entry) throw new Error('Nothing to export.');
  const base = {
    tool: 'RoProximity',
    syntheticDemoData: !!entry.demo,
    searchedAt: new Date(entry.startedAt).toISOString(),
    finishedAt: entry.finishedAt ? new Date(entry.finishedAt).toISOString() : null,
    completeness: entry.status === 'complete' ? 'complete within configured limits' : 'partial — discovered connections only',
    configuration: { mode: entry.mode, maxDepth: entry.config.maxDepth, requestBudget: entry.config.requestBudget, maxResults: entry.config.maxResults },
    startingAccount: entry.root.name,
  };
  const rows = entry.kind === 'target'
    ? entry.targetResult?.found
      ? [{ name: entry.target.name, displayName: entry.target.displayName, distance: entry.targetResult.distance, confirmedShortest: entry.targetResult.confirmed, path: entry.targetResult.path.map((n) => n.name) }]
      : []
    : entry.results.map((r) => ({ name: r.name, displayName: r.displayName, distance: r.distance, confirmedShortest: r.confirmed, path: r.path.map((n) => n.name) }));

  if (format === 'json') return { mime: 'application/json', text: JSON.stringify({ ...base, results: rows }, null, 2) };
  if (format === 'csv') {
    const lines = [['rank', 'username', 'display_name', 'distance', 'confirmed_shortest', 'path', 'searched_at', 'mode', 'max_depth', 'completeness', 'synthetic_demo'].join(',')];
    rows.forEach((r, i) =>
      lines.push([i + 1, r.name, r.displayName, r.distance, r.confirmedShortest, r.path.join(' > '), base.searchedAt, base.configuration.mode, base.configuration.maxDepth, base.completeness, base.syntheticDemoData].map(csvField).join(',')),
    );
    return { mime: 'text/csv', text: lines.join('\r\n') };
  }
  const lines = [
    `RoProximity results${base.syntheticDemoData ? ' — SYNTHETIC DEMO DATA, NOT REAL ROBLOX ACCOUNTS' : ''}`,
    `Searched: ${base.searchedAt}`,
    `Starting account: ${base.startingAccount}`,
    `Mode: ${base.configuration.mode}, max depth ${base.configuration.maxDepth}, budget ${base.configuration.requestBudget}`,
    `Completeness: ${base.completeness}`,
    '',
  ];
  rows.forEach((r, i) => {
    lines.push(`${String(i + 1).padStart(2, '0')}  ${r.name} ✓  — ${r.distance} connection${r.distance === 1 ? '' : 's'}${r.confirmedShortest ? '' : ' (shortest discovered so far)'}`);
    lines.push(`    ${r.path.join(' → ')}`);
  });
  if (!rows.length) lines.push('No verified accounts found within the configured limits.');
  return { mime: 'text/plain', text: lines.join('\n') };
}

const handlers = {
  [MSG.GET_STATE]: () => manager.snapshot(),
  [MSG.START]: (m) => manager.start({ input: m.input, mode: m.mode, maxDepth: m.maxDepth, demo: m.demo }),
  [MSG.START_TARGET]: (m) => manager.startTarget({ input: m.input, target: m.target, maxDepth: m.maxDepth, demo: m.demo }),
  [MSG.PAUSE]: () => manager.pause(),
  [MSG.RESUME]: () => manager.resume(),
  [MSG.CANCEL]: () => manager.cancel(),
  [MSG.GET_RESULTS]: (m) => (m.altFor != null ? { alternatives: manager.alternativePaths(m.altFor) } : { results: manager.allResults() }),
  [MSG.GET_GRAPH]: (m) => manager.graph({ maxVerified: m.maxVerified, includeAlt: m.includeAlt }),
  [MSG.GET_HISTORY]: async (m) => (m.id ? history.get(m.id) : history.list()),
  [MSG.DELETE_HISTORY]: async (m) => {
    await history.remove(m.id);
    return true;
  },
  [MSG.CLEAR_HISTORY]: async () => {
    await history.clear();
    return true;
  },
  [MSG.CLEAR_CACHE]: async () => {
    for (const s of CACHE_STORES) await cache.clear(s);
    cache.resetStats();
    return true;
  },
  [MSG.WHOAMI]: async () => api.users.getAuthenticatedUser(),
  [MSG.DIAGNOSTICS]: () => diagnostics(),
  [MSG.OPEN_DASHBOARD]: (m) => openDashboard(typeof m.hash === 'string' && /^#[a-z0-9=&-]*$/i.test(m.hash) ? m.hash : ''),
  [MSG.OPEN_TARGET]: (m) => {
    const id = toUserId(m.targetId);
    if (!id) throw new Error('Invalid user.');
    return openDashboard(m.self ? `#overview&start=${id}` : `#target&id=${id}`);
  },
  'rp:export': async (m) => {
    const entry = m.historyId ? await history.get(m.historyId) : manager.engine ? manager.historyEntry() : null;
    return exportSearch(entry, ['json', 'csv', 'text'].includes(m.format) ? m.format : 'json');
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !msg || typeof msg.type !== 'string') return false;
  const handler = handlers[msg.type];
  if (!handler) return false;
  // Content scripts may only ask to open the dashboard for a profile.
  if (sender.tab && sender.url && !sender.url.startsWith(chrome.runtime.getURL('')) && msg.type !== MSG.OPEN_TARGET) return false;
  ready
    .then(() => handler(msg))
    .then((data) => sendResponse({ ok: true, data }))
    .catch((e) => sendResponse({ ok: false, error: friendlyError(e) }));
  return true;
});
