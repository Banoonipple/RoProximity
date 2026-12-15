// Shared helpers for extension pages (popup, dashboard, settings).

import { MSG, PORT_NAME, PROFILE_URL } from './constants.js';
import { sanitizeSettings } from './validation.js';
import { pathToText } from './formatting.js';

/** Send a command to the service worker. Resolves with data or rejects with a friendly Error. */
export async function send(type, payload = {}) {
  let res;
  try {
    res = await chrome.runtime.sendMessage({ type, ...payload });
  } catch {
    throw new Error('The RoProximity background service is not responding. Try reopening this page.');
  }
  if (!res) throw new Error('No response from the background service.');
  if (!res.ok) throw new Error(res.error || 'Something went wrong.');
  return res.data;
}

/** Live state subscription that reconnects if the service worker restarts. */
export function subscribe(onState) {
  let port;
  let closed = false;
  const connect = () => {
    port = chrome.runtime.connect({ name: PORT_NAME });
    port.onMessage.addListener((m) => {
      if (m?.type === MSG.STATE_UPDATE) onState(m.state);
    });
    port.onDisconnect.addListener(() => {
      if (!closed) setTimeout(connect, 500);
    });
  };
  connect();
  return () => {
    closed = true;
    port?.disconnect();
  };
}

export async function loadSettings() {
  const { settings } = await chrome.storage.sync.get('settings');
  return sanitizeSettings(settings);
}

export async function saveSettings(partial) {
  const current = await loadSettings();
  const next = sanitizeSettings({ ...current, ...partial });
  await chrome.storage.sync.set({ settings: next });
  return next;
}

/** Apply theme + motion preferences to <html>. */
export function applyAppearance(settings) {
  document.documentElement.dataset.theme = settings.theme;
  document.documentElement.dataset.motion = settings.animations ? 'on' : 'off';
}

export function openProfile(id) {
  chrome.tabs.create({ url: PROFILE_URL(id) });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export const copyPath = (path) => copyText(pathToText(path));

export function downloadText(filename, mime, text) {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function exportResults({ historyId, format }) {
  const { mime, text } = await send('rp:export', { historyId, format });
  const ext = { json: 'json', csv: 'csv', text: 'txt' }[format];
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  downloadText(`roproximity-${stamp}.${ext}`, mime, text);
}

export const STATUS_TEXT = {
  idle: 'Idle',
  running: 'Searching',
  paused: 'Paused',
  complete: 'Complete',
  partial: 'Partial',
  cancelled: 'Cancelled',
  error: 'Error',
};

export function pausedReasonText(reason) {
  return (
    {
      rate_limited: 'Roblox rate limit reached. Search temporarily paused.',
      auth: 'Authentication required. Sign in to roblox.com, then resume.',
      network: 'Network connection lost. Resume when you are back online.',
      user: 'Paused.',
    }[reason] || 'Paused.'
  );
}

/** Small toast notification. */
export function toast(message, kind = 'info') {
  let host = document.querySelector('.toast-host');
  if (!host) {
    host = document.createElement('div');
    host.className = 'toast-host';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    document.body.append(host);
  }
  const t = document.createElement('div');
  t.className = `toast toast--${kind}`;
  t.textContent = message;
  host.append(t);
  setTimeout(() => t.classList.add('toast--out'), 2600);
  setTimeout(() => t.remove(), 3000);
}
