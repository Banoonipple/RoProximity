import { h, $, clear, icon, verifiedBadge, avatar } from '../utils/dom.js';
import { send, subscribe, loadSettings, applyAppearance, exportResults, openProfile, toast, pausedReasonText, STATUS_TEXT } from '../utils/ui-client.js';
import { resultCard, statusPill, emptyState, pathView, skeletonCards } from '../utils/components.js';
import { mountSettings } from '../settings/settings.js';
import { ConnectionGraph } from './graph.js';
import { MSG, SEARCH_MODES, LIMITS } from '../utils/constants.js';
import { parseUserInput } from '../utils/validation.js';
import { fmtNumber, fmtDuration, fmtDateTime, fmtPercent, ordinalDepth, pluralConnections, COMPLETENESS_LABEL } from '../utils/formatting.js';

const SECTIONS = [
  { id: 'overview', label: 'Overview', icon: 'grid', sub: 'Live statistics for the current search.' },
  { id: 'verified', label: 'Verified Accounts', icon: 'users', sub: 'Every verified account discovered, closest first.' },
  { id: 'map', label: 'Connection Map', icon: 'graph', sub: 'How your account reaches the closest verified accounts.' },
  { id: 'target', label: 'Target Search', icon: 'target', sub: 'Shortest accessible chain to one specific account.' },
  { id: 'history', label: 'Search History', icon: 'history', sub: 'Saved searches are stored only in this browser.' },
  { id: 'settings', label: 'Settings', icon: 'sliders', sub: 'Search limits, appearance and local data.' },
  { id: 'diagnostics', label: 'Diagnostics', icon: 'activity', sub: 'Request, cache and API adapter health. No credentials are ever shown.' },
];

const app = {
  route: 'overview',
  params: {},
  state: null,
  settings: null,
  graph: null,
  lastResultsKey: '',
  lastGraphKey: '',
  verifiedFilter: { distance: 'all', text: '' },
};

const isActive = (s) => s && ['running', 'paused'].includes(s.status);

// ---------- routing ----------

