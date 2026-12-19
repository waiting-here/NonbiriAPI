import {
  containsPolygon,
  polygonsInteriorOverlap,
  translatePolygon,
} from '@shared/fatfish/engine/geometry';
import { fishFootprint } from '@shared/fatfish/engine/trig_helpers';
import {
  FISH_RADIUS,
  FIELD_WIDTH,
  FIELD_HEIGHT,
  type Level,
  type Point,
  type Polygon,
} from '@shared/fatfish/engine/types';
import { inField } from '@shared/fatfish/workspace';
import { blankLevel, moveSelection, shapeAt, snap, unit, type ObjectKind } from './draft';
import { addObject, withFish, limits } from './layoutObjects';
import { selectionBounds } from './editorState';

export interface Stamp {
  kind: ObjectKind;
  resourceKey?: string;
}
export interface DropMark {
  stamp: Stamp;
  point: Point;
}
export type PlacementIssue =
  'blocked_row' | 'placement_collision' | 'placement_outside' | 'issue_objects';
export interface Plan extends DropMark {
  fish: Point[];
  shape: Polygon | null;
  issue?: PlacementIssue;
}
export function fishCollision(level: Level, fish: Point): boolean {
  const body = { outer: fishFootprint(fish.x, fish.y), holes: [] };
  return (
    level.hazards.some((item) => polygonsInteriorOverlap(body, item.polygon)) ||
    level.solids.some((item) => polygonsInteriorOverlap(body, item.polygon)) ||
    level.gates.some(
      (item) => !item.initially_open && polygonsInteriorOverlap(body, item.polygon),
    ) ||
    level.tools.some(
      (item) =>
        item.placed &&
        polygonsInteriorOverlap(body, translatePolygon(item.polygon, item.x, item.y)),
    ) ||
    level.bowls.some((item) => containsPolygon(item.polygon, fish))
  );
}
export function fishPosition(position: Point, grid: boolean): Point {
  return {
    x: Math.max(FISH_RADIUS, Math.min(FIELD_WIDTH - FISH_RADIUS, snap(position.x, grid))),
    y: Math.max(FISH_RADIUS, Math.min(FIELD_HEIGHT - FISH_RADIUS, snap(position.y, grid))),
  };
}

export function planStamp(
  level: Level,
  mark: DropMark,
  grid: boolean,
  heading: number,
  count: number,
): Plan {
  const { point, stamp } = mark;
  const { kind } = stamp;
  const plan: Plan = { stamp, point, fish: [], shape: null };
  if (kind !== 'tools' && !inField(point)) plan.issue = 'placement_outside';
  if (level[kind].length >= limits[kind]) plan.issue = 'issue_objects';
  if (kind === 'fish') {
    const n = Math.min(Math.max(1, count), limits.fish - level.fish.length);
    const start = fishPosition(point, grid);
    const angle = (heading * Math.PI) / 2048;
    for (let i = 0; i < n; i++) {
      const offset = unit((i - (n - 1) / 2) * 32);
      const fish = {
        x: Math.round(start.x - offset * Math.sin(angle)),
        y: Math.round(start.y + offset * Math.cos(angle)),
      };
      plan.fish.push(fish);
      if (
        fish.x < FISH_RADIUS ||
        fish.y < FISH_RADIUS ||
        fish.x > FIELD_WIDTH - FISH_RADIUS ||
        fish.y > FIELD_HEIGHT - FISH_RADIUS ||
        fishCollision(level, fish)
      ) {
        plan.issue ??= n === 1 ? 'placement_collision' : 'blocked_row';
      }
    }
  } else {
    const example = addObject(blankLevel(), kind, stamp.resourceKey);
    const box = selectionBounds(example.level, example.selection);
    const fit = (p: number, span: number, size: number) =>
      kind === 'tools'
        ? snap(p, grid)
        : Math.max(size / 2, Math.min(span - size / 2, snap(p, grid)));
    plan.point = {
      x: fit(point.x, FIELD_WIDTH, box.width),
      y: fit(point.y, FIELD_HEIGHT, box.height),
    };
    plan.shape = translatePolygon(
      shapeAt(example.level, example.selection)!,
      plan.point.x - box.x,
      plan.point.y - box.y,
    );
  }
  return plan;
}

export function materialize(level: Level, plan: Plan, heading: number) {
  if (plan.issue || level[plan.stamp.kind].length >= limits[plan.stamp.kind]) return null;
  if (plan.stamp.kind === 'fish') {
    const result = withFish(level, plan.fish, heading);
    return result.selected ? { level: result.level, selection: result.selected } : null;
  }
  const addition = addObject(level, plan.stamp.kind, plan.stamp.resourceKey);
  const box = selectionBounds(addition.level, addition.selection);
  return {
    level: moveSelection(
      addition.level,
      addition.selection,
      plan.point.x - box.x,
      plan.point.y - box.y,
      false,
    ),
    selection: addition.selection,
  };
}
