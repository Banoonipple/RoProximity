import { h, $, add, clear, icon, gearIcon, verifiedBadge } from '../utils/dom.js';
import { send, subscribe, loadSettings, applyAppearance, pausedReasonText } from '../utils/ui-client.js';
import { resultCard, statusPill, skeletonCards, emptyState, pathView } from '../utils/components.js';
import { MSG, SEARCH_MODES, LIMITS } from '../utils/constants.js';
import { parseUserInput } from '../utils/validation.js';
import { fmtNumber, fmtDuration, ordinalDepth } from '../utils/formatting.js';

const ui = {
  mode: 'standard',
  deepDepth: 4,
  deepConfirmed: false,
  settings: null,
  state: null,
  busy: false,
};

const MODES = ['quick', 'standard', 'deep'];

async function init() {
  ui.settings = await loadSettings();
  applyAppearance(ui.settings);
  ui.mode = ui.settings.defaultMode;
  ui.deepDepth = ui.settings.deepMaxDepth;

  $('#header-actions').append(
    h('button', { class: 'btn btn--ghost btn--icon', type: 'button', title: 'Open dashboard', 'aria-label': 'Open dashboard', onclick: () => openDashboard('#overview') }, icon('grid', 17)),
    h('button', { class: 'btn btn--ghost btn--icon', type: 'button', title: 'Settings', 'aria-label': 'Settings', onclick: () => openDashboard('#settings') }, gearIcon(18)),
  );
  $('#account-wrap').prepend(icon('user', 15));
  renderModes();
  renderDemoBanner();

  try {
    const { lastInput } = await chrome.storage.local.get('lastInput');
    if (typeof lastInput === 'string') $('#account').value = lastInput;
  } catch {
    /* optional */
  }

  $('#search-form').addEventListener('submit', onSubmit);
  $('#use-me').addEventListener('click', useSignedIn);
  $('#open-dashboard').addEventListener('click', () => openDashboard('#overview'));
  $('#account').addEventListener('input', () => setError(''));

  renderResults(null);
  subscribe((state) => {
    ui.state = state;
    render();
  });
}

function openDashboard(hash) {
  send(MSG.OPEN_DASHBOARD, { hash }).then(() => window.close()).catch(() => {});
}

function renderDemoBanner(searchDemo) {
  const host = clear($('#demo-banner'));
  if (ui.settings.demoMode || searchDemo) {
    host.append(h('div', { class: 'demo-banner' }, icon('flask', 15), 'Offline demo mode — synthetic accounts, not real Roblox data.'));
  }
}

function renderModes() {
  const host = clear($('#modes'));
  for (const m of MODES) {
    host.append(
      h('button', { type: 'button', 'aria-pressed': String(ui.mode === m), onclick: () => { ui.mode = m; renderModes(); } }, SEARCH_MODES[m].label),
    );
  }
  $('#mode-desc').textContent =
    ui.mode === 'deep'
      ? `Up to ${ui.deepDepth} degrees, budget ${fmtNumber(ui.settings.requestBudget)} requests.`
      : `${SEARCH_MODES[ui.mode].description}`;
  renderDeepOptions();
}

function renderDeepOptions() {
  const host = $('#deep-options');
  clear(host);
  host.hidden = ui.mode !== 'deep';
  if (ui.mode !== 'deep') return;
  const select = h('select', { class: 'select', 'aria-label': 'Maximum depth' });
  for (let d = 1; d <= LIMITS.maxDepthCap; d++) select.append(h('option', { value: d, selected: d === ui.deepDepth }, `${d} degree${d > 1 ? 's' : ''}`));
  select.addEventListener('change', () => {
    ui.deepDepth = Number(select.value);
    ui.deepConfirmed = false;
    renderModes();
  });
  const cb = h('input', { type: 'checkbox', checked: ui.deepConfirmed });
  cb.addEventListener('change', () => (ui.deepConfirmed = cb.checked));
  host.append(
    h('div', { class: 'deep-box' },
      h('div', { class: 'notice notice--warn' }, icon('alert', 15),
        h('span', null, 'Friend networks grow exponentially: 200 friends each means ~40,000 accounts at depth 2 and ~8 million at depth 3. Deep searches stop at your request budget and are usually partial.')),
      h('div', { class: 'deep-box__row' }, h('span', { class: 'label' }, 'Max depth'), select),
      h('label', { class: 'check' }, cb, h('span', null, 'I understand this search may take a long time and will respect Roblox rate limits.'))),
  );
}

