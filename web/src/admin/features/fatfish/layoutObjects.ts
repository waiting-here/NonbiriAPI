import { type Level, type Point, type Polygon } from '@shared/fatfish/engine/types';
import { laidOutLevel } from '@shared/fatfish/workspace';
import {
  cloneLevel,
  nextID,
  rect,
  toolPolygon,
  unit,
  type ObjectKind,
  type Selection,
} from './draft';
import { nearestPlacement, selectionCenter } from './editorState';

export function addObject(
  level: Level,
  kind: ObjectKind,
  resourceKey = 'barrier',
): { level: Level; selection: Selection } {
  const copy = cloneLevel(level),
    id = nextID(copy);
  const polygon: Polygon =
    kind === 'tools' ? toolPolygon(resourceKey) : rect(unit(240), unit(280), unit(48), unit(40));
  switch (kind) {
    case 'fish':
      copy.fish.push({ id, x: unit(100), y: unit(440), heading: 0 });
      break;
    case 'tools':
      copy.tools.push({
        id,
        polygon,
        resource_key: resourceKey,
        placed: true,
        x: unit(240),
        y: unit(280),
      });
      break;
    case 'solids':
      copy.solids.push({ id, polygon });
      break;
    case 'hazards':
      copy.hazards.push({ id, polygon });
      break;
    case 'bowls':
      copy.bowls.push({ id, polygon, required: 0, capacity: Math.max(1, copy.fish.length) });
      break;
    case 'switches':
      copy.switches.push({ id, polygon, mode: 'latch' });
      break;
    case 'gates':
      copy.gates.push({ id, polygon, mode: 'any', initially_open: false, switch_ids: [] });
      break;
    case 'directions':
      copy.directions.push({ id, polygon, mode: 'entry', heading: 0 });
      break;
  }
  if (kind === 'fish') adjustCapacity(copy, level.fish.length);
  return { level: laidOutLevel(copy), selection: { kind, id } };
}
export function removeObject(level: Level, selection: Selection): Level {
  const copy = cloneLevel(level);
  switch (selection.kind) {
    case 'fish':
      copy.fish = copy.fish.filter((item) => item.id !== selection.id);
      break;
    case 'tools':
      copy.tools = copy.tools.filter((item) => item.id !== selection.id);
      break;
    case 'solids':
      copy.solids = copy.solids.filter((item) => item.id !== selection.id);
      break;
    case 'hazards':
      copy.hazards = copy.hazards.filter((item) => item.id !== selection.id);
      break;
    case 'bowls':
      copy.bowls = copy.bowls.filter((item) => item.id !== selection.id);
      break;
    case 'switches':
      copy.switches = copy.switches.filter((item) => item.id !== selection.id);
      copy.gates.forEach((gate) => {
        gate.switch_ids = gate.switch_ids.filter((id) => id !== selection.id);
      });
      break;
    case 'gates':
      copy.gates = copy.gates.filter((item) => item.id !== selection.id);
      break;
    case 'directions':
      copy.directions = copy.directions.filter((item) => item.id !== selection.id);
      break;
  }
  if (selection.kind === 'fish') adjustCapacity(copy, level.fish.length);
  return copy;
}
export const limits: Record<ObjectKind, number> = {
  fish: 40,
  tools: 24,
  solids: 24,
  hazards: 24,
  bowls: 8,
  switches: 16,
  gates: 16,
  directions: 24,
};
export const objectKinds: ObjectKind[] = [
  'fish',
  'solids',
  'hazards',
  'bowls',
  'switches',
  'gates',
  'directions',
];

// Keep the default single bowl usable. Respect smaller intentional caps and
// independent bowls. Only reduce explicit targets that now exceed the roster.
function adjustCapacity(copy: Level, before: number) {
  const count = copy.fish.length;
  if (!count) return;
  for (const bowl of copy.bowls) {
    if (copy.bowls.length === 1 && bowl.capacity === before) bowl.capacity = count;
    else bowl.capacity = Math.min(count, bowl.capacity);
    bowl.required = Math.min(count, bowl.required);
  }
  copy.thresholds = copy.thresholds.map((limit) => Math.min(limit, count)) as Level['thresholds'];
}

export function withFish(level: Level, points: Point[], heading: number) {
  const copy = cloneLevel(level);
  let selected: Selection | null = null;
  for (const point of points) {
    if (copy.fish.length >= limits.fish) break;
    const id = nextID(copy);
    copy.fish.push({ id, x: point.x, y: point.y, heading });
    selected = { kind: 'fish', id };
  }
  adjustCapacity(copy, level.fish.length);
  return { level: copy, selected };
}

function copyByID<T extends { id: number }>(items: T[], from: number, id: number) {
  const source = items.find((item) => item.id === from);
  if (!source) return false;
  items.push({ ...structuredClone(source), id });
  return true;
}

export function duplicate(level: Level, source: Selection) {
  const { kind } = source;
  if (level[kind].length >= limits[kind]) return null;
  const copy = cloneLevel(level);
  const id = nextID(copy);
  if (!copyByID<Level[ObjectKind][number]>(copy[kind], source.id, id)) return null;
  const selection = { kind, id };
  if (kind === 'fish') adjustCapacity(copy, level.fish.length);
  return { level: nearestPlacement(copy, selection, selectionCenter(level, source)), selection };
}