function parseHash() {
  const raw = location.hash.replace(/^#/, '');
  const [route, ...rest] = raw.split('&');
  const params = {};
  for (const kv of rest) {
    const [k, v] = kv.split('=');
    if (k) params[k] = decodeURIComponent(v || '');
  }
  return { route: SECTIONS.some((s) => s.id === route) ? route : 'overview', params };
}

function navigate() {
  const { route, params } = parseHash();
  app.route = route;
  app.params = params;
  app.lastResultsKey = '';
  app.lastGraphKey = '';
  renderNav();
  const sec = SECTIONS.find((s) => s.id === route);
  $('#page-title').textContent = sec.label;
  $('#page-sub').textContent = sec.sub;
  const content = clear($('#content'));
  app.graph = null;
  ({ overview: mountOverview, verified: mountVerified, map: mountMap, target: mountTarget, history: mountHistory, settings: mountSettingsPage, diagnostics: mountDiagnostics })[route](content);
  onState(app.state);
}

function renderNav() {
  const nav = clear($('#nav'));
  const count = app.state?.search?.stats?.verifiedFound;
  for (const s of SECTIONS) {
    nav.append(
      h('a', { href: `#${s.id}`, 'aria-current': app.route === s.id ? 'page' : null },
        icon(s.icon, 16), s.label,
        s.id === 'verified' && count ? h('span', { class: 'nav__count num' }, fmtNumber(count)) : null),
    );
  }
}

// ---------- live state ----------

function onState(state) {
  app.state = state || { search: null, activity: [] };
  state = app.state;
  const search = state.search;
  renderNav();
  renderSidebarStatus(search);
  renderTopbar(search);
  renderDemoBanner(search);
  const live = $('#live');
  if (!live) return;
  if (app.route === 'overview') renderOverviewLive(live, search, state.activity);
  else if (app.route === 'verified') refreshVerified(live, search);
  else if (app.route === 'map') refreshMap(search);
  else if (app.route === 'target') renderTargetLive(live, search);
}

function renderDemoBanner(search) {
  const host = clear($('#demo-banner'));
  if (app.settings?.demoMode || search?.demo) {
    host.append(h('div', { class: 'demo-banner' }, icon('flask', 15), search?.demo
      ? 'This search uses SYNTHETIC demo data. None of these accounts are real Roblox users.'
      : 'Offline demo mode is on — new searches use synthetic data, not Roblox.'));
  }
}

function renderSidebarStatus(search) {
  const host = clear($('#sidebar-status'));
  if (!search) return;
  const s = search.stats;
  host.append(
    h('div', { class: 'mini-status' },
      h('div', { class: 'mini-status__row' }, h('span', null, search.kind === 'target' ? 'Target search' : `${SEARCH_MODES[search.mode]?.label} search`), statusPill(search.status)),
      h('div', { class: 'mini-status__row' }, h('span', null, 'Requests'), h('span', { class: 'num' }, `${fmtNumber(s.requestsUsed)} / ${fmtNumber(s.requestBudget)}`)),
      h('div', { class: 'meter' }, h('i', { style: { width: `${Math.min(100, (s.requestsUsed / Math.max(1, s.requestBudget)) * 100)}%` } }))),
  );
}

function controlButtons(search) {
  if (!isActive(search)) return [];
  return [
    search.status === 'paused'
      ? h('button', { class: 'btn', type: 'button', onclick: () => send(MSG.RESUME).catch((e) => toast(e.message, 'error')) }, icon('play', 14), 'Resume')
      : h('button', { class: 'btn', type: 'button', onclick: () => send(MSG.PAUSE).catch((e) => toast(e.message, 'error')) }, icon('pause', 14), 'Pause'),
    h('button', { class: 'btn btn--danger', type: 'button', onclick: () => send(MSG.CANCEL).catch((e) => toast(e.message, 'error')) }, icon('stop', 13), 'Stop'),
  ];
}

function renderTopbar(search) {
  const host = clear($('#topbar-actions'));
  host.append(...controlButtons(search));
  if (search && !isActive(search) && ['overview', 'verified', 'map'].includes(app.route)) {
    for (const f of ['json', 'csv', 'text']) {
      host.append(h('button', { class: 'btn btn--sm', type: 'button', onclick: () => exportResults({ format: f }).catch((e) => toast(e.message, 'error')) }, icon('download', 13), f.toUpperCase()));
    }
  }
}

// ---------- Overview ----------

function newSearchForm() {
  let mode = app.settings.defaultMode;
  let confirmed = false;
  const input = h('input', { class: 'input', id: 'ns-account', placeholder: 'Username or user ID (empty = signed-in account)', autocomplete: 'off', spellcheck: 'false', maxlength: 120 });
  if (app.params.start) input.value = app.params.start;
  const err = h('div', { class: 'error-text', role: 'alert' });
  const seg = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Search mode' });
  const depthSel = h('select', { class: 'select', 'aria-label': 'Deep search depth' });
  for (let d = 1; d <= LIMITS.maxDepthCap; d++) depthSel.append(h('option', { value: d, selected: d === app.settings.deepMaxDepth }, `${d} degrees`));
  const extra = h('div', { class: 'new-search__extra' });

  const renderSeg = () => {
    clear(seg);
    for (const m of ['quick', 'standard', 'deep']) {
      seg.append(h('button', { type: 'button', 'aria-pressed': String(mode === m), onclick: () => { mode = m; confirmed = false; renderSeg(); } }, SEARCH_MODES[m].label));
    }
    clear(extra);
    if (mode === 'deep') {
      const cb = h('input', { type: 'checkbox' });
      cb.addEventListener('change', () => (confirmed = cb.checked));
      extra.append(h('div', { class: 'notice notice--warn' }, icon('alert', 15),
        h('div', null,
          h('div', null, 'Deep Search explores exponentially more accounts per degree and is limited by your request budget (', fmtNumber(app.settings.requestBudget), ' requests). Results will usually be partial.'),
          h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', marginTop: '8px' } },
            h('span', null, 'Max depth'), depthSel,
            h('label', { style: { display: 'flex', gap: '6px', alignItems: 'center', cursor: 'pointer' } }, cb, 'I understand — start a Deep Search')))));
    }
  };
  renderSeg();

  const btn = h('button', { class: 'btn btn--primary', type: 'submit' }, icon('search', 15), 'Find Verified Users');
  const form = h('form', { class: 'card new-search', novalidate: true },
    h('div', { class: 'field' }, h('label', { class: 'label', for: 'ns-account' }, 'Your Roblox account'), input),
    h('div', { class: 'field' }, h('span', { class: 'label' }, 'Search mode'), seg),
    btn,
    extra,
    h('div', { class: 'new-search__extra' }, err));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    const raw = input.value.trim();
    if (raw && !app.settings.demoMode && parseUserInput(raw).kind === 'invalid') return (err.textContent = parseUserInput(raw).reason);
    if (mode === 'deep' && !confirmed) return (err.textContent = 'Confirm the Deep Search warning to continue.');
    btn.disabled = true;
    try {
      await chrome.storage.local.set({ lastInput: raw });
      await send(MSG.START, { input: raw, mode, maxDepth: mode === 'deep' ? Number(depthSel.value) : undefined });
    } catch (e) {
      err.textContent = e.message;
    } finally {
      btn.disabled = false;
    }
  });
  chrome.storage.local.get('lastInput').then(({ lastInput }) => {
    if (!input.value && typeof lastInput === 'string') input.value = lastInput;
  });
  return form;
}

function mountOverview(content) {
  content.append(h('div', { id: 'new-search-slot' }), h('div', { id: 'live', class: 'content' }));
}

function tile(label, value, { foot, cls, title } = {}) {
  return h('div', { class: 'tile', title }, h('div', { class: 'tile__label' }, label), h('div', { class: ['tile__value num', cls] }, value), foot && h('div', { class: 'tile__foot' }, foot));
}

