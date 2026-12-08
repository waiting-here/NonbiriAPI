import type { Point, Run } from './run';

// Presentation samples the two most recent simulation poses. Collisions and input
// always use the live simulation, including on displays faster than 60 Hz.
const previous = new WeakMap<Point, Point>();
let previousAngle = 0;
function remember(p: Point) {
  const old = previous.get(p);
  if (old) {
    old.x = p.x;
    old.y = p.y;
  } else previous.set(p, { x: p.x, y: p.y });
}
export function rememberPose(run: Run) {
  remember(run.player);
  if (run.escort) remember(run.escort.boat);
  previousAngle = run.angle;
  for (const f of run.foes) remember(f);
  for (const s of run.shots) remember(s);
  for (const d of run.drops) remember(d);
  for (const c of run.cargo) remember(c);
}
export function pose(p: Point, alpha: number): Point {
  const old = previous.get(p);
  if (!old || alpha >= 1 || (old.x === p.x && old.y === p.y)) return p;
  return { x: old.x + (p.x - old.x) * alpha, y: old.y + (p.y - old.y) * alpha };
}
export const orbitAngle = (run: Run, alpha: number) =>
  previousAngle + (run.angle - previousAngle) * alpha;