function setError(msg) {
  $('#form-error').textContent = msg;
  $('#account').classList.toggle('input--error', !!msg);
}

async function useSignedIn() {
  setError('');
  if (ui.settings.demoMode) {
    $('#account').value = 'DemoPlayer';
    return;
  }
  try {
    const me = await send(MSG.WHOAMI);
    if (!me) return setError('You are not signed in to roblox.com in this browser.');
    $('#account').value = me.name;
  } catch (e) {
    setError(e.message);
  }
}

async function onSubmit(ev) {
  ev.preventDefault();
  if (ui.busy) return;
  setError('');
  const raw = $('#account').value.trim();
  if (raw && !ui.settings.demoMode) {
    const parsed = parseUserInput(raw);
    if (parsed.kind === 'invalid') return setError(parsed.reason);
  }
  if (ui.mode === 'deep' && !ui.deepConfirmed) return setError('Confirm the Deep Search warning to continue.');

  ui.busy = true;
  const btn = $('#find-btn');
  btn.disabled = true;
  btn.textContent = 'Starting…';
  try {
    await chrome.storage.local.set({ lastInput: raw });
    await send(MSG.START, { input: raw, mode: ui.mode, maxDepth: ui.mode === 'deep' ? ui.deepDepth : undefined });
  } catch (e) {
    setError(e.message);
  } finally {
    ui.busy = false;
    render();
  }
}

// ---------- rendering ----------

function render() {
  const search = ui.state?.search;
  renderDemoBanner(search?.demo);
  const active = search && ['running', 'paused'].includes(search.status);
  const btn = $('#find-btn');
  if (!ui.busy) {
    btn.disabled = !!active;
    btn.textContent = active ? 'Search in progress' : 'Find Verified Users';
  }
  renderLive(search);
  renderResults(search);
}

function stat(label, value, extra) {
  return h('div', { class: 'stat' }, h('div', { class: 'stat__label' }, label), h('div', { class: ['stat__value num', extra] }, value));
}

