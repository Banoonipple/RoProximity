// Path reconstruction from BFS parent maps. Maps are plain objects keyed by user ID
// (so they serialize directly into checkpoints).

/** Follow parent pointers from target back to root. Returns [root, ..., target] or null. */
export function reconstructPath(parent, root, target) {
  const path = [target];
  const guard = new Set([target]);
  let cur = target;
  while (cur !== root) {
    const p = parent[cur];
    if (p === undefined || p === null) return null;
    if (guard.has(p)) return null; // corrupted map; never loop
    guard.add(p);
    path.push(p);
    cur = p;
  }
  return path.reverse();
}

/**
 * Enumerate up to `limit` distinct shortest paths using the alternative-parent map
 * (alt[v] = list of all known parents of v one layer closer to the root).
 */
export function alternativePaths(alt, parent, root, target, limit = 5) {
  const results = [];
  const walk = (node, suffix) => {
    if (results.length >= limit) return;
    if (node === root) {
      results.push([root, ...suffix]);
      return;
    }
    const parents = alt[node] && alt[node].length ? alt[node] : parent[node] != null ? [parent[node]] : [];
    for (const p of parents) {
      if (suffix.includes(p) || p === node) continue;
      walk(p, [node, ...suffix]);
      if (results.length >= limit) return;
    }
  };
  walk(target, []);
  return results;
}

/** Join a forward path (root..meet) and a backward path (target..meet) into root..target. */
export function joinBidirectional(forwardPath, backwardPath) {
  if (!forwardPath || !backwardPath) return null;
  const back = [...backwardPath].reverse(); // meet..target
  if (forwardPath[forwardPath.length - 1] !== back[0]) return null;
  return [...forwardPath, ...back.slice(1)];
}
