import type { Arm, Breeze, LunarLayer, LunarRig, Point } from './types';
import { clamp, ramp, tau } from './performance';
import { invitationWeights, type Invitation } from './invitation-rig';

function project(x: number, y: number, a: Point, b: Point) {
  const u = b[0] - a[0],
    v = b[1] - a[1];
  return ((x - a[0]) * u + (y - a[1]) * v) / Math.max(1, u * u + v * v);
}
function squared(x: number, y: number, a: Point, b: Point) {
  const pos = clamp(project(x, y, a, b));
  const dx = x - a[0] - (b[0] - a[0]) * pos,
    dy = y - a[1] - (b[1] - a[1]) * pos;
  return dx * dx + dy * dy;
}
function distance(x: number, y: number, a: Point, b: Point) {
  return Math.sqrt(squared(x, y, a, b));
}

// Most vertices lie far outside a particular finger, cuff or hair strand.
// Skip the segment walk there when preparing the mesh on the main thread.
function region(points: Point[], padding = 0) {
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const left = Math.min(...xs) - padding,
    right = Math.max(...xs) + padding;
  const top = Math.min(...ys) - padding,
    bottom = Math.max(...ys) + padding;
  return (x: number, y: number) => x >= left && x <= right && y >= top && y <= bottom;
}

/** Positive inside. Don't propagate a free strand's deformation across its seam. */
function edge(x: number, y: number, path: Point[]) {
  let nearest = Infinity,
    inside = false;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    const a = path[j],
      b = path[i];
    nearest = Math.min(nearest, squared(x, y, a, b));
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0])
      inside = !inside;
  }
  return inside ? Math.sqrt(nearest) : -Math.sqrt(nearest);
}

export function fabric(x: number, y: number, breeze: Breeze, unit: number, mask = 1) {
  const progress = clamp(project(x, y, breeze.root, breeze.tip));
  const lag = progress * 0.87 + (breeze.delay ?? 0);
  let gain = ramp(0, 1, progress) * mask;
  for (const seam of breeze.seams ?? []) {
    for (let i = 1; i < seam.length; i++) {
      gain *= ramp(4 * unit, 42 * unit, distance(x, y, seam[i - 1], seam[i]));
    }
  }
  return [breeze.swing[0] * gain, breeze.swing[1] * gain, lag, tau / (breeze.period ?? 6)] as const;
}

function binding(x: number, y: number, arm: Arm, split: boolean, forearm: boolean) {
  const { shoulder, elbow, wrist, palm, radius } = arm;
  const grip = arm.grip ? ramp(-radius * 1.34, 0, edge(x, y, arm.grip)) : 0;
  // A hand gripping a bell is one rigid object. The wrist field softens only
  // above the palm. Cut-out forearms inherit the same elbow as their sleeve.
  const length = project(x, y, elbow, wrist);
  const cuff = split && !forearm ? 1 - ramp(0.54, 1.09, length) : 1;
  const hand =
    cuff * Math.max(grip, 1 - ramp(radius * 0.87, radius * 2.14, distance(x, y, wrist, palm)));
  // Keep the painted cuff under its cut-out. Past the first half of the
  // sleeve, the moving arm reveals the clean fabric of the dress beneath it.
  const lower = forearm
    ? 1
    : cuff * (1 - ramp(radius * 0.82, radius * 2.28, distance(x, y, elbow, wrist)));
  const upper = forearm
    ? 0
    : 1 - ramp(radius * 0.93, radius * 2.18, distance(x, y, shoulder, elbow));
  const lowBlend = ramp(0.04, 0.92, length);
  const highBlend = ramp(-0.05, 0.93, project(x, y, shoulder, elbow));
  const palmWeight = hand + (1 - hand) * lower * lowBlend;
  const elbowWeight = (1 - hand) * (lower * (1 - lowBlend) + (1 - lower) * upper * highBlend);
  if (arm.fold && forearm) {
    // Where the forearm doubles back, its wrist and the upper arm can be
    // neighbours on the canvas. On the shoulder side of the crease, taper
    // to the skin at the top of the cut instead of following the hand.
    const [a, b] = arm.fold;
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    const side = ((x - a[0]) * dy - (y - a[1]) * dx) / Math.hypot(dx, dy);
    const upperSide = ramp(-radius * 0.5, radius * 0.19, side);
    const hinge = ramp(0.46, 0.98, project(x, y, shoulder, elbow));
    return [
      elbowWeight * (1 - upperSide) + hinge * upperSide,
      palmWeight * (1 - upperSide),
    ] as const;
  }
  return [elbowWeight, palmWeight] as const;
}

const rest = [0, 0] as const;
function armField(arm: Arm | undefined, split: boolean, forearm: boolean) {
  // A full cut reveals a clean plate. The joint must never move the plate as well.
  if (!arm || (arm.fold && split && !forearm)) return () => rest;
  const box = region(
    [arm.shoulder, arm.elbow, arm.wrist, arm.palm, ...(arm.grip ?? [])],
    2.28 * arm.radius,
  );
  return (x: number, y: number) =>
    forearm || box(x, y) ? binding(x, y, arm, split, forearm) : rest;
}

