// Reusable UI components for extension pages.

import { h, icon, verifiedBadge, avatar } from './dom.js';
import { pluralConnections, fmtRelative, fmtDateTime } from './formatting.js';
import { openProfile, copyPath, toast, STATUS_TEXT } from './ui-client.js';

export function pathView(path) {
  const out = h('div', { class: 'path' });
  path.forEach((n, i) => {
    if (i) out.append(h('span', { class: 'path__sep', 'aria-hidden': 'true' }, '→'));
    const cls = ['path__node', i === 0 && 'path__node--root', n.verified && i > 0 && 'path__node--verified'];
    out.append(h('span', { class: cls, title: n.displayName && n.displayName !== n.name ? `${n.displayName} (@${n.name})` : n.name }, n.name, n.verified && i > 0 ? verifiedBadge(12) : null));
  });
  return out;
}

export function statusPill(status, demo) {
  const kind = { running: 'live', complete: 'success', partial: 'warn', paused: 'warn', error: 'error', cancelled: '' }[status] || '';
  return h('span', { class: ['pill', kind && `pill--${kind}`] }, STATUS_TEXT[status] || status, demo ? ' · demo' : '');
}

export function certaintyPill(row) {
  return row.confirmed
    ? h('span', { class: 'pill pill--verify', title: 'All closer layers were fully explored, so no shorter accessible path exists.' }, 'Shortest path')
    : h('span', { class: 'pill', title: 'Some closer accounts could not be fully explored (privacy, limits or errors). A shorter path may exist.' }, 'Shortest found so far');
}

/**
 * Verified account card.
 * opts: {rank, compact, demo, provisional, onAlternatives}
 */
export function resultCard(row, opts = {}) {
  const { rank, compact = false, demo = false, provisional = false } = opts;
  const pathBox = h('div', { class: 'rcard__path', hidden: compact });
  pathBox.append(pathView(row.path));

  const toggle = h('button', { class: 'btn btn--sm', type: 'button', 'aria-expanded': String(!compact) }, icon('route', 13), compact ? 'View path' : 'Hide path');
  toggle.addEventListener('click', () => {
    const open = pathBox.hidden;
    pathBox.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.lastChild.textContent = open ? 'Hide path' : 'View path';
  });

  const copyBtn = h('button', { class: 'btn btn--sm btn--icon', type: 'button', title: 'Copy connection path', 'aria-label': 'Copy connection path' }, icon('copy', 13));
  copyBtn.addEventListener('click', async () => toast((await copyPath(row.path)) ? 'Path copied' : 'Could not copy', 'success'));

  const profileBtn = row.profileUrlAllowed
    ? h('button', { class: 'btn btn--sm', type: 'button', onclick: () => openProfile(row.id) }, icon('external', 13), 'Profile')
    : h('button', { class: 'btn btn--sm', type: 'button', disabled: true, title: 'Synthetic demo account — no Roblox profile' }, icon('external', 13), 'Profile');

  const meta = [
    h('span', { class: 'rcard__dist num' }, pluralConnections(row.distance)),
    !compact && certaintyPill(row),
    !compact && row.pathCount > 1 && h('span', { class: 'pill', title: 'Number of equally short paths discovered' }, `${row.pathCountExact ? '' : '≥ '}${row.pathCount} paths`),
  ];

  const card = h('article', { class: ['rcard', 'fade-in', compact && 'rcard--compact', provisional && 'rcard--provisional'] },
    h('div', { class: 'rcard__rank num' }, String(rank).padStart(2, '0')),
    avatar(row.displayName, row.avatar, compact ? 34 : 44, true),
    h('div', { class: 'rcard__body' },
      h('div', { class: 'rcard__name' },
        h('span', { class: 'rcard__display' }, row.displayName),
        verifiedBadge(compact ? 14 : 16),
        demo && h('span', { class: 'pill pill--demo' }, 'DEMO')),
      h('div', { class: 'rcard__user' }, `@${row.name}`),
      h('div', { class: 'rcard__meta' }, meta),
      pathBox,
      !compact && row.checkedAt && h('div', { class: 'rcard__checked faint', title: fmtDateTime(row.checkedAt) }, `Verification checked ${fmtRelative(row.checkedAt)}`),
      h('div', { class: 'rcard__actions' }, profileBtn, toggle, copyBtn, opts.onAlternatives && row.pathCount > 1 && h('button', { class: 'btn btn--sm btn--ghost', type: 'button', onclick: () => opts.onAlternatives(row, pathBox) }, 'Alternatives')),
    ),
  );
  return card;
}

export function skeletonCards(n = 2, compact = true) {
  return Array.from({ length: n }, () =>
    h('div', { class: ['rcard', compact && 'rcard--compact'] },
      h('div', { class: 'skeleton', style: { width: '16px', height: '12px' } }),
      h('div', { class: 'skeleton', style: { width: compact ? '34px' : '44px', height: compact ? '34px' : '44px', borderRadius: '50%' } }),
      h('div', { class: 'rcard__body' },
        h('div', { class: 'skeleton', style: { width: '55%', height: '12px' } }),
        h('div', { class: 'skeleton', style: { width: '35%', height: '10px', marginTop: '7px' } }))));
}

export function emptyState(title, body, iconName = 'search') {
  return h('div', { class: 'empty' }, h('div', { class: 'empty__icon' }, icon(iconName, 20)), h('div', { class: 'empty__title' }, title), body && h('div', { class: 'empty__body' }, body));
}
