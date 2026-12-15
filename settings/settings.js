// Settings form. Mounted by settings.html (options page) and by the dashboard.

import { h, clear, icon } from '../utils/dom.js';
import { loadSettings, saveSettings, applyAppearance, send, toast, exportResults } from '../utils/ui-client.js';
import { DEFAULT_SETTINGS, LIMITS, MSG } from '../utils/constants.js';

function row(label, hint, control) {
  return h('div', { class: 'set-row' }, h('div', { class: 'set-row__text' }, h('div', { class: 'set-row__label' }, label), hint && h('div', { class: 'set-row__hint' }, hint)), h('div', { class: 'set-row__control' }, control));
}

function group(title, ...rows) {
  return h('section', { class: 'set-group card' }, h('h3', { class: 'section-title' }, title), ...rows);
}

export async function mountSettings(container, { onDiagnostics } = {}) {
  let settings = await loadSettings();

  const save = async (patch) => {
    settings = await saveSettings(patch);
    applyAppearance(settings);
    toast('Settings saved', 'success');
    render();
  };

  const toggle = (key) => {
    const input = h('input', { type: 'checkbox', checked: settings[key] });
    input.addEventListener('change', () => save({ [key]: input.checked }));
    return h('label', { class: 'switch' }, input, h('span'), h('span', { class: 'sr-only' }, key));
  };

  const number = (key, min, max, step = 1, suffix = '') => {
    const input = h('input', { class: 'input input--num', type: 'number', min, max, step, value: settings[key], 'aria-label': key });
    input.addEventListener('change', () => save({ [key]: Number(input.value) }));
    return h('div', { class: 'num-wrap' }, input, suffix && h('span', { class: 'faint' }, suffix));
  };

  const select = (key, options) => {
    const el = h('select', { class: 'select', 'aria-label': key });
    for (const [value, label] of options) el.append(h('option', { value, selected: String(settings[key]) === String(value) }, label));
    el.addEventListener('change', () => save({ [key]: isNaN(Number(el.value)) ? el.value : Number(el.value) }));
    return el;
  };

  const action = (label, iconName, fn, cls = '') => h('button', { class: ['btn', cls], type: 'button', onclick: fn }, icon(iconName, 14), label);

  function render() {
    clear(container);
    container.append(
      group('Search',
        row('Default search mode', 'Mode pre-selected in the popup.', select('defaultMode', [['quick', 'Quick'], ['standard', 'Standard'], ['deep', 'Deep']])),
        row('Deep Search maximum depth', 'Degrees of separation for Deep mode. Each extra degree multiplies the work.', select('deepMaxDepth', Array.from({ length: LIMITS.maxDepthCap }, (_, i) => [i + 1, `${i + 1}`]))),
        row('Maximum request budget', `Roblox requests one search may make (${LIMITS.minBudget}–${LIMITS.maxBudgetCap.toLocaleString()}). Quick/Standard never exceed their own presets.`, number('requestBudget', LIMITS.minBudget, LIMITS.maxBudgetCap, 100)),
        row('Concurrent requests', `Kept deliberately low (1–${LIMITS.maxConcurrencyCap}) to respect Roblox rate limits.`, number('concurrency', 1, LIMITS.maxConcurrencyCap)),
        row('Verified results to find', 'Search stops early once this many are found at a fully checked depth.', number('maxResults', 1, LIMITS.maxResultsCap)),
        row('Auto-resume after rate limit', 'Resume about a minute after Roblox asks us to slow down.', toggle('autoResumeAfterRateLimit')),
        row('Offline demo mode', 'Use a synthetic network instead of Roblox. Results are clearly labelled DEMO.', toggle('demoMode')),
      ),
      group('Appearance',
        row('Theme', null, select('theme', [['dark', 'Dark'], ['midnight', 'Midnight (OLED)'], ['light', 'Light']])),
        row('Animations', 'Micro-animations and transitions.', toggle('animations')),
        row('Graph: verified accounts shown', 'Closest verified accounts drawn on the connection map.', number('graphMaxVerified', 1, 50)),
        row('Graph: always show labels', 'Otherwise only your account and verified accounts are labelled.', toggle('graphShowLabels')),
        row('Graph: show alternative paths', 'Draw dashed edges for other equally short paths.', toggle('graphShowAltEdges')),
      ),
      group('Data & privacy',
        row('Cache duration', 'How long friend lists, profiles and avatars are reused. Verification status is never cached longer than 24 h. 0 disables caching.', number('cacheTtlHours', 0, 336, 1, 'hours')),
        row('Keep search history for', null, number('historyRetentionDays', 1, 365, 1, 'days')),
        row('Maximum history entries', null, number('historyMaxEntries', 1, 500)),
        row('Save incomplete searches', 'Partial searches are saved to history too.', toggle('saveIncompleteSearches')),
        row('Roblox profile buttons', 'Add “Find Connection Path” to roblox.com profile pages.', toggle('injectProfileButtons')),
        h('div', { class: 'set-actions' },
          action('Clear cached data', 'trash', async () => {
            await send(MSG.CLEAR_CACHE);
            toast('Cache cleared', 'success');
          }),
          action('Clear search history', 'trash', async () => {
            if (!confirm('Delete all saved searches? This cannot be undone.')) return;
            await send(MSG.CLEAR_HISTORY);
            toast('History cleared', 'success');
          }, 'btn--danger'),
          action('Reset settings', 'reset', async () => {
            if (!confirm('Reset all settings to their defaults?')) return;
            await save({ ...DEFAULT_SETTINGS });
          }),
        ),
        h('div', { class: 'set-actions' },
          h('span', { class: 'faint', style: { alignSelf: 'center' } }, 'Export current results:'),
          ...['json', 'csv', 'text'].map((f) => action(f.toUpperCase(), 'download', () => exportResults({ format: f }).catch((e) => toast(e.message, 'error')))),
          onDiagnostics ? action('View diagnostics', 'activity', onDiagnostics, 'btn--ghost') : action('View diagnostics', 'activity', () => send(MSG.OPEN_DASHBOARD, { hash: '#diagnostics' }), 'btn--ghost'),
        ),
      ),
    );
  }

  render();
}