export const stride = 14;
export function bindMesh(rig: LunarRig, layer: LunarLayer, invitation?: Invitation) {
  const width = invitation ? stride + 3 : stride;
  const [x0, y0, w, h] = layer.rect;
  const unit = rig.actor[1] / 1536;
  const body = !layer.parent || layer.parent === 'body';
  const forearm = layer.parent === 'forearm';
  const otherForearm = layer.parent === 'otherForearm';
  const isolated = rig.layers?.some((item) => item.parent === 'forearm') ?? false;
  const otherIsolated = rig.layers?.some((item) => item.parent === 'otherForearm') ?? false;
  const leading = armField(body || forearm ? rig.hand : undefined, isolated, forearm);
  const following = armField(
    body || otherForearm ? rig.otherHand : undefined,
    otherIsolated,
    otherForearm,
  );
  const torso =
    body && rig.torso
      ? { ...rig.torso, near: region(rig.torso.polygon, rig.torso.feather) }
      : undefined;
  const pins = body
    ? (rig.pins?.map((path) => ({ path, near: region(path, 48 * unit) })) ?? [])
    : [];
  const hems =
    layer.name === 'hero'
      ? (rig.hems?.map((hem) => ({
          hem,
          near: region(hem.polygon),
          feather: Math.max(42 * unit, 2.82 * Math.hypot(...hem.swing)),
        })) ?? [])
      : [];
  const step =
    body || forearm || otherForearm || layer.cloth
      ? Math.max(unit * 9, w / 220, h / 220)
      : Infinity;
  const cols = Math.max(1, Math.ceil(w / step));
  const rows = Math.max(1, Math.ceil(h / step));
  const vertices = new Float32Array((cols + 1) * (rows + 1) * width);
  const indices = new Uint16Array(cols * rows * 6);
  const [sx, sy] = rig.shoulders[0],
    [ex, ey] = rig.shoulders[1];
  const [cx, cy] = rig.waist;
  const [nx, ny] = rig.neck;
  const span = Math.max(32, rig.eyes[1][2][0] - rig.eyes[0][0][0]);
  const centre = (rig.eyes[0][0][0] + rig.eyes[1][2][0]) / 2;
  const baseY = (sy + ey) / 2;
  const midX = (sx + ex) / 2;
  const half = Math.max(span, Math.abs(ex - sx) * 0.58);
  let i = 0,
    triangle = 0;
  for (let row = 0; row <= rows; row++)
    for (let col = 0; col <= cols; col++) {
      const x = x0 + (w * col) / cols,
        y = y0 + (h * row) / rows;
      vertices[i] = x;
      vertices[i + 1] = y;
      let influence = 1;
      if (body || forearm || otherForearm) {
        for (const { path, near } of pins)
          if (near(x, y)) influence *= ramp(0, 48 * unit, -edge(x, y, path));
        const primary = leading(x, y);
        const secondary = following(x, y);
        const spare = Math.max(0, 1 - primary[0] - primary[1]);
        // A bent arm can sit just behind the figure. Return the overlap to
        // the shoulder and rib cage, keeping the normal breathing motion.
        const unbound = spare * Math.max(0, 1 - secondary[0] - secondary[1]);
        const weight =
          unbound < 1 && torso?.near(x, y)
            ? influence * ramp(4 * unit, torso.feather, -edge(x, y, torso.polygon))
            : influence;
        vertices[i + 6] = primary[0] * weight;
        vertices[i + 7] = primary[1] * weight;
        vertices[i + 8] = secondary[0] * spare * weight;
        vertices[i + 9] = secondary[1] * spare * weight;
        influence = influence - weight + weight * unbound;
        const neckY = (y - ny) / span;
        const local = clamp((y - baseY) / Math.max(span * 0.7, cy - baseY));
        const centreX = (1 - local) * midX + local * cx;
        const headX = centre + (nx - centre) * ramp(-0.35, 0.55, neckY);
        const head =
          (1 - ramp(-0.09, 0.49, neckY)) * (1 - ramp(1.14, 2.31, Math.abs(x - headX) / span));
        const shoulder =
          (1 - ramp(0.12, 1, local)) * (1 - ramp(0.88, 2.25, Math.abs(x - centreX) / half));
        vertices[i + 2] = head * influence;
        vertices[i + 3] = (1 - head) * shoulder * influence;
        const spread = (x - centreX) / half;
        const chest =
          ramp(0, 0.38, local) *
          (1 - ramp(0.45, 1, local)) *
          (1 - ramp(0.45, 1.3, Math.abs(spread)));
        vertices[i + 4] = chest * influence;
        vertices[i + 5] = spread;
      }
      if (layer.cloth) vertices.set(fabric(x, y, layer.cloth, unit), i + 10);
      else
        for (const { hem, near, feather } of hems) {
          if (!near(x, y)) continue;
          const inside = edge(x, y, hem.polygon);
          if (inside <= 0) continue;
          vertices.set(fabric(x, y, hem, unit, ramp(0, feather, inside) * influence), i + 10);
          break;
        }
      if (invitation && layer.name === 'hero') invitationWeights(vertices, i, invitation);
      if (invitation === 'bell-call' && forearm) {
        vertices[i + 6] = 0;
        vertices[i + 7] = 1;
      }
      i += width;
      if (col < cols && row < rows) {
        const first = row * (cols + 1) + col,
          below = first + cols + 1;
        indices.set([first, first + 1, below, below, first + 1, below + 1], triangle);
        triangle += 6;
      }
    }
  return { vertices, indices, stride: width };
}
