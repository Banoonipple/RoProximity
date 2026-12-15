// Tiny DOM builder. All text goes through textContent — never innerHTML — so data from
// Roblox (names, display names) can't inject markup.

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * h('div', {class: 'x', onclick: fn, dataset: {a: 1}}, 'text', child, [more])
 * Attributes starting with "on" become listeners. null/false children are skipped.
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  applyAttrs(el, attrs);
  append(el, children);
  return el;
}

export function s(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  applyAttrs(el, attrs, true);
  append(el, children);
  return el;
}

function applyAttrs(el, attrs, isSvg) {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'class') el.setAttribute('class', Array.isArray(v) ? v.filter(Boolean).join(' ') : v);
    else if (!isSvg && (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected')) el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** Like Element.append, but skips null/false (native append would print "false"). */
export function add(el, ...children) {
  append(el, children);
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------- icons (locally defined, 24×24, stroke-based) ----------

const ICONS = {
  search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M20 20l-4.2-4.2'],
  pause: ['M8 5v14', 'M16 5v14'],
  play: ['M7 5l12 7-12 7z'],
  stop: ['M6 6h12v12H6z'],
  external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'],
  route: ['M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M8 17h7a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h7'],
  copy: ['M9 9h10v11H9z', 'M5 15V4h10'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  chevronDown: ['M6 9l6 6 6-6'],
  chevronRight: ['M9 6l6 6-6 6'],
  graph: ['M5 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M19 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M19 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M7 9.5l10-4', 'M7 10.5l10 8'],
  users: ['M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M2 21a7 7 0 0 1 14 0', 'M16 3.5a4 4 0 0 1 0 7.5', 'M18.5 14.5A7 7 0 0 1 22 21'],
  history: ['M3 12a9 9 0 1 0 3-6.7', 'M3 4v5h5', 'M12 7v5l3 2'],
  target: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M12 12h.01'],
  sliders: ['M4 6h10', 'M18 6h2', 'M16 4v4', 'M4 12h4', 'M12 12h8', 'M10 10v4', 'M4 18h12', 'M20 18h0', 'M18 16v4'],
  activity: ['M3 12h4l3-8 4 16 3-8h4'],
  grid: ['M4 4h7v7H4z', 'M13 4h7v7h-7z', 'M4 13h7v7H4z', 'M13 13h7v7h-7z'],
  zoomIn: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M20 20l-4.2-4.2', 'M8 11h6', 'M11 8v6'],
  zoomOut: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M20 20l-4.2-4.2', 'M8 11h6'],
  fit: ['M4 9V4h5', 'M20 9V4h-5', 'M4 15v5h5', 'M20 15v5h-5'],
  reset: ['M4 12a8 8 0 1 0 2.3-5.7', 'M4 4v4h4'],
  download: ['M12 4v11', 'M7 10l5 5 5-5', 'M5 20h14'],
  trash: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 11v5', 'M12 8h.01'],
  alert: ['M12 3l10 18H2z', 'M12 10v4', 'M12 17.5h.01'],
  x: ['M6 6l12 12', 'M18 6L6 18'],
  refresh: ['M20 12a8 8 0 0 1-14.3 5', 'M4 12a8 8 0 0 1 14.3-5', 'M18 3v4h-4', 'M6 21v-4h4'],
  shield: ['M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z', 'M8.5 12l2.5 2.5 4.5-4.5'],
  flask: ['M9 3h6', 'M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2h12.4a1.5 1.5 0 0 0 1.3-2L14 9V3', 'M7 15h10'],
  user: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4 21a8 8 0 0 1 16 0'],
};

export function icon(name, size = 16, cls = '') {
  const paths = ICONS[name] || ICONS.info;
  return s(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: ['icon', cls], 'aria-hidden': 'true' },
    paths.map((d) => s('path', { d })),
  );
}

function polygonPath(points, cx, cy, outer, inner, rot = -Math.PI / 2) {
  let d = '';
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 ? inner : outer;
    const a = rot + (i * Math.PI) / points;
    d += `${i ? 'L' : 'M'}${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
  }
  return `${d}Z`;
}

/** Settings gear generated from a toothed polygon. */
export function gearIcon(size = 18) {
  return s('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linejoin': 'round', class: 'icon', 'aria-hidden': 'true' },
    s('path', { d: polygonPath(8, 12, 12, 9.5, 7.2, -Math.PI / 2 + Math.PI / 16) }),
    s('circle', { cx: 12, cy: 12, r: 3 }));
}

/** Official-verification seal (blue, white check). Purely presentational. */
export function verifiedBadge(size = 16, title = 'Officially verified Roblox account') {
  return s('svg', { width: size, height: size, viewBox: '0 0 24 24', class: 'verified-badge', role: 'img', 'aria-label': title },
    s('title', null, title),
    s('path', { d: polygonPath(12, 12, 12, 11, 9.4), fill: 'var(--verify)' }),
    s('path', { d: 'M7.6 12.3l2.9 2.9 5.9-6', fill: 'none', stroke: '#fff', 'stroke-width': 2.3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
}

/** Avatar image with initials fallback. `url` must already be validated (safeImageUrl). */
export function avatar(name, url, size = 40, verified = false) {
  const initials = (name || '?').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || '?';
  const wrap = h('div', { class: ['avatar', verified && 'avatar--verified'], style: { width: `${size}px`, height: `${size}px` } });
  const fallback = h('span', { class: 'avatar__initials', 'aria-hidden': 'true' }, initials);
  wrap.append(fallback);
  if (url) {
    const img = h('img', { src: url, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', width: size, height: size });
    img.addEventListener('load', () => fallback.remove());
    img.addEventListener('error', () => img.remove());
    wrap.append(img);
  }
  return wrap;
}