function completenessText(search) {
  if (search.status === 'running') return 'In progress';
  if (search.status === 'paused') return 'Paused';
  if (search.status === 'complete') return 'Complete';
  if (search.status === 'cancelled') return 'Cancelled';
  return 'Partial';
}

function renderOverviewLive(live, search, activity) {
  const slot = $('#new-search-slot');
  if (slot) {
    const wantForm = !isActive(search);
    if (wantForm && !slot.firstChild) slot.append(newSearchForm());
    if (!wantForm) clear(slot);
  }
  clear(live);
  if (!search) {
    live.append(h('div', { class: 'card panel' }, emptyState('No searches yet', 'Start a search above. RoProximity explores your connections layer by layer and shows verified accounts as soon as they are found.', 'users')));
    return;
  }
  const s = search.stats;
  const isTarget = search.kind === 'target';

  live.append(
    h('div', { class: 'card search-head' },
      avatar(search.root.displayName, search.rootAvatar, 46),
      h('div', { class: 'search-head__info' },
        h('div', { class: 'search-head__title' }, search.root.displayName, search.demo && h('span', { class: 'pill pill--demo' }, 'DEMO'), statusPill(search.status)),
        h('div', { class: 'search-head__meta' },
          `@${search.root.name} · ${isTarget ? `Target: ${search.target?.name}` : `${SEARCH_MODES[search.mode]?.label} search`} · depth ≤ ${search.config.maxDepth} · started ${fmtDateTime(search.startedAt)}`)),
      h('div', { class: 'search-head__actions' }, ...controlButtons(search))),
  );

  if (search.status === 'paused') {
    live.append(h('div', { class: `notice ${search.stopReason === 'user' ? 'notice--info' : 'notice--warn'}` }, icon('alert', 15), h('span', null, pausedReasonText(search.stopReason))));
  } else if (search.status === 'partial') {
    live.append(h('div', { class: 'notice notice--warn' }, icon('alert', 15), h('span', null, `${COMPLETENESS_LABEL.partial}.${search.stopReason === 'budget' ? ' The request budget was reached.' : ''}${s.inaccessible ? ` ${fmtNumber(s.inaccessible)} friend lists were inaccessible.` : ''}`)));
  } else if (search.status === 'complete') {
    live.append(h('div', { class: 'notice notice--info' }, icon('check', 15), h('span', null, `${COMPLETENESS_LABEL.complete}. This covers only the accessible network within depth ${search.config.maxDepth} — not all of Roblox.`)));
  } else if (search.status === 'error') {
    live.append(h('div', { class: 'notice notice--error' }, icon('alert', 15), h('span', null, search.stopReason)));
  }

  const closest = search.closest;
  live.append(
    h('div', { class: 'tiles' },
      tile('Accounts checked', fmtNumber(s.processed), { foot: 'friend lists read' }),
      tile('Unique discovered', fmtNumber(s.discovered)),
      isTarget ? tile('Path length', search.targetResult?.found ? pluralConnections(search.targetResult.distance) : '—', { cls: 'tile__value--sm' }) : tile('Verified found', fmtNumber(s.verifiedFound), { cls: 'tile__value--verify' }),
      isTarget ? tile('Target', search.target?.name || '—', { cls: 'tile__value--sm' }) : tile('Closest verified', closest ? closest.name : '—', { cls: 'tile__value--sm', foot: closest ? pluralConnections(closest.distance) : null, title: closest?.name }),
      tile(isTarget ? 'Combined radius' : 'Current depth', `${s.depth}`, { foot: isTarget ? null : ordinalDepth(s.depth) }),
      tile('Search duration', fmtDuration(s.elapsedMs)),
      tile('API requests', fmtNumber(s.ok), { foot: s.failed ? `${fmtNumber(s.failed)} failed` : 'no failures' }),
      tile('Cache hit rate', s.cacheHitRate == null ? '—' : `${Math.round(s.cacheHitRate * 100)}%`),
      tile('Inaccessible', fmtNumber(s.inaccessible), { foot: 'private or restricted lists' }),
      tile('Completeness', completenessText(search), { cls: 'tile__value--sm' })),
  );

  const budgetPct = Math.min(100, (s.requestsUsed / Math.max(1, s.requestBudget)) * 100);
  const layerChips = h('div', { class: 'layers' });
  for (let d = 0; d <= (isTarget ? s.depth : search.config.maxDepth); d++) {
    const layer = (s.layers || []).find((l) => l.depth === d);
    let cls = '';
    let label = `Layer ${d}`;
    if (!isTarget) {
      if (d < s.depth) {
        cls = layer?.complete ? 'layer-chip--done' : 'layer-chip--partial';
        label += layer?.complete ? ' ✓' : ' partial';
      } else if (d === s.depth && isActive(search)) {
        cls = 'layer-chip--active';
        label += s.phase === 'verify' ? ' verifying' : ' expanding';
      } else if (d === s.depth && search.stopReason !== 'exhausted') {
        cls = search.status === 'complete' ? 'layer-chip--done' : 'layer-chip--partial';
        label += ' verified';
      }
    }
    layerChips.append(h('span', { class: ['layer-chip', cls] }, label));
  }

  const monitor = h('div', { class: 'card panel' },
    h('div', { class: 'panel__head' }, h('h2', null, 'Live search monitor'), statusPill(search.status)),
    h('div', { class: 'monitor' },
      kv('Accounts discovered', fmtNumber(s.discovered)),
      kv('Accounts fully processed', fmtNumber(s.processed)),
      kv('Remaining in current layer', fmtNumber(Math.max(0, s.queueRemaining))),
      kv('Current depth', String(s.depth)),
      kv('Verified discovered', fmtNumber(s.verifiedFound)),
      kv('Successful API requests', fmtNumber(s.ok)),
      kv('Failed API requests', fmtNumber(s.failed)),
      kv('Cache hit percentage', s.cacheHitRate == null ? '—' : fmtPercent(s.cacheHitRate, 1)),
      kv('Elapsed search time', fmtDuration(s.elapsedMs)),
      kv('Search status', STATUS_TEXT[search.status])),
    h('div', { style: { marginTop: '14px' } },
      h('div', { class: 'kv', style: { borderBottom: 0, paddingBottom: '4px' } }, h('span', null, 'Request budget'), h('span', { class: 'num' }, `${fmtNumber(s.requestsUsed)} of ${fmtNumber(s.requestBudget)} (${Math.round(budgetPct)}%)`)),
      h('div', { class: 'meter' }, h('i', { style: { width: `${budgetPct}%` } })),
      h('div', { class: 'hint', style: { marginTop: '6px' } }, 'The total size of a friend network is unknown in advance, so progress is shown against the request budget and completed layers rather than as an overall percentage.')),
    layerChips);

  const distPanel = h('div', { class: 'card panel' },
    h('div', { class: 'panel__head' }, h('h2', null, isTarget ? 'Connection path' : 'Verified accounts by connection depth')),
    isTarget ? targetChain(search) : distributionChart(search));

  live.append(h('div', { class: 'grid-2' }, distPanel, monitor));

  const activityPanel = h('div', { class: 'card panel' },
    h('div', { class: 'panel__head' }, h('h2', null, 'Activity'), h('span', { class: 'faint' }, 'Newest first')),
    activityLog(activity));
  if (!isTarget) {
    const top = h('div', { class: 'card panel' },
      h('div', { class: 'panel__head' }, h('h2', null, 'Closest verified connections'), h('a', { href: '#verified', class: 'btn btn--sm' }, 'View all')),
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
        (search.results || []).length
          ? search.results.slice(0, 4).map((r, i) => resultCard(r, { rank: i + 1, compact: true, demo: search.demo, provisional: !r.confirmed || isActive(search) }))
          : isActive(search) ? skeletonCards(2) : emptyState('No verified accounts found', 'Nothing verified within the configured limits.', 'search')));
    live.append(h('div', { class: 'grid-2' }, top, activityPanel));
  } else {
    live.append(activityPanel);
  }
}