function renderLive(search) {
  const host = $('#live-section');
  if (!search) {
    host.hidden = true;
    return;
  }
  host.hidden = false;
  clear(host);
  const s = search.stats;
  const isTarget = search.kind === 'target';
  const budgetPct = Math.min(100, (s.requestsUsed / Math.max(1, s.requestBudget)) * 100);
  const last = ui.state.activity?.[ui.state.activity.length - 1];
  let message = last?.message || '';
  if (search.status === 'paused') message = pausedReasonText(search.stopReason);
  if (search.status === 'running' && !isTarget && !message) message = `Searching ${ordinalDepth(s.depth)}…`;

  const pauseBtn =
    search.status === 'paused'
      ? h('button', { class: 'btn', type: 'button', onclick: () => send(MSG.RESUME).catch(() => {}) }, icon('play', 14), 'Resume')
      : h('button', { class: 'btn', type: 'button', disabled: search.status !== 'running', onclick: () => send(MSG.PAUSE).catch(() => {}) }, icon('pause', 14), 'Pause');
  const stopBtn = h('button', { class: 'btn btn--danger', type: 'button', disabled: !['running', 'paused'].includes(search.status), onclick: () => send(MSG.CANCEL).catch(() => {}) }, icon('stop', 13), 'Stop');

  add(host,
    h('div', { class: 'pp-section__head' },
      h('h2', { class: 'section-title' }, isTarget ? 'Target search' : 'Live search'),
      h('div', { style: { display: 'flex', gap: '6px' } }, search.demo && h('span', { class: 'pill pill--demo' }, 'DEMO'), statusPill(search.status))),
    h('div', { class: 'live-grid' },
      stat('Checked', fmtNumber(s.processed)),
      stat(isTarget ? 'Radius' : 'Depth', `${s.depth}${isTarget ? '' : ` / ${search.config.maxDepth}`}`),
      isTarget ? stat('Discovered', fmtNumber(s.discovered)) : stat('Verified', fmtNumber(s.verifiedFound), 'stat__value--verify')),
    h('div', { class: 'live-budget' },
      h('div', { class: 'live-budget__row' },
        h('span', { class: 'num' }, `${fmtNumber(s.requestsUsed)} / ${fmtNumber(s.requestBudget)} requests`),
        h('span', { class: 'num' }, `${fmtNumber(s.discovered)} discovered · ${fmtDuration(s.elapsedMs)}`)),
      h('div', { class: 'meter', role: 'progressbar', 'aria-label': 'Request budget used', 'aria-valuenow': Math.round(budgetPct), 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: { width: `${budgetPct}%` } }))),
    message && h('div', { class: 'live-msg', role: 'status' }, icon(search.status === 'paused' ? 'alert' : 'activity', 14), h('span', { class: 'live-msg__text', title: message }, message)),
    ['running', 'paused'].includes(search.status) && h('div', { class: 'live-actions' }, pauseBtn, stopBtn),
  );
}

function renderResults(search) {
  const host = clear($('#results'));
  const note = clear($('#results-note'));
  const tag = clear($('#results-tag'));

  if (!search) {
    host.append(emptyState('No search yet', 'Enter your Roblox username and press Find Verified Users. Results appear here as soon as they are found.', 'users'));
    return;
  }

  if (search.kind === 'target') {
    $('#results-section .section-title').textContent = 'Connection path';
    const r = search.targetResult;
    if (r?.found) {
      host.append(h('div', { class: 'target-card fade-in' },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 650 } }, `${r.target.displayName}`, r.target.verified && verifiedBadge(14)),
        h('div', { class: 'muted' }, `${r.distance} connection${r.distance === 1 ? '' : 's'} away · ${r.confirmed ? 'shortest path' : 'shortest found so far'}`),
        pathView(r.path)));
    } else if (['running', 'paused'].includes(search.status)) {
      host.append(...skeletonCards(1));
    } else {
      host.append(emptyState('No path found', 'No accessible chain was found within the configured limits. This does not mean none exists.', 'route'));
    }
    return;
  }

  $('#results-section .section-title').textContent = 'Closest verified connections';
  const rows = search.results || [];
  const running = ['running', 'paused'].includes(search.status);
  if (rows.length) tag.append(h('span', { class: 'pill pill--verify num' }, `${rows.length} found`));

  if (running && rows.length) {
    note.append(h('div', { class: 'notice notice--info' }, icon('info', 14), h('span', null, 'Provisional — the ranking may change as deeper layers finish. Dashed cards are not yet confirmed shortest.')));
  } else if (search.status === 'partial') {
    note.append(h('div', { class: 'notice notice--warn' }, icon('alert', 14), h('span', null, 'Search incomplete. Results represent discovered connections only.')));
  } else if (search.status === 'error') {
    note.append(h('div', { class: 'notice notice--error' }, icon('alert', 14), h('span', null, search.stopReason || 'The search stopped.')));
  }

  if (!rows.length) {
    if (running) host.append(...skeletonCards(2));
    else host.append(emptyState('No verified accounts found', 'Nothing verified was found within the configured limits. Try Standard or Deep search.', 'search'));
    return;
  }
  rows.slice(0, 10).forEach((r, i) => host.append(resultCard(r, { rank: i + 1, compact: true, demo: search.demo, provisional: !r.confirmed || running })));
}

init().catch((e) => setError(e.message));
