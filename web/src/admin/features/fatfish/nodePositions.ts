import type { GraphLayout, GraphPosition, NodeRecord } from './api';

type Placed = Pick<NodeRecord, 'map_x' | 'map_y'>;
type NodePoint = Pick<NodeRecord, 'id' | 'map_x' | 'map_y' | 'order'>;
export const layoutKey = (periodID: string) => ['fatfish', 'layout', periodID] as const;
export function positioned<T extends NodePoint>(
  nodes: T[],
  layout?: Pick<GraphLayout, 'nodes'>,
): T[] {
  const positions = new Map(layout?.nodes.map((p) => [p.node_id, p]));
  return nodes.map((node) => {
    const entry = positions.get(node.id);
    return entry ? { ...node, map_x: entry.map_x, map_y: entry.map_y } : node;
  });
}

function slot(index: number, columns = 5): Placed {
  const row = Math.floor(index / columns),
    column = index % columns;
  return { map_x: 96 + (row % 2 ? columns - 1 - column : column) * 152, map_y: 80 + row * 112 };
}
export function crowded(nodes: Placed[], at: Placed) {
  return nodes.some(
    (node) => Math.abs(node.map_x - at.map_x) < 108 && Math.abs(node.map_y - at.map_y) < 80,
  );
}
export function nextPosition(nodes: Placed[]): Placed {
  // One existing point can block at most four slots, even off grid.
  for (let i = 0; i <= 4 * nodes.length; i++) {
    const proposed = slot(i);
    if (!crowded(nodes, proposed)) return proposed;
  }
  return slot(nodes.length * 4 + 1);
}
export function orderedLayout(nodes: NodePoint[]): GraphPosition[] {
  return (
    [...nodes]
      // Break ties just like SQLite ORDER BY ord,id for the ASCII identifiers.
      .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((node, index) => ({
        node_id: node.id,
        ...slot(index, Math.max(5, Math.ceil(Math.sqrt(nodes.length * 1.2)))),
      }))
  );
}
export interface Frame {
  x: number;
  y: number;
  zoom: number;
}
export const home: Frame = { x: 0, y: 0, zoom: 1 };
export function fitNodes(nodes: Placed[]): Frame {
  if (!nodes.length) return home;
  const xs = nodes.map((node) => node.map_x),
    ys = nodes.map((node) => node.map_y);
  const top = Math.min(...ys),
    bottom = Math.max(...ys),
    left = Math.min(...xs),
    right = Math.max(...xs);
  const zoom = Math.min(1, 650 / Math.max(1, right - left), 376 / Math.max(1, bottom - top));
  return { zoom, x: (left + right) / 2 - 400 / zoom, y: (top + bottom) / 2 - 250 / zoom };
}
export function insideFrame(frame: Frame, node: Placed, inset = 0) {
  const x = (node.map_x - frame.x) * frame.zoom,
    y = (node.map_y - frame.y) * frame.zoom;
  return (
    x >= Math.max(54, inset) &&
    x <= 800 - Math.max(54, inset) &&
    y >= Math.max(42, inset) &&
    y <= 500 - Math.max(56, inset)
  );
}
export function centerFrame(frame: Frame, point: Placed): Frame {
  return { ...frame, x: point.map_x - 400 / frame.zoom, y: point.map_y - 250 / frame.zoom };
}
export function zoomFrame(frame: Frame, scale: number, nodes: Placed[]): Frame {
  const zoom = Math.min(
    4,
    Math.max(
      Math.min(0.5, fitNodes(nodes).zoom),
      scale > 1 && frame.zoom < 0.1 ? 0.1 : frame.zoom * scale,
    ),
  );
  return {
    zoom,
    x: frame.x + 400 / frame.zoom - 400 / zoom,
    y: frame.y + 250 / frame.zoom - 250 / zoom,
  };
}
export function moveNode(value: number) {
  return Math.max(-1_000_000, Math.min(1_000_000, Math.round(value / 8) * 8)) || 0;
}
