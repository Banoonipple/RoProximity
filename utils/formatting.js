// Formatting helpers shared by UI pages, exports and tests.

const nf = new Intl.NumberFormat('en-US');

export const fmtNumber = (n) => (Number.isFinite(n) ? nf.format(n) : '—');

export function fmtPercent(part, total) {
  if (!total) return '—';
  return `${Math.round((part / total) * 100)}%`;
}

export function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}

export function fmtDateTime(ts) {
  if (!Number.isFinite(ts)) return '—';
  return new Date(ts).toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

export function fmtRelative(ts, now = Date.now()) {
  if (!Number.isFinite(ts)) return '—';
  const diff = Math.max(0, now - ts);
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}

export const pluralConnections = (d) => `${d} connection${d === 1 ? '' : 's'}`;

export const ordinalDepth = (d) =>
  ({ 0: 'starting account', 1: 'direct connections', 2: 'second-degree connections', 3: 'third-degree connections' }[d] ||
    `degree-${d} connections`);

/** "Me → A → B ✓" */
export function pathToText(path) {
  return path.map((n) => `${n.name || n.id}${n.verified ? ' ✓' : ''}`).join(' → ');
}

/** RFC 4180 field escaping, plus a guard against spreadsheet formula injection. */
export function csvField(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export const COMPLETENESS_LABEL = {
  complete: 'Complete within configured limits',
  partial: 'Partial — results represent discovered connections only',
};