function kv(k, v) {
  return h('div', { class: 'kv' }, h('span', null, k), h('span', { class: 'num' }, v));
}

function activityLog(activity = []) {
  const rows = [...activity].reverse().slice(0, 80);
  if (!rows.length) return h('div', { class: 'faint' }, 'No activity yet.');
  return h('div', { class: 'log scroll activity' },
    rows.map((a) => h('div', { class: ['log__row', `log__row--${a.level}`] },
      h('span', { class: 'log__time num' }, new Date(a.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })),
      h('span', { class: 'log__dot' }),
      h('span', null, a.message))));
}

function distributionChart(search) {
  const dist = search.distribution || {};
  const max = Math.max(1, ...Object.values(dist));
  const out = h('div', { class: 'dist', role: 'list', 'aria-label': 'Verified accounts per connection depth' });
  for (let d = 1; d <= search.config.maxDepth; d++) {
    const n = dist[d] || 0;
    out.append(h('div', { class: 'dist__row', role: 'listitem' },
      h('span', { class: 'dist__label' }, pluralConnections(d)),
      h('div', { class: 'dist__track' }, h('div', { class: ['dist__bar', !n && 'dist__bar--zero'], style: { width: `${(n / max) * 100}%` } })),
      h('span', { class: 'dist__n num' }, fmtNumber(n))));
  }
  if (!Object.keys(dist).length) out.append(h('div', { class: 'hint' }, isActive(search) ? 'Bars fill in as verified accounts are found.' : 'No verified accounts found within the configured limits.'));
  return out;
}

// ---------- Verified accounts ----------

function mountVerified(content) {
  const text = h('input', { class: 'input', placeholder: 'Search by username or display name', value: app.verifiedFilter.text, 'aria-label': 'Filter by name' });
  const dist = h('select', { class: 'select', 'aria-label': 'Filter by distance' },
    h('option', { value: 'all' }, 'All distances'),
    ...Array.from({ length: LIMITS.maxDepthCap }, (_, i) => h('option', { value: String(i + 1), selected: app.verifiedFilter.distance === String(i + 1) }, pluralConnections(i + 1))));
  const update = () => {
    app.verifiedFilter = { text: text.value.trim().toLowerCase(), distance: dist.value };
    app.lastResultsKey = '';
    refreshVerified($('#live'), app.state?.search);
  };
  text.addEventListener('input', update);
  dist.addEventListener('change', update);
  content.append(
    h('div', { class: 'filters' }, h('div', { class: 'input-wrap' }, icon('search', 15), text), dist),
    h('div', { id: 'live' }),
  );
}

