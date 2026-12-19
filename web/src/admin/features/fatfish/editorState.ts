import {
  DRAG_BUFFER,
  FIELD_WIDTH,
  FIELD_HEIGHT,
  FISH_RADIUS,
  type Level,
  type Point,
} from '@shared/fatfish/engine/types';
import { GRID, moveSelection, localValidation, shapeAt, utf8Bytes, type Selection } from './draft';
import { polygonError } from './polygonEdit';
import type { useFatFishText } from './copy';

export const objectLabels = {
  fish: 'fish',
  tools: 'movable_tool',
  solids: 'fixed_obstacle',
  hazards: 'hazard',
  bowls: 'bowl',
  switches: 'switch',
  gates: 'gate',
  directions: 'direction_zone',
} as const;
export type EditorText = ReturnType<typeof useFatFishText>;
export interface GeometryIssue {
  raw: string;
  selection: Selection | null;
}
export function issueSelection(
  raw: string,
  level: Level,
  selected: Selection | null,
): Selection | null {
  const match = raw.match(/(fish|tools|solids|hazards|bowls|switches|gates|directions)\[(\d+)\]/);
  if (match) {
    const kind = match[1] as Selection['kind'],
      item = level[kind][Number(match[2])];
    if (item) return { kind, id: item.id };
  }
  return /hole|edge|vertex|contour|polygon/i.test(raw) ? selected : null;
}
export function geometryIssues(level: Level): GeometryIssue[] {
  const issues: GeometryIssue[] = [];
  for (const kind of Object.keys(objectLabels) as Selection['kind'][]) {
    if (kind === 'fish') continue;
    for (const item of level[kind]) {
      const selection = { kind, id: item.id },
        raw = polygonError(level, selection);
      if (raw) issues.push({ raw, selection });
    }
  }
  const raw = localValidation(level);
  if (raw && !issues.some((issue) => issue.raw === raw))
    issues.push({ raw, selection: issueSelection(raw, level, null) });
  return issues;
}
export function readiness(
  level: Level,
  title: string,
  description: string,
  requiredFish: number,
  pending: boolean,
) {
  const issues = geometryIssues(level);
  const missingTitle = !title.trim();
  const textTooLong = utf8Bytes(title) > 128 || utf8Bytes(description) > 4096;
  const missingFish = Math.max(0, requiredFish - level.fish.length);
  return {
    issues,
    missingTitle,
    textTooLong,
    missingFish,
    pending,
    ready: !missingTitle && !textTooLong && !missingFish && !pending && !issues.length,
  };
}
export function describeIssue(raw: string, text: EditorText): string {
  const cases: [RegExp, Parameters<EditorText>[0]][] = [
    [/intersects|overlaps/i, 'issue_overlap'],
    [/center begins inside|collision/i, 'issue_fish_collision'],
    [/zero length|collinear|zero area/i, 'issue_flat'],
    [/thinner than two pixels/i, 'issue_thin'],
    [/outside.*bounds|outside.*field/i, 'issue_bounds'],
    [/at least three|vertex count|vertex limit/i, 'issue_vertices'],
    [/hole/i, 'issue_hole'],
    [/threshold/i, 'issue_threshold'],
    [/fish count/i, 'issue_fish_count'],
    [/quotas|quota exceeds|capacities/i, 'issue_bowl'],
    [/switch ID|gate control/i, 'issue_switch'],
    [/duration_seconds/i, 'issue_duration'],
    [/speed_pixels/i, 'issue_speed'],
    [/out of range/i, 'issue_range'],
    [/Select a shape/i, 'select_shape'],
    [/decomposed/i, 'issue_contour'],
    [/object count/i, 'issue_objects'],
    [/format|version/i, 'issue_version'],
  ];
  return text(cases.find(([pattern]) => pattern.test(raw))?.[1] ?? 'issue_unknown');
}
export function selectionCenter(level: Level, selection: Selection): Point {
  const polygon = shapeAt(level, selection);
  if (polygon) {
    const xs = polygon.outer.map((point) => point.x),
      ys = polygon.outer.map((point) => point.y);
    return {
      x: (Math.min(...xs) + Math.max(...xs)) / 2,
      y: (Math.min(...ys) + Math.max(...ys)) / 2,
    };
  }
  const fish = level.fish.find((item) => item.id === selection.id);
  return fish ? { x: fish.x, y: fish.y } : { x: 240 * 64, y: 280 * 64 };
}

