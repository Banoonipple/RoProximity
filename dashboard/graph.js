// Interactive connection graph rendered with SVG (no external libraries).
// Shows only the union of discovered paths to the closest verified accounts.
//
// Interactions: wheel / buttons to zoom, drag to pan, click a node to select it and
// highlight its path from your account, click the +/− handle to collapse or expand a
// branch, "Fit" and "Reset" camera controls, keyboard focus + Enter on nodes.

import { s, clear } from '../utils/dom.js';

const COL = 210;
const ROW = 58;

export class ConnectionGraph {
  constructor(container, { onSelect = () => {} } = {}) {
    this.container = container;
    this.onSelect = onSelect;
    this.data = null;
    this.prefs = { showLabels: true };
    this.collapsed = new Set();
    this.selected = null;
    this.view = { x: 40, y: 0, k: 1 };

    this.svg = s('svg', { class: 'graph-svg', role: 'img', 'aria-label': 'Connection graph' });
    this.world = s('g', { class: 'graph-world' });
    this.edgeLayer = s('g', { class: 'graph-edges' });
    this.nodeLayer = s('g', { class: 'graph-nodes' });
    this.world.append(this.edgeLayer, this.nodeLayer);
    this.svg.append(this.world);
    container.append(this.svg);
    this._bindCamera();
  }

  setData(data, prefs = {}) {
    const firstLoad = !this.data || this.data.root !== data?.root;
    this.data = data;
    this.prefs = { ...this.prefs, ...prefs };
    if (firstLoad) {
      this.collapsed.clear();
      this.selected = null;
    }
    this.render();
    if (firstLoad) requestAnimationFrame(() => this.fit());
  }

  // ---------- layout ----------

  _layout() {
    const { nodes, edges, root } = this.data;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const children = new Map();
    const parentOf = new Map();
    for (const e of edges) {
      if (e.alt) continue;
      if (!parentOf.has(e.to)) {
        parentOf.set(e.to, e.from);
        if (!children.has(e.from)) children.set(e.from, []);
        children.get(e.from).push(e.to);
      }
    }
    for (const list of children.values()) {
      list.sort((a, b) => (byId.get(b)?.verified - byId.get(a)?.verified) || String(byId.get(a)?.name).localeCompare(String(byId.get(b)?.name)));
    }
    const pos = new Map();
    let row = 0;
    const visible = new Set();
    const place = (id, depth) => {
      visible.add(id);
      const kids = this.collapsed.has(id) ? [] : children.get(id) || [];
      if (!kids.length) {
        pos.set(id, { x: depth * COL, y: row++ * ROW });
        return;
      }
      for (const k of kids) place(k, depth + 1);
      const ys = kids.map((k) => pos.get(k).y);
      pos.set(id, { x: depth * COL, y: (Math.min(...ys) + Math.max(...ys)) / 2 });
    };
    place(root, 0);
    // Alternative-path nodes not on the primary tree.
    for (const n of nodes) {
      if (!pos.has(n.id) && !this._hiddenByCollapse(n.id, parentOf)) {
        pos.set(n.id, { x: (n.depth ?? 1) * COL, y: row++ * ROW });
        visible.add(n.id);
      }
    }
    return { byId, children, parentOf, pos, visible };
  }

  _hiddenByCollapse(id, parentOf) {
    let p = parentOf.get(id);
    while (p != null) {
      if (this.collapsed.has(p)) return true;
      p = parentOf.get(p);
    }
    return false;
  }

  _pathTo(id, parentOf) {
    const out = new Set([id]);
    let cur = id;
    while (parentOf.has(cur)) {
      cur = parentOf.get(cur);
      if (out.has(cur)) break;
      out.add(cur);
    }
    return out;
  }

  // ---------- rendering ----------