async function refreshVerified(live, search) {
  if (!live) return;
  if (!search || search.kind !== 'bfs') {
    clear(live).append(h('div', { class: 'card panel' }, emptyState('No verified-account search', 'Run a Quick, Standard or Deep search to see verified accounts here.', 'users')));
    return;
  }
  const key = `${search.id}:${search.stats.verifiedFound}:${search.status}:${Object.keys(search.distribution || {}).join()}`;
  if (key === app.lastResultsKey) return;
  app.lastResultsKey = key;
  let rows;
  try {
    ({ results: rows } = await send(MSG.GET_RESULTS));
  } catch (e) {
    clear(live).append(h('div', { class: 'notice notice--error' }, icon('alert', 15), e.message));
    return;
  }
  const f = app.verifiedFilter;
  const filtered = rows.filter((r) => (f.distance === 'all' || r.distance === Number(f.distance)) && (!f.text || r.name.toLowerCase().includes(f.text) || r.displayName.toLowerCase().includes(f.text)));
  clear(live);
  if (isActive(search)) live.append(h('div', { class: 'notice notice--info', style: { marginBottom: '12px' } }, icon('info', 15), 'Search in progress — ranking is provisional until each layer finishes.'));
  if (!filtered.length) {
    live.append(h('div', { class: 'card panel' }, rows.length ? emptyState('No matches', 'No verified accounts match these filters.') : isActive(search) ? h('div', { class: 'results-grid' }, skeletonCards(3, false)) : emptyState('No verified accounts found', 'Nothing verified within the configured limits.')));
    return;
  }
  live.append(h('div', { class: 'faint', style: { marginBottom: '10px' } }, `${fmtNumber(filtered.length)} of ${fmtNumber(rows.length)} verified accounts`));
  live.append(h('div', { class: 'results-grid' },
    filtered.map((r) => resultCard(r, { rank: rows.indexOf(r) + 1, demo: search.demo, provisional: !r.confirmed || isActive(search), onAlternatives: showAlternatives }))));
}

async function showAlternatives(row, pathBox) {
  pathBox.hidden = false;
  pathBox.querySelector('.alt-paths')?.remove();
  try {
    const { alternatives } = await send(MSG.GET_RESULTS, { altFor: row.id });
    pathBox.append(h('div', { class: 'alt-paths' },
      h('div', { class: 'faint' }, `Equally short paths (showing ${alternatives.length}${row.pathCountExact ? ` of ${row.pathCount}` : ''})`),
      alternatives.map((p) => pathView(p))));
  } catch (e) {
    toast(e.message, 'error');
  }
}

// ---------- Connection map ----------

function mountMap(content) {
  const wrap = h('div', { class: 'card graph-wrap' });
  const info = h('div', { class: 'card graph-info', hidden: true });
  let showAlt = app.settings.graphShowAltEdges;
  const altBtn = h('button', { class: 'btn btn--sm', type: 'button', 'aria-pressed': String(showAlt) }, showAlt ? 'Hide alternative paths' : 'Show alternative paths');
  altBtn.addEventListener('click', () => {
    showAlt = !showAlt;
    app.settings.graphShowAltEdges = showAlt;
    altBtn.textContent = showAlt ? 'Hide alternative paths' : 'Show alternative paths';
    app.lastGraphKey = '';
    refreshMap(app.state?.search);
  });
  const tool = (iconName, label, fn) => h('button', { class: 'btn btn--sm btn--icon', type: 'button', title: label, 'aria-label': label, onclick: fn }, icon(iconName, 14));
  wrap.append(
    h('div', { id: 'live', hidden: true }),
    info,
    h('div', { class: 'graph-tools' },
      tool('zoomIn', 'Zoom in', () => app.graph?.zoomBy(1.25)),
      tool('zoomOut', 'Zoom out', () => app.graph?.zoomBy(0.8)),
      tool('fit', 'Fit to screen', () => app.graph?.fit()),
      tool('reset', 'Reset camera', () => app.graph?.reset()),
      h('button', { class: 'btn btn--sm', type: 'button', onclick: () => app.graph?.expandAll() }, 'Expand all'),
      h('button', { class: 'btn btn--sm', type: 'button', onclick: () => app.graph?.collapseAll() }, 'Collapse all'),
      altBtn),
    h('div', { class: 'graph-legend' },
      h('span', null, h('span', { class: 'legend-dot', style: { background: '#805cff' } }), 'Your account'),
      h('span', null, h('span', { class: 'legend-dot', style: { background: '#5a6375' } }), 'Connection'),
      h('span', null, h('span', { class: 'legend-dot', style: { background: 'var(--verify)' } }), 'Verified'),
      h('span', null, h('span', { class: 'legend-dot', style: { background: 'var(--accent)', borderRadius: '2px', height: '3px', width: '14px' } }), 'Selected path')),
  );
  content.append(wrap);
  app.graph = new ConnectionGraph(wrap, {
    onSelect: (node, path) => {
      clear(info);
      info.hidden = !node;
      if (!node) return;
      const demo = app.state?.search?.demo;
      info.append(
        h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center' } },
          avatar(node.displayName, node.avatar, 42, node.verified && !node.isRoot),
          h('div', { style: { minWidth: 0 } },
            h('div', { style: { fontWeight: 650, display: 'flex', gap: '6px', alignItems: 'center' } }, node.displayName, node.verified && !node.isRoot && verifiedBadge(14)),
            h('div', { class: 'faint' }, `@${node.name}`))),
        h('div', { class: 'muted' }, node.isRoot ? 'Starting account' : `${pluralConnections(path.length - 1)} from you`),
        path && pathView(path),
        h('div', { style: { display: 'flex', gap: '6px' } },
          h('button', { class: 'btn btn--sm', type: 'button', disabled: demo, onclick: () => openProfile(node.id) }, icon('external', 13), 'View profile'),
          !node.isRoot && h('button', { class: 'btn btn--sm', type: 'button', onclick: () => { location.hash = `#target&id=${node.id}`; } }, icon('target', 13), 'Target search')),
      );
    },
  });
}

