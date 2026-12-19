import type { Level, Point } from '@shared/fatfish/engine/types';
import { DRAG_BUFFER, FIELD_WIDTH, FIELD_HEIGHT } from '@shared/fatfish/engine/types';
import { cloneLevel, moveSelection, snap, unit, type Selection } from './draft';
import { type Bounds, selectionBounds, objectLabels } from './editorState';
import { selectedPolygon } from './polygonEdit';

export type Handle = 'resize' | 'rotate';

// Choose once for the committed layout. Following the moving preview would
// flip the handle under the pointer while resizing or rotating a piece.
export function rotationSide(level: Level, selection: Selection, scale: number): Point {
  const box = selectionBounds(level, selection);
  const space = unit(32 * scale);
  const padding = unit(16 * scale);
  const nearby = Object.keys(objectLabels).flatMap((key) => {
    const kind = key as Selection['kind'];
    return level[kind]
      .filter((entry) => entry.id !== selection.id)
      .map((entry) => selectionBounds(level, { kind, id: entry.id }));
  });
  const sides = [
    { x: 0, y: -1 },
    { x: -1, y: 0 },
    { x: 0, y: 1 },
    { x: 1, y: 0 },
  ];
  let best = sides[0],
    rank = Infinity;
  for (const side of sides) {
    const x = box.x + side.x * (box.width / 2 + space),
      y = box.y + side.y * (box.height / 2 + space);
    if (
      x < -DRAG_BUFFER + padding ||
      y < -DRAG_BUFFER + padding ||
      x > FIELD_WIDTH + DRAG_BUFFER - padding ||
      y > FIELD_HEIGHT + DRAG_BUFFER - padding
    )
      continue;
    let conflicts = 0;
    for (const other of nearby) {
      if (
        Math.abs(other.x - x) < other.width / 2 + padding &&
        Math.abs(other.y - y) < other.height / 2 + padding
      )
        conflicts++;
    }
    if (conflicts < rank) {
      best = side;
      rank = conflicts;
    }
    if (!rank) break;
  }
  return best;
}

const angleSteps = 4096;
const wrap = (value: number) => ((value % angleSteps) + angleSteps) % angleSteps;
const int = (value: number) => Math.round(value) || 0;

// Rotation uses the visible center. A tool's polygon is local to its anchor,
// unlike the global polygon used by fixed objects. Keep that distinction even
// for asymmetric pieces or imported contours with holes.
export function transformItem(
  level: Level,
  selection: Selection,
  update: Partial<Bounds> & { turn?: number },
): Level {
  const box = selectionBounds(level, selection);
  const turn = wrap(int(update.turn ?? 0));
  const angle = (turn * Math.PI * 2) / angleSteps;
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  const next = cloneLevel(level);
  const polygon = selectedPolygon(next, selection);
  if (polygon) {
    const origin =
      selection.kind === 'tools' ? next.tools.find((tool) => tool.id === selection.id) : null;
    const x = box.x - (origin?.x ?? 0),
      y = box.y - (origin?.y ?? 0);
    const sx = box.width ? (update.width ?? box.width) / box.width : 1;
    const sy = box.height ? (update.height ?? box.height) / box.height : 1;
    for (const ring of [polygon.outer, ...polygon.holes]) {
      for (const point of ring) {
        const dx = (point.x - x) * sx,
          dy = (point.y - y) * sy;
        point.x = int(x + dx * cos - dy * sin);
        point.y = int(y + dx * sin + dy * cos);
      }
    }
  }
  if (turn && (selection.kind === 'fish' || selection.kind === 'directions')) {
    const item = next[selection.kind].find((entry) => entry.id === selection.id);
    if (item) item.heading = wrap(item.heading + turn);
  }
  const result = selectionBounds(next, selection);
  const fit = (value: number, size: number, limit: number) =>
    Math.min(limit - size / 2, Math.max(size / 2, value));
  const x =
    update.x ?? (selection.kind === 'tools' ? result.x : fit(result.x, result.width, FIELD_WIDTH));
  const y =
    update.y ??
    (selection.kind === 'tools' ? result.y : fit(result.y, result.height, FIELD_HEIGHT));
  const dx = int(x - result.x),
    dy = int(y - result.y);
  if (!dx && !dy) return next;
  return moveSelection(next, selection, dx, dy, false);
}

export function transformDrag(
  level: Level,
  selection: Selection,
  handle: Handle,
  start: Point,
  at: Point,
  grid: boolean,
  proportional: boolean,
) {
  const box = selectionBounds(level, selection);
  if (handle === 'rotate') {
    const a = Math.atan2(start.y - box.y, start.x - box.x),
      b = Math.atan2(at.y - box.y, at.x - box.x);
    const exact = ((b - a) * angleSteps) / (2 * Math.PI);
    const unit = proportional ? 512 : grid ? 128 : 1;
    return transformItem(level, selection, { turn: Math.round(exact / unit) * unit });
  }
  const width = Math.max(unit(2), box.width + snap(at.x - start.x, grid));
  const height = Math.max(unit(2), box.height + snap(at.y - start.y, grid));
  const scale = Math.max(width / Math.max(1, box.width), height / Math.max(1, box.height));
  const w = proportional ? int(scale * box.width) : width,
    h = proportional ? int(scale * box.height) : height;
  return transformItem(level, selection, {
    width: w,
    height: h,
    x: box.x + (w - box.width) / 2,
    y: box.y + (h - box.height) / 2,
  });
}