  render() {
    clear(this.edgeLayer);
    clear(this.nodeLayer);
    if (!this.data || !this.data.nodes.length) return;
    const L = this._layout();
    this.layout = L;
    const hlNodes = this.selected != null ? this._pathTo(this.selected, L.parentOf) : new Set();

    for (const e of this.data.edges) {
      const a = L.pos.get(e.from);
      const b = L.pos.get(e.to);
      if (!a || !b || !L.visible.has(e.from) || !L.visible.has(e.to)) continue;
      if (e.alt && !this.prefs.showAltEdges) continue;
      const mx = (a.x + b.x) / 2;
      const hl = !e.alt && hlNodes.has(e.from) && hlNodes.has(e.to) && L.parentOf.get(e.to) === e.from;
      this.edgeLayer.append(
        s('path', { d: `M${a.x} ${a.y} C${mx} ${a.y}, ${mx} ${b.y}, ${b.x} ${b.y}`, class: ['edge', e.alt && 'edge--alt', hl && 'edge--hl'] }),
      );
    }

    for (const id of L.visible) {
      const n = L.byId.get(id);
      const p = L.pos.get(id);
      if (!n || !p) continue;
      const kind = n.isRoot ? 'root' : n.verified ? 'verified' : 'plain';
      const r = n.isRoot ? 17 : n.verified ? 14 : 10;
      const g = s('g', {
        class: ['node', `node--${kind}`, hlNodes.has(id) && 'node--hl', this.selected === id && 'node--selected'],
        transform: `translate(${p.x} ${p.y})`,
        tabindex: 0,
        role: 'button',
        'aria-label': `${n.displayName} (@${n.name})${n.verified ? ', verified' : ''}`,
      });
      if (n.verified && !n.isRoot) g.append(s('circle', { r: r + 6, class: 'node__halo' }));
      g.append(s('circle', { r, class: 'node__dot' }));
      if (n.verified && !n.isRoot) {
        g.append(s('path', { d: 'M-5 0.5l3.4 3.4 6.6-7', class: 'node__check' }));
      } else if (n.isRoot) {
        g.append(s('text', { class: 'node__initial', 'text-anchor': 'middle', dy: '0.35em' }, 'You'));
      }
      if (this.prefs.showLabels || n.isRoot || n.verified || this.selected === id) {
        g.append(s('text', { class: 'node__label', x: r + 8, dy: '0.35em' }, truncate(n.displayName || n.name, 22)));
        if (n.verified || n.isRoot) g.append(s('text', { class: 'node__sub', x: r + 8, dy: '1.75em' }, `@${truncate(n.name, 22)}`));
      }
      const kids = L.children.get(id);
      if (kids?.length && !n.isRoot) {
        const collapsed = this.collapsed.has(id);
        const handle = s('g', { class: 'node__toggle', transform: `translate(0 ${-r - 9})`, role: 'button', 'aria-label': collapsed ? 'Expand branch' : 'Collapse branch' },
          s('circle', { r: 7 }),
          s('path', { d: collapsed ? 'M-3.5 0h7M0 -3.5v7' : 'M-3.5 0h7' }));
        handle.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.toggle(id);
        });
        g.append(handle);
      }
      g.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.select(id);
      });
      g.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          this.select(id);
        }
      });
      this.nodeLayer.append(g);
    }
    this._applyView();
  }

  select(id) {
    this.selected = this.selected === id ? null : id;
    this.render();
    const n = this.selected != null ? this.layout.byId.get(this.selected) : null;
    const path = n ? [...this._pathTo(n.id, this.layout.parentOf)].reverse().map((x) => this.layout.byId.get(x)) : null;
    this.onSelect(n, path);
  }

  toggle(id) {
    if (this.collapsed.has(id)) this.collapsed.delete(id);
    else this.collapsed.add(id);
    this.render();
  }

  expandAll() {
    this.collapsed.clear();
    this.render();
  }

  collapseAll() {
    if (!this.layout) return;
    for (const [id, kids] of this.layout.children) if (kids.length && id !== this.data.root) this.collapsed.add(id);
    this.render();
  }

  // ---------- camera ----------

  _applyView() {
    const { x, y, k } = this.view;
    this.world.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);
  }

  zoomBy(factor, cx, cy) {
    const rect = this.svg.getBoundingClientRect();
    const px = cx ?? rect.width / 2;
    const py = cy ?? rect.height / 2;
    const k = Math.min(3, Math.max(0.15, this.view.k * factor));
    const f = k / this.view.k;
    this.view.x = px - (px - this.view.x) * f;
    this.view.y = py - (py - this.view.y) * f;
    this.view.k = k;
    this._applyView();
  }

  fit() {
    if (!this.layout || !this.layout.pos.size) return;
    const rect = this.svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const id of this.layout.visible) {
      const p = this.layout.pos.get(id);
      if (!p) continue;
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x + 170);
      minY = Math.min(minY, p.y - 30);
      maxY = Math.max(maxY, p.y + 34);
    }
    const pad = 40;
    const k = Math.min(1.6, Math.max(0.15, Math.min((rect.width - pad * 2) / (maxX - minX || 1), (rect.height - pad * 2) / (maxY - minY || 1))));
    this.view = {
      k,
      x: (rect.width - (maxX - minX) * k) / 2 - minX * k,
      y: (rect.height - (maxY - minY) * k) / 2 - minY * k,
    };
    this._applyView();
  }

  reset() {
    const rect = this.svg.getBoundingClientRect();
    const rootPos = this.layout?.pos.get(this.data?.root) || { x: 0, y: 0 };
    this.view = { k: 1, x: 60 - rootPos.x, y: rect.height / 2 - rootPos.y };
    this.collapsed.clear();
    this.selected = null;
    this.render();
    this.onSelect(null, null);
  }

  _bindCamera() {
    this.svg.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const rect = this.svg.getBoundingClientRect();
      this.zoomBy(ev.deltaY < 0 ? 1.12 : 1 / 1.12, ev.clientX - rect.left, ev.clientY - rect.top);
    }, { passive: false });

    let drag = null;
    this.svg.addEventListener('pointerdown', (ev) => {
      if (ev.target.closest('.node')) return;
      drag = { x: ev.clientX, y: ev.clientY, vx: this.view.x, vy: this.view.y, moved: false };
      this.svg.setPointerCapture(ev.pointerId);
      this.svg.classList.add('graph-svg--drag');
    });
    this.svg.addEventListener('pointermove', (ev) => {
      if (!drag) return;
      const dx = ev.clientX - drag.x;
      const dy = ev.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      this.view.x = drag.vx + dx;
      this.view.y = drag.vy + dy;
      this._applyView();
    });
    const end = (ev) => {
      if (!drag) return;
      if (!drag.moved && this.selected != null) {
        this.selected = null;
        this.render();
        this.onSelect(null, null);
      }
      drag = null;
      this.svg.classList.remove('graph-svg--drag');
      try {
        this.svg.releasePointerCapture(ev.pointerId);
      } catch {
        /* already released */
      }
    };
    this.svg.addEventListener('pointerup', end);
    this.svg.addEventListener('pointercancel', end);
  }
}

function truncate(str, n) {
  const t = String(str ?? '');
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}