async function refreshMap(search) {
  if (!app.graph) return;
  const key = search ? `${search.id}:${search.stats.verifiedFound}:${search.status}:${app.settings.graphShowAltEdges}:${search.targetResult?.found}` : 'none';
  if (key === app.lastGraphKey) return;
  app.lastGraphKey = key;
  if (!search) {
    app.graph.setData({ root: null, nodes: [], edges: [] });
    return;
  }
  try {
    const g = await send(MSG.GET_GRAPH, { maxVerified: app.settings.graphMaxVerified, includeAlt: app.settings.graphShowAltEdges });
    if (g) app.graph.setData(g, { showLabels: app.settings.graphShowLabels, showAltEdges: app.settings.graphShowAltEdges });
  } catch (e) {
    toast(e.message, 'error');
  }
}

// ---------- Target search ----------

function mountTarget(content) {
  const me = h('input', { class: 'input', id: 'tg-me', placeholder: 'Empty = signed-in account', autocomplete: 'off', spellcheck: 'false', maxlength: 120 });
  const target = h('input', { class: 'input', id: 'tg-target', placeholder: app.settings.demoMode ? 'Empty = random demo creator' : 'Target username or ID', autocomplete: 'off', spellcheck: 'false', maxlength: 120 });
  if (app.params.id) target.value = app.params.id;
  const depth = h('select', { class: 'select', id: 'tg-depth' });
  for (let d = 2; d <= LIMITS.maxDepthCap; d++) depth.append(h('option', { value: d, selected: d === 6 }, `${d} connections`));
  const err = h('div', { class: 'error-text', role: 'alert', style: { gridColumn: '1 / -1' } });
  const btn = h('button', { class: 'btn btn--primary', type: 'submit' }, icon('route', 15), 'Find path');
  const form = h('form', { class: 'card target-form', novalidate: true },
    h('div', { class: 'field' }, h('label', { class: 'label', for: 'tg-me' }, 'Your account'), me),
    h('div', { class: 'field' }, h('label', { class: 'label', for: 'tg-target' }, 'Target account'), target),
    h('div', { class: 'field' }, h('label', { class: 'label', for: 'tg-depth' }, 'Max chain length'), depth),
    btn, err);
  chrome.storage.local.get('lastInput').then(({ lastInput }) => {
    if (typeof lastInput === 'string') me.value = lastInput;
  });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    if (!app.settings.demoMode) {
      if (!target.value.trim()) return (err.textContent = 'Enter the account you want to reach.');
      for (const v of [me.value.trim(), target.value.trim()].filter(Boolean)) {
        const p = parseUserInput(v);
        if (p.kind === 'invalid') return (err.textContent = p.reason);
      }
    }
    btn.disabled = true;
    try {
      await send(MSG.START_TARGET, { input: me.value.trim(), target: target.value.trim(), maxDepth: Number(depth.value) });
    } catch (e) {
      err.textContent = e.message;
    } finally {
      btn.disabled = false;
    }
  });
  content.append(
    form,
    h('div', { class: 'notice notice--info' }, icon('info', 15), h('span', null, 'Target Search runs a bidirectional breadth-first search from both accounts at once. It only reads friend lists Roblox makes available to your signed-in session — hidden or restricted lists are never bypassed.')),
    h('div', { id: 'live', class: 'content' }),
  );
}