export interface Bounds extends Point {
  width: number;
  height: number;
}
export function selectionBounds(level: Level, selection: Selection): Bounds {
  const shape = shapeAt(level, selection);
  if (!shape) {
    const fish = level.fish.find((item) => item.id === selection.id);
    return {
      x: fish?.x ?? FIELD_WIDTH / 2,
      y: fish?.y ?? FIELD_HEIGHT / 2,
      width: 2 * FISH_RADIUS,
      height: 2 * FISH_RADIUS,
    };
  }
  const xs = shape.outer.map((point) => point.x),
    ys = shape.outer.map((point) => point.y);
  const left = Math.min(...xs),
    top = Math.min(...ys),
    width = Math.max(...xs) - left,
    height = Math.max(...ys) - top;
  return { x: left + width / 2, y: top + height / 2, width, height };
}

// A different, unfinished part of a draft must not veto a free slot. Test
// inexpensive visible extents, and move the model just once after choosing.
export function nearestPlacement(level: Level, selection: Selection, center: Point): Level {
  const item = selectionBounds(level, selection);
  const rest = Object.keys(objectLabels).flatMap((kind) =>
    level[kind as Selection['kind']]
      .filter((other) => other.id !== selection.id)
      .map((other) => ({
        ...selectionBounds(level, { kind: kind as Selection['kind'], id: other.id }),
        kind,
      })),
  );
  const buffer =
    selection.kind === 'tools' &&
    (center.x < 0 || center.x > FIELD_WIDTH || center.y < 0 || center.y > FIELD_HEIGHT)
      ? DRAG_BUFFER
      : 0;
  const limit = (arg: number, extent: number, size: number) =>
    Math.max(size / 2 - buffer, Math.min(extent + buffer - size / 2, arg));
  const origin = {
    x: Math.round(limit(center.x, FIELD_WIDTH, item.width) - item.x),
    y: Math.round(limit(center.y, FIELD_HEIGHT, item.height) - item.y),
  };
  let best = origin,
    cost = Infinity;
  const test = (dx: number, dy: number) => {
    const x = item.x + dx,
      y = item.y + dy;
    if (
      x < item.width / 2 - buffer ||
      y < item.height / 2 - buffer ||
      x + item.width / 2 > FIELD_WIDTH + buffer ||
      y + item.height / 2 > FIELD_HEIGHT + buffer
    )
      return;
    const d = (x - center.x) ** 2 + (y - center.y) ** 2;
    if (d >= cost) return;
    let weight = d;
    for (const other of rest) {
      const ox = (item.width + other.width) / 2 - Math.abs(x - other.x);
      const oy = (item.height + other.height) / 2 - Math.abs(y - other.y);
      if (ox < -4 * 64 || oy < -4 * 64) continue;
      // Prefer a clear perimeter. If the entire field is covered in flow
      // zones, sharing one is better than obscuring a bowl or a switch.
      const overlap = ox > 0 && oy > 0;
      const soft = other.kind === 'directions' || selection.kind === 'directions';
      weight += overlap ? ((soft ? 850 : 2000) * 64) ** 2 + ox * oy : (42 * 64) ** 2;
      if (weight >= cost) return;
    }
    best = { x: dx, y: dy };
    cost = weight;
  };
  test(origin.x, origin.y);
  for (
    let radius = GRID;
    radius <= Math.max(FIELD_WIDTH, FIELD_HEIGHT) + 2 * buffer;
    radius += GRID
  ) {
    if (cost <= (radius - GRID) ** 2) break;
    for (let offset = -radius; offset <= radius; offset += GRID) {
      test(origin.x + radius, origin.y + offset);
      test(origin.x - radius, origin.y + offset);
      if (Math.abs(offset) < radius) {
        test(origin.x + offset, origin.y + radius);
        test(origin.x + offset, origin.y - radius);
      }
    }
  }
  return moveSelection(level, selection, best.x, best.y, false);
}

// Draft-wide checks govern saving. An unrelated, already reported problem
// must not freeze properties or gestures on a different object.
export function editIssue(previous: Level, next: Level, selection: Selection) {
  const problem = selection.kind === 'fish' ? null : polygonError(next, selection);
  if (problem) return problem;
  const raw = localValidation(next);
  if (!raw || raw !== localValidation(previous)) return raw;
  const where = issueSelection(raw, next, null);
  return where?.kind === selection.kind && where.id === selection.id ? raw : null;
}
