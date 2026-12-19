import type { FatFishConditionHint, FatFishNode, FatFishPeriod } from '@shared/fatfish/api';

export function boundaryDelay(periods: FatFishPeriod[]) {
  let millis = Infinity;
  for (const period of periods) {
    const entry = period.entry;
    if (!entry) continue;
    const boundary =
      entry.state === 'scheduled'
        ? entry.starts_at
        : entry.state === 'open' || entry.state === 'paused'
          ? entry.ends_at
          : undefined;
    if (boundary != null) millis = Math.min(millis, boundary * 1000 - entry.server_now_ms);
  }
  // One server refresh at a transition. Never grant entry based on the device clock.
  return Number.isFinite(millis) ? Math.max(1000, Math.min(2147483000, millis + 100)) : false;
}

type Slot = { node: FatFishNode; x: number; y: number };
export function routeMap(nodes: FatFishNode[], selected?: FatFishNode) {
  const xs = nodes.map((n) => n.map_x),
    ys = nodes.map((n) => n.map_y);
  const left = Math.min(...xs),
    top = Math.min(...ys);
  const dx = nodes.length ? Math.max(...xs) - left : 0,
    dy = nodes.length ? Math.max(...ys) - top : 0;
  // Follow the author's proportions when possible, even for a tall five-column path.
  // A compact fallback still leaves a free slot for every point in a dense cluster.
  const intendedRows = Math.max(3, Math.min(nodes.length, 26, Math.round(dy / 112) + 1));
  const intendedColumns = Math.max(3, Math.min(nodes.length, 15, Math.round(dx / 152) + 1));
  const columns = Math.max(
    intendedColumns,
    Math.ceil(nodes.length / 26),
    Math.min(Math.ceil(nodes.length / intendedRows), Math.ceil(Math.sqrt(nodes.length * 1.6)), 15),
  );
  const rows = Math.max(intendedRows, Math.ceil(nodes.length / columns));
  const grid = Array.from({ length: rows * columns }, (_, i) => ({
    x: i % columns,
    y: Math.floor(i / columns),
  }));
  const points = new Map<string, Slot>();
  // Use the nearest free touch target, including when author coordinates coincide.
  for (const node of nodes) {
    const x = (columns - 1) * (dx ? (node.map_x - left) / dx : 0.5),
      y = (rows - 1) * (dy ? (node.map_y - top) / dy : 0.5);
    let best = 0,
      cost = Infinity;
    for (let index = 0; index < grid.length; index++) {
      const point = grid[index];
      const score = (x - point.x) ** 2 + (y - point.y) ** 2;
      if (score < cost) {
        best = index;
        cost = score;
      }
    }
    const [spot] = grid.splice(best, 1);
    points.set(node.id, {
      node,
      x: (100 * (spot.x + 0.5)) / columns,
      y: (100 * (spot.y + 0.5)) / rows,
    });
  }
  const edges: { from: Slot; to: Slot }[] = [];
  for (const to of points.values()) {
    if (!to.node.title) continue;
    const seen = new Set<string>();
    const visit = (hint?: FatFishConditionHint) => {
      if (!hint || hint.kind === 'hidden') return;
      if (
        hint.node_id &&
        (hint.kind === 'stars' || hint.kind === 'passed') &&
        !seen.has(hint.node_id)
      ) {
        const from = points.get(hint.node_id);
        if (from && from.node.title && from !== to) {
          seen.add(hint.node_id);
          edges.push({ from, to });
        }
      }
      hint.children?.forEach(visit);
    };
    visit(
      (selected?.id === to.node.id ? selected.condition_hint : undefined) ?? to.node.condition_hint,
    );
  }
  const outgoing = new Map<string, number>();
  for (const { from } of edges) outgoing.set(from.node.id, (outgoing.get(from.node.id) ?? 0) + 1);
  const focused = edges.length > 48 || [...outgoing.values()].some((count) => count > 8);
  const related = focused ? edges.filter((edge) => edge.to.node.id === selected?.id) : edges;
  return { columns, rows, points: [...points.values()], focused, edges: related };
}
export function routeSummary(nodes: FatFishNode[]) {
  const visible = nodes.filter((node) => node.title);
  const available = visible.filter(
    (node) => !node.progress.passed && (node.eligible || node.progress.unlocked),
  );
  const next = available.find((node) => node.progress.unlocked) ?? available[0];
  const progress = {
    passed: visible.filter((n) => n.progress.passed).length,
    stars: visible.reduce((total, node) => total + node.progress.best_stars, 0),
    all: nodes.length,
  };
  const titles = new Map<string, number>();
  const numbers = new Map(nodes.map((node, i) => [node.id, i + 1]));
  for (const node of visible) {
    if (node.title) titles.set(node.title, (titles.get(node.title) ?? 0) + 1);
  }
  const title = (node: FatFishNode) =>
    node.title && numbers.has(node.id) && (titles.get(node.title) ?? 0) > 1
      ? numbers.get(node.id) + '. ' + node.title
      : node.title;
  return { next, progress, visible: new Map(visible.map((n) => [n.id, n])), numbers, title };
}