function targetChain(search) {
  const r = search.targetResult;
  if (!r) return h('div');
  if (!r.found) {
    if (isActive(search)) return h('div', { class: 'chain' }, skeletonCards(1));
    return emptyState('No path found', `No accessible chain of ${search.config.maxDepth} or fewer connections was found. ${search.status === 'complete' ? 'Every reachable friend list within that range was read.' : 'Some lists were inaccessible or limits were reached, so a path may still exist.'}`, 'route');
  }
  const chain = h('div', { class: 'chain' });
  r.path.forEach((n, i) => {
    if (i) chain.append(h('span', { class: 'chain__link', 'aria-hidden': 'true' }));
    chain.append(h('div', { class: 'chain__node' },
      avatar(n.displayName, n.avatar, 52, n.verified && i > 0),
      h('div', { class: 'chain__name', title: n.displayName }, n.displayName, n.verified && i > 0 && verifiedBadge(13)),
      h('div', { class: 'chain__user' }, i === 0 ? 'You' : `@${n.name}`)));
  });
  return h('div', null,
    h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '10px' } },
      h('span', { class: 'pill pill--verify' }, pluralConnections(r.distance)),
      h('span', { class: r.confirmed ? 'pill pill--success' : 'pill' }, r.confirmed ? 'Shortest path' : 'Shortest found so far')),
    chain);
}

function renderTargetLive(live, search) {
  clear(live);
  if (!search || search.kind !== 'target') {
    if (search && isActive(search)) live.append(h('div', { class: 'notice notice--warn' }, icon('alert', 15), 'Another search is running. Stop it before starting a Target Search.'));
    return;
  }
  const s = search.stats;
  live.append(
    h('div', { class: 'card panel' },
      h('div', { class: 'panel__head' },
        h('h2', null, `${search.root.name} → ${search.target.name}`),
        h('div', { style: { display: 'flex', gap: '6px' } }, search.demo && h('span', { class: 'pill pill--demo' }, 'DEMO'), statusPill(search.status), ...controlButtons(search))),
      targetChain(search),
      h('div', { class: 'monitor', style: { marginTop: '12px' } },
        kv('Accounts discovered', fmtNumber(s.discovered)),
        kv('Friend lists read', fmtNumber(s.processed)),
        kv('Combined radius', String(s.depth)),
        kv('Requests', `${fmtNumber(s.requestsUsed)} / ${fmtNumber(s.requestBudget)}`),
        kv('Inaccessible lists', fmtNumber(s.inaccessible)),
        kv('Elapsed', fmtDuration(s.elapsedMs)))),
  );
  if (search.status === 'paused') live.append(h('div', { class: 'notice notice--warn' }, icon('alert', 15), pausedReasonText(search.stopReason)));
}

// ---------- History ----------

async function mountHistory(content) {
  const list = h('div', { class: 'history-list' }, skeletonCards(3, false));
  const head = h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
    h('button', { class: 'btn btn--danger btn--sm', type: 'button', onclick: async () => {
      if (!confirm('Delete all saved searches? This cannot be undone.')) return;
      await send(MSG.CLEAR_HISTORY);
      toast('History cleared', 'success');
      mountHistory(clear(content));
    } }, icon('trash', 13), 'Clear history'));
  content.append(head, list);
  let rows;
  try {
    rows = await send(MSG.GET_HISTORY);
  } catch (e) {
    clear(list).append(h('div', { class: 'notice notice--error' }, e.message));
    return;
  }
  clear(list);
  if (!rows.length) {
    list.append(h('div', { class: 'card panel' }, emptyState('No saved searches', 'Finished searches are saved here automatically (configurable in Settings).', 'history')));
    return;
  }
  for (const r of rows) {
    const results = h('div', { class: 'hrow__results', hidden: true });
    const viewBtn = h('button', { class: 'btn btn--sm', type: 'button' }, icon('chevronDown', 13), 'View results');
    viewBtn.addEventListener('click', () => {
      results.hidden = !results.hidden;
      if (!results.hidden && !results.firstChild) {
        if (r.kind === 'target') {
          results.append(r.targetResult?.found ? pathView(r.targetResult.path) : h('div', { class: 'faint' }, 'No path found within limits.'));
        } else if (!r.results.length) {
          results.append(h('div', { class: 'faint' }, 'No verified accounts found within limits.'));
        } else {
          r.results.forEach((row, i) => results.append(resultCard({ ...row, avatar: null }, { rank: i + 1, compact: true, demo: r.demo })));
        }
      }
    });
    const count = r.kind === 'target' ? (r.targetResult?.found ? pluralConnections(r.targetResult.distance) : 'no path') : `${fmtNumber(r.results.length)} verified`;
    list.append(h('article', { class: 'card hrow' },
      h('div', { class: 'hrow__top' },
        h('div', { class: 'hrow__title' }, r.kind === 'target' ? `${r.root.name} → ${r.target?.name}` : r.root.name, r.demo && h('span', { class: 'pill pill--demo' }, 'DEMO'), statusPill(r.status)),
        h('div', { class: 'hrow__meta num' }, `${r.kind === 'target' ? 'Target' : SEARCH_MODES[r.mode]?.label} · depth ≤ ${r.config.maxDepth} · ${count} · ${fmtDateTime(r.startedAt)}`)),
      h('div', { class: 'hrow__actions' },
        viewBtn,
        ...['json', 'csv', 'text'].map((f) => h('button', { class: 'btn btn--sm', type: 'button', onclick: () => exportResults({ historyId: r.id, format: f }).catch((e) => toast(e.message, 'error')) }, icon('download', 13), f.toUpperCase())),
        h('button', { class: 'btn btn--sm btn--ghost btn--danger', type: 'button', onclick: async () => {
          await send(MSG.DELETE_HISTORY, { id: r.id });
          toast('Deleted', 'success');
          mountHistory(clear(content));
        } }, icon('trash', 13), 'Delete')),
      results));
  }
}

// ---------- Settings / Diagnostics ----------

function mountSettingsPage(content) {
  const root = h('div');
  content.append(root);
  mountSettings(root, { onDiagnostics: () => (location.hash = '#diagnostics') });
}

async function mountDiagnostics(content) {
  const body = h('div', { class: 'diag-grid' }, skeletonCards(2, false));
  content.append(h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
    h('button', { class: 'btn btn--sm', type: 'button', onclick: () => mountDiagnostics(clear(content)) }, icon('refresh', 13), 'Refresh')), body);
  let d;
  try {
    d = await send(MSG.DIAGNOSTICS);
  } catch (e) {
    clear(body).append(h('div', { class: 'notice notice--error' }, e.message));
    return;
  }
  clear(body);
  const panel = (title, ...children) => h('div', { class: 'card panel' }, h('div', { class: 'panel__head' }, h('h2', null, title)), ...children);
  body.append(
    panel('Session',
      kv('Extension version', d.version),
      kv('roblox.com session', d.auth?.signedIn ? `Signed in as ${d.auth.name}` : d.auth?.signedIn === false ? 'Not signed in' : d.auth?.error || 'Unknown'),
      kv('Credentials handling', 'Browser-managed cookie; never read or stored'),
      kv('Active checkpoint', d.checkpoint ? `${STATUS_TEXT[d.checkpoint.status] || d.checkpoint.status} · saved ${fmtDateTime(d.checkpoint.savedAt)} · ${fmtNumber(Math.round(d.checkpoint.approxBytes / 1024))} KB` : 'None')),
    panel('Request scheduler',
      kv('Completed', fmtNumber(d.scheduler.completed)),
      kv('Failed', fmtNumber(d.scheduler.failed)),
      kv('Retried', fmtNumber(d.scheduler.retried)),
      kv('Rate-limited responses', fmtNumber(d.scheduler.rateLimited)),
      kv('Deduplicated', fmtNumber(d.scheduler.deduped)),
      kv('Concurrency', `${d.scheduler.active} active / ${d.scheduler.concurrency} max · ${d.scheduler.queued} queued`)),
    panel('Local cache',
      kv('Hit rate (this session)', d.cache.hits + d.cache.misses ? fmtPercent(d.cache.hits, d.cache.hits + d.cache.misses) : '—'),
      kv('Expired entries evicted', fmtNumber(d.cache.expired)),
      ...Object.entries(d.cache.counts).map(([k, v]) => kv(`Stored ${k}`, v == null ? '—' : fmtNumber(v)))),
    panel('Roblox API adapter',
      h('table', { class: 'table' },
        h('thead', null, h('tr', null, h('th', null, 'Operation'), h('th', null, 'Method'), h('th', null, 'Host'), h('th', null, 'Auth'))),
        h('tbody', null, d.endpoints.map((e) => h('tr', null, h('td', null, h('code', null, e.key)), h('td', null, e.method), h('td', null, h('code', null, e.host)), h('td', null, e.credentials === 'include' ? 'session' : 'none')))))),
    panel('Recent scheduler events',
      d.schedulerEvents.length
        ? h('div', { class: 'log' }, [...d.schedulerEvents].reverse().map((e) => h('div', { class: 'log__row log__row--warn' }, h('span', { class: 'log__time num' }, new Date(e.t).toLocaleTimeString()), h('span', { class: 'log__dot' }), h('span', null, e.type === 'rate_limited' ? `HTTP 429 — waiting ${Math.round(e.waitMs / 1000)} s` : `Retry #${e.attempt} after ${e.kind} (${Math.round(e.waitMs)} ms)`))))
        : h('div', { class: 'faint' }, 'No retries or rate limits recorded.')),
    panel('Activity log', activityLog(d.activity)),
  );
}

// ---------- boot ----------

async function boot() {
  app.settings = await loadSettings();
  applyAppearance(app.settings);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.settings) {
      loadSettings().then((s) => {
        app.settings = s;
        applyAppearance(s);
        renderDemoBanner(app.state?.search);
      });
    }
  });
  window.addEventListener('hashchange', navigate);
  if (!location.hash) history.replaceState(null, '', '#overview');
  try {
    app.state = await send(MSG.GET_STATE);
  } catch {
    app.state = null;
  }
  navigate();
  subscribe(onState);
}

boot();
