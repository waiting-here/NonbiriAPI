import { type EngineState, type Level, type Point, type Polygon } from './engine/types';
import { fishFootprint } from './engine/trig_helpers';
import { toolIcon, type FatFishArt } from './art';
import { artAnchor } from './artAnchor';
import { toolPosition } from './workspace';

const unit = 64;
const width = 480;
const height = 560;

export function drawableDraft(level: Level): Level {
  const point = (value: Point) => Number.isFinite(value.x) && Number.isFinite(value.y);
  const shape = (value: { polygon: Polygon }) =>
    value.polygon.outer.length >= 3 &&
    value.polygon.outer.every(point) &&
    value.polygon.holes.every((ring) => ring.length >= 3 && ring.every(point));
  return {
    ...level,
    fish: level.fish.filter((fish) => point(fish) && Number.isFinite(fish.heading)),
    tools: level.tools.filter((tool) => point(tool) && shape(tool)).sort((a, b) => a.id - b.id),
    solids: level.solids.filter(shape),
    hazards: level.hazards.filter(shape),
    bowls: level.bowls.filter(shape),
    gates: level.gates.filter(shape),
    switches: level.switches.filter(shape),
    directions: level.directions.filter(shape),
  };
}

function polygonPath(
  ctx: CanvasRenderingContext2D,
  polygon: Polygon,
  offsetX = 0,
  offsetY = 0,
): void {
  const ring = (points: Point[]) => {
    points.forEach((point, index) => {
      const x = (point.x + offsetX) / unit,
        y = (point.y + offsetY) / unit;
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
  };
  ctx.beginPath();
  ring(polygon.outer);
  polygon.holes.forEach(ring);
}
function shapeBounds(polygon: Polygon, offsetX = 0, offsetY = 0) {
  const xs = polygon.outer.map((point) => (point.x + offsetX) / unit);
  const ys = polygon.outer.map((point) => (point.y + offsetY) / unit);
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
}
function drawShape(
  ctx: CanvasRenderingContext2D,
  polygon: Polygon,
  fill: string,
  stroke: string,
  icon?: HTMLImageElement,
  offsetX = 0,
  offsetY = 0,
  minimumWidth = 52,
  minimumHeight = 52,
  rotation = 0,
): void {
  const box = shapeBounds(polygon, offsetX, offsetY);
  ctx.save();
  polygonPath(ctx, polygon, offsetX, offsetY);
  ctx.fillStyle = fill;
  ctx.fill('evenodd');
  if (icon && icon.naturalWidth > 0) {
    ctx.clip('evenodd');
    const scale = Math.max(
      box.width / icon.naturalWidth,
      box.height / icon.naturalHeight,
      Math.min(minimumWidth, minimumHeight) / Math.max(icon.naturalWidth, icon.naturalHeight),
    );
    ctx.translate(box.x + box.width / 2, box.y + box.height / 2);
    ctx.rotate(rotation);
    ctx.drawImage(
      icon,
      (-icon.naturalWidth * scale) / 2,
      (-icon.naturalHeight * scale) / 2,
      icon.naturalWidth * scale,
      icon.naturalHeight * scale,
    );
  }
  ctx.restore();
  polygonPath(ctx, polygon, offsetX, offsetY);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.3;
  ctx.stroke();
}

type OrientedBox = { x: number; y: number; width: number; height: number; angle: number };
const boxCache = new WeakMap<Polygon, Map<boolean, OrientedBox>>();
function orientedBox(polygon: Polygon, vertical: boolean): OrientedBox {
  const cached = boxCache.get(polygon)?.get(vertical);
  if (cached) return cached;
  let best = { angle: 0, x: 0, y: 0, width: Infinity, height: Infinity };
  for (let index = 0; index < polygon.outer.length; index++) {
    const a = polygon.outer[index],
      b = polygon.outer[(index + 1) % polygon.outer.length];
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const c = Math.cos(angle),
      s = Math.sin(angle);
    const xs = polygon.outer.map((p) => (p.x * c + p.y * s) / unit);
    const ys = polygon.outer.map((p) => (-p.x * s + p.y * c) / unit);
    const x = Math.min(...xs),
      y = Math.min(...ys);
    const w = Math.max(...xs) - x,
      h = Math.max(...ys) - y;
    if (w * h < best.width * best.height - 0.001) best = { angle, x, y, width: w, height: h };
  }
  const { x, y } = best;
  let { angle, width: w, height: h } = best;
  const cx = (x + w / 2) * Math.cos(angle) - (y + h / 2) * Math.sin(angle);
  const cy = (x + w / 2) * Math.sin(angle) + (y + h / 2) * Math.cos(angle);
  if (vertical ? w > h : h > w) {
    angle += Math.PI / 2;
    [w, h] = [h, w];
  }
  while (angle > Math.PI / 2) angle -= Math.PI;
  while (angle <= -Math.PI / 2) angle += Math.PI;
  const value = { x: cx, y: cy, width: w, height: h, angle };
  const entries = boxCache.get(polygon) ?? new Map<boolean, OrientedBox>();
  entries.set(vertical, value);
  boxCache.set(polygon, entries);
  return value;
}

function drawTool(
  ctx: CanvasRenderingContext2D,
  polygon: Polygon,
  position: Point,
  resourceKey: string,
  art: FatFishArt | null | undefined,
  selected: boolean,
) {
  const icon = art?.icons.get(toolIcon(resourceKey) ?? '');
  const grip = artAnchor(polygon, 'grip');
  const axis = shapeBounds(polygon);
  const box =
    resourceKey === 'cup'
      ? {
          x: axis.x + axis.width / 2,
          y: axis.y + axis.height / 2,
          width: axis.width,
          height: axis.height,
          angle: 0,
        }
      : orientedBox(polygon, resourceKey === 'memory');
  const meta: Record<string, [number, number, number, number, number, number]> = {
    barrier: [240, 140, 120, 82, 200, 82],
    memory: [160, 320, 77, 154, 106, 282],
    fan: [320, 140, 159, 64, 290, 101],
    light: [320, 140, 160, 64, 288, 101],
    cup: [160, 160, 80, 92, 106, 86],
  };
  ctx.save();
  polygonPath(ctx, polygon, position.x, position.y);
  ctx.fillStyle = '#8db7ba60';
  ctx.fill('evenodd');
  if (icon && meta[resourceKey]) {
    // Holes must stay visibly open even when the artwork spans their bounds.
    if (grip.patterned) ctx.clip('evenodd');
    const [iw, ih, ax, ay, pw, ph] = meta[resourceKey];
    const sx = box.width / pw,
      sy = box.height / ph;
    ctx.translate(position.x / unit + box.x, position.y / unit + box.y);
    ctx.rotate(box.angle);
    ctx.shadowColor = selected ? '#a2784145' : '#34556428';
    ctx.shadowBlur = selected ? 8 : 3;
    ctx.shadowOffsetY = selected ? 5 : 2;
    ctx.drawImage(icon, -ax * sx, -ay * sy, iw * sx, ih * sy);
  }
  ctx.restore();
  polygonPath(ctx, polygon, position.x, position.y);
  if (selected) {
    ctx.strokeStyle = '#fff7d9';
    ctx.lineWidth = 7;
    ctx.stroke();
  }
  ctx.strokeStyle = selected ? '#db8014' : '#2e5263a0';
  ctx.lineWidth = selected ? 3.5 : 1.5;
  ctx.stroke();
  ctx.save();
  // All movable pieces have the same brass grip regardless of their skin.
  const dx = position.x / unit + grip.x;
  const dy = position.y / unit + grip.y;
  const radius = Math.min(1, Math.max(0.48, grip.radius / 10));
  ctx.translate(dx, dy);
  ctx.scale(radius, radius);
  ctx.translate(-dx, -dy);
  ctx.beginPath();
  ctx.arc(dx, dy, 10, 0, 2 * Math.PI);
  ctx.fillStyle = selected ? '#ffe3a8' : '#ffd173';
  ctx.fill();
  ctx.lineWidth = 1.75;
  ctx.strokeStyle = '#775125';
  ctx.stroke();
  ctx.fillStyle = '#73411c';
  for (const x of [-2.5, 2.5])
    for (const y of [-2.5, 2.5]) {
      ctx.beginPath();
      ctx.arc(dx + x, dy + y, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  ctx.restore();
}
type Ctx = CanvasRenderingContext2D;
interface Piece {
  id: number;
  x: number;
  y: number;
}
export interface FishMotion {
  tick: number;
  fish: Map<number, { x: number; y: number; lastMoved: number; status: string; since: number }>;
}
export function newFishMotion(): FishMotion {
  return { tick: -1, fish: new Map() };
}
export interface SceneOptions {
  floor?: HTMLCanvasElement | null;
  preview?: Piece | null;
  reducedMotion?: boolean;
  motion?: FishMotion;
  trails?: ReadonlyMap<number, readonly Point[]>;
}

// A direction change turns fish once. A current keeps pushing, even at a
// closed gate. Give the two rules different markings without relying on color.
function drawFlow(
  ctx: Ctx,
  zone: Level['directions'][number],
  art: FatFishArt | null | undefined,
  tick: number,
) {
  const box = shapeBounds(zone.polygon);
  const stream = zone.mode === 'oneway';
  const anchor = artAnchor(zone.polygon);
  const cx = stream ? box.x + box.width / 2 : anchor.x,
    cy = stream ? box.y + box.height / 2 : anchor.y;
  const limit = Math.hypot(box.width, box.height) / 2;
  const angle = (zone.heading * Math.PI) / 2048;
  ctx.save();
  polygonPath(ctx, zone.polygon);
  ctx.fillStyle = stream ? '#8dd4df47' : '#94dfbf56';
  ctx.fill('evenodd');
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = stream ? '#4a9eab' : '#388472';
  if (!stream) ctx.setLineDash([7, 4]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.clip('evenodd');
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  if (stream) {
    ctx.lineWidth = 4.5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#248c9ab5';
    const offset = (tick % 120) * 0.4;
    ctx.beginPath();
    for (let y = -Math.ceil(limit / 40) * 40; y <= limit; y += 40) {
      for (let x = -Math.ceil(limit / 48) * 48 + offset; x <= limit + 8; x += 48) {
        ctx.moveTo(x - 6, y - 8);
        ctx.lineTo(x + 2, y);
        ctx.lineTo(x - 6, y + 8);
        ctx.moveTo(x + 3, y - 8);
        ctx.lineTo(x + 11, y);
        ctx.lineTo(x + 3, y + 8);
      }
    }
    ctx.stroke();
  } else {
    const size = Math.min(box.width, box.height, 92, anchor.radius * 2.25);
    const icon = art?.icons.get('rice-arrow');
    if (icon) ctx.drawImage(icon, -size * 0.625, -size * 0.625, size * 1.25, size * 1.25);
    else {
      ctx.scale(size / 60, size / 60);
      ctx.fillStyle = '#147561';
      ctx.beginPath();
      ctx.moveTo(-19, -5);
      ctx.lineTo(2, -5);
      ctx.lineTo(2, -15);
      ctx.lineTo(22, 0);
      ctx.lineTo(2, 15);
      ctx.lineTo(2, 5);
      ctx.lineTo(-19, 5);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
}

function danger(ctx: Ctx, polygon: Polygon, art?: FatFishArt | null) {
  const box = shapeBounds(polygon);
  const cx = box.x + box.width / 2,
    cy = box.y + box.height / 2;
  ctx.save();
  polygonPath(ctx, polygon);
  ctx.fillStyle = '#cf6558';
  ctx.fill('evenodd');
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#913f40';
  ctx.stroke();
  ctx.clip('evenodd');
  ctx.strokeStyle = '#f9a381ac';
  ctx.lineWidth = 6;
  ctx.beginPath();
  for (let x = box.x - box.height; x < box.x + box.width; x += 21) {
    ctx.moveTo(x, box.y + box.height);
    ctx.lineTo(x + box.height, box.y);
  }
  ctx.stroke();
  const icon = art?.icons.get('offline-pool');
  const size = Math.min(box.width, box.height * 1.24, 102);
  if (icon && !polygon.holes.length) {
    const h = (size * icon.naturalHeight) / icon.naturalWidth;
    ctx.drawImage(icon, cx - size / 2, cy - h / 2, size, h);
  }
  ctx.restore();
}

function badge(
  ctx: Ctx,
  label: string,
  x: number,
  y: number,
  color: string,
  font = 16,
  maxWidth = 125,
) {
  ctx.save();
  ctx.font = 'bold ' + font + 'px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const w = Math.min(maxWidth, Math.max(font + 6, ctx.measureText(label).width + 13));
  const h = font + 7;
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = '#fffef0';
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.fillText(label, x, y + 0.3, w - 8);
  ctx.restore();
}

function bowl(
  ctx: Ctx,
  item: Level['bowls'][number],
  index: number,
  count: number,
  many: boolean,
  art?: FatFishArt | null,
  label?: (required: number, capacity: number) => string,
) {
  const full = count >= item.capacity;
  const box = shapeBounds(item.polygon);
  const { x, y, radius, patterned } = artAnchor(item.polygon);
  const icon = art?.icons.get(full ? 'rice-goal-full' : 'rice-goal');
  ctx.save();
  polygonPath(ctx, item.polygon);
  ctx.fillStyle = full ? '#8eafac40' : '#ffde894c';
  ctx.fill('evenodd');
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = full ? '#629493' : '#b48944';
  ctx.setLineDash([5, 4]);
  ctx.stroke();
  // Keep the illustration's aspect ratio, even in a long rectangular goal.
  if (icon) {
    const scale = Math.min(
      box.width / 122,
      box.height / 98,
      0.73,
      patterned ? radius / 68 : Infinity,
    );
    if (patterned) ctx.clip('evenodd');
    ctx.drawImage(icon, x - 100 * scale, y - 123 * scale, 200 * scale, 180 * scale);
  }
  ctx.restore();
  const identity = many ? String.fromCharCode(65 + index) + ' ' : '';
  const wording = label
    ? label(item.required, item.capacity)
    : identity + count + '/' + item.capacity;
  badge(
    ctx,
    wording,
    x,
    box.y + box.height + 7,
    count < item.required ? '#905326' : full ? '#516772' : '#116d64',
    label ? 13 : 16,
  );
}

function gate(ctx: Ctx, item: Level['gates'][number], state?: EngineState | null) {
  const current = state?.gates.find((e) => e.id === item.id);
  const open = current?.open ?? item.initially_open;
  const box = shapeBounds(item.polygon);
  ctx.save();
  polygonPath(ctx, item.polygon);
  ctx.fillStyle = open ? '#7bd1a333' : '#2b516a';
  ctx.fill('evenodd');
  ctx.strokeStyle = open ? '#2c8965' : '#162e4b';
  ctx.lineWidth = 2;
  if (open) ctx.setLineDash([6, 5]);
  ctx.stroke();
  if (!open) {
    ctx.clip('evenodd');
    ctx.lineWidth = 8;
    ctx.strokeStyle = '#f6c275';
    ctx.beginPath();
    for (let x = box.x - box.height; x < box.x + box.width; x += 25) {
      ctx.moveTo(x, box.y + box.height);
      ctx.lineTo(x + box.height, box.y);
    }
    ctx.stroke();
  }
  ctx.restore();
  const { x: centerX, y: centerY } = artAnchor(item.polygon);
  if (Math.max(box.width, box.height) > 44)
    badge(
      ctx,
      open ? (current?.pending ? '…' : '✓') : '×',
      centerX,
      centerY,
      open ? '#207058' : '#26394f',
      17,
    );
}

function switchPad(
  ctx: Ctx,
  item: Level['switches'][number],
  active: boolean,
  art?: FatFishArt | null,
) {
  const box = shapeBounds(item.polygon);
  const { x, y, radius, patterned } = artAnchor(item.polygon);
  ctx.save();
  polygonPath(ctx, item.polygon);
  ctx.fillStyle = active ? '#8de1abcc' : '#ffdf719e';
  ctx.fill('evenodd');
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = active ? '#2b855e' : '#ab782a';
  if (item.mode === 'hold') ctx.setLineDash([4, 3]);
  ctx.stroke();
  const icon = art?.icons.get(active ? 'switch-on' : 'switch-off');
  if (icon) {
    const size = Math.min(box.width, box.height, 82, patterned ? radius * 2 : Infinity);
    ctx.clip('evenodd');
    ctx.drawImage(icon, x - 0.72 * size, y - 0.72 * size, 1.44 * size, 1.44 * size);
  }
  ctx.restore();
  if (item.mode === 'hold') {
    const mark = artAnchor(item.polygon, 'corner');
    badge(
      ctx,
      active ? '✓' : 'Ⅱ',
      patterned ? mark.x : box.x + box.width - 4,
      patterned ? mark.y : box.y + 4,
      active ? '#207058' : '#895427',
      13,
    );
  }
}

function drawShoal(
  ctx: Ctx,
  level: Level,
  state: EngineState | null | undefined,
  art: FatFishArt | null | undefined,
  opts: SceneOptions,
) {
  const { motion, reducedMotion, trails } = opts;
  const tick = state?.tick ?? 0;
  const atlas = art?.atlas;
  const reset = motion && (tick < motion.tick || tick - motion.tick > 60 || !state);
  if (reset) motion.fish.clear();
  const elapsed = (tick * 1000) / 60;
  const events: Array<() => void> = [];
  if (trails) {
    ctx.save();
    ctx.lineWidth = 3.2;
    ctx.setLineDash([4, 5]);
    ctx.lineCap = 'round';
    for (const [id, points] of trails) {
      ctx.beginPath();
      ctx.strokeStyle = ['#277eccae', '#d18532b3', '#337d6ea3'][id % 3];
      points.forEach((p, i) => {
        if (i) ctx.lineTo(p.x / unit, p.y / unit);
        else ctx.moveTo(p.x / unit, p.y / unit);
      });
      ctx.stroke();
    }
    ctx.restore();
  }
  const occupied = new Map<string, number>();
  const roster = state?.fish ?? level.fish;
  for (const [index, fish] of roster.entries()) {
    const live = state?.fish[index];
    const status = live?.status ?? 'walking';
    const finished = status !== 'walking';
    const x = fish.x / unit,
      y = fish.y / unit;
    let mark = motion?.fish.get(fish.id);
    if (!mark && motion) {
      mark = { x, y, status, since: finished ? tick - 120 : tick, lastMoved: tick };
      motion.fish.set(fish.id, mark);
    }
    if (mark) {
      if (mark.status !== status) {
        mark.status = status;
        mark.since = tick;
      }
      if (mark.x !== x || mark.y !== y) {
        mark.x = x;
        mark.y = y;
        mark.lastMoved = tick;
      }
    }
    const age = mark ? tick - mark.since : 0;
    if (finished && age > 75) continue;
    const key = Math.round(x) + '/' + Math.round(y) + '/' + status;
    const stack = (occupied.get(key) ?? 0) + 1;
    occupied.set(key, stack);
    if (stack > 1) continue;
    const heading = ((fish.heading + 512) % 4096) >> 10;
    const stopped = !!state && !!mark && tick - mark.lastMoved > 7;
    const animationName =
      status === 'fed'
        ? 'eat'
        : status === 'lost' || stopped || state?.terminal
          ? 'idle'
          : ['walk-right', 'walk-down', 'walk-left', 'walk-up'][heading];
    const animation = atlas?.animations[animationName];
    let frameID: string | undefined;
    if (animation?.frames.length && animation.frames.length === animation.durationsMs.length) {
      const duration = animation.durationsMs.reduce((sum, value) => sum + value, 0);
      const speed = stopped ? 1 : Math.min(1.6, Math.max(0.65, level.speed_pixels_per_second / 72));
      const position = finished ? (age * 1000) / 60 : elapsed * speed + (state ? fish.id * 73 : 0);
      let cursor = duration > 0 && !reducedMotion ? position % duration : 0;
      for (let i = 0; i < animation.frames.length; i++) {
        cursor -= animation.durationsMs[i];
        if (cursor < 0) {
          frameID = animation.frames[i];
          break;
        }
      }
    }
    const frame = frameID ? atlas?.frames[frameID] : undefined;
    const sprite = frame ? art?.sources[frame.source] : undefined;
    ctx.save();
    ctx.translate(x, y);
    if (finished)
      ctx.globalAlpha =
        (status === 'lost' ? 0.63 : 1) * (reducedMotion ? 1 : Math.min(1, (76 - age) / 22));
    ctx.fillStyle = '#254d5650';
    ctx.beginPath();
    ctx.ellipse(0, 1, 11, 5, 0, 0, Math.PI * 2);
    ctx.fill();
    // The ground mark indicates the actual contact point, independently of
    // a sprite's head, tail, and outfit.
    if (!finished) {
      ctx.strokeStyle = '#19577b90';
      ctx.lineWidth = 1;
      polygonPath(ctx, { outer: fishFootprint(0, 0), holes: [] });
      ctx.stroke();
    }
    if (frame && sprite && frame.referenceHeight > 0) {
      const scale =
        ((atlas?.defaultDisplayHeight ?? 48) *
          Math.min(1, Math.max(0.76, 1.08 - roster.length * 0.022))) /
        frame.referenceHeight;
      const [sx, sy, sw, sh] = frame.rect;
      if (!reducedMotion && live?.turn_dir) ctx.rotate(live.turn_dir * 0.095);
      ctx.drawImage(
        sprite,
        sx,
        sy,
        sw,
        sh,
        -frame.pivot[0] * scale,
        -frame.pivot[1] * scale,
        sw * scale,
        sh * scale,
      );
    } else {
      ctx.rotate((fish.heading * Math.PI) / 2048);
      ctx.fillStyle = '#426f9b';
      ctx.beginPath();
      ctx.ellipse(0, 0, 8, 5.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-6, 0);
      ctx.lineTo(-13, -5);
      ctx.lineTo(-13, 5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f8faf6';
      ctx.beginPath();
      ctx.arc(3, -2, 1.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    if (!finished && live?.turn_dir) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((fish.heading * Math.PI) / 2048);
      ctx.beginPath();
      ctx.arc(0, 0, 12, -0.6, 0.6);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#187790';
      ctx.stroke();
      ctx.restore();
    }
    if (finished && age <= 60) {
      events.push(() => {
        const rise = reducedMotion ? 0 : Math.min(age * 0.48, 22);
        ctx.save();
        ctx.globalAlpha = reducedMotion ? 1 : Math.min(1, (61 - age) / 14);
        const bubble = art?.icons.get('offline-bubble');
        if (status === 'lost' && bubble) ctx.drawImage(bubble, x - 19, y - 60 - rise, 38, 38);
        else
          badge(
            ctx,
            status === 'lost' ? '−1' : '+' + (occupied.get(key) ?? 1),
            x,
            y - 43 - rise,
            status === 'lost' ? '#b84336' : '#16704a',
          );
        ctx.restore();
      });
    } else if (!finished) {
      events.push(() => {
        const size = occupied.get(key) ?? 1;
        if (size > 1) badge(ctx, '×' + size, x + 10, y - 26, '#245b91', 13);
      });
    }
  }
  if (motion) motion.tick = tick;
  for (const draw of events) draw();
}

export function drawFishFloor(ctx: Ctx, art?: FatFishArt | null) {
  ctx.clearRect(-128, -128, 736, 816);
  ctx.fillStyle = '#dae7df';
  ctx.fillRect(-128, -128, 736, 816);
  const floor = art?.icons.get('floor-tile');
  if (floor) {
    ctx.save();
    ctx.globalAlpha = 0.4;
    for (let y = -128; y < 688; y += 160)
      for (let x = -128; x < 608; x += 160) {
        ctx.drawImage(floor, x, y, 160, 160);
      }
    ctx.restore();
  }
  ctx.save();
  const field = art?.icons.get('floor-portrait');
  if (field) {
    // The artwork's inner floor is 386 by 506 at (22, 20). Align that
    // floor with the simulated field while leaving its rim on the bench.
    ctx.drawImage(
      field,
      (-22 * width) / 386,
      (-20 * height) / 506,
      (430 * width) / 386,
      (553 * height) / 506,
    );
  } else {
    ctx.shadowColor = '#45697430';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 5;
    ctx.beginPath();
    ctx.roundRect(0, 0, width, height, 18);
    ctx.fillStyle = '#f6f4e8';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#71979a';
    ctx.stroke();
  }
  ctx.restore();
}

export function drawFatFishScene(
  ctx: CanvasRenderingContext2D,
  level: Level,
  state?: EngineState | null,
  art?: FatFishArt | null,
  selectedTool?: number | null,
  bowlLabel?: (required: number, capacity: number) => string,
  opts: SceneOptions = {},
): void {
  if (opts.floor) ctx.drawImage(opts.floor, -128, -128, 736, 816);
  else drawFishFloor(ctx, art);
  const tick = opts.reducedMotion ? 0 : (state?.tick ?? 0);
  for (const zone of level.directions) drawFlow(ctx, zone, art, tick);
  level.solids.forEach((item) => {
    const box = shapeBounds(item.polygon);
    const icon =
      box.width > box.height * 1.4
        ? 'server-wall'
        : box.height > box.width * 1.4
          ? 'server-rack'
          : 'router-wedge';
    drawShape(ctx, item.polygon, '#5e829955', '#345c75', art?.icons.get(icon), 0, 0, 42, 42);
  });

  for (const item of level.hazards) danger(ctx, item.polygon, art);
  level.bowls.forEach((item, i) =>
    bowl(
      ctx,
      item,
      i,
      state?.bowls.find((b) => b.id === item.id)?.count ?? 0,
      level.bowls.length > 1,
      art,
      bowlLabel,
    ),
  );
  for (const item of level.switches)
    switchPad(ctx, item, !!state?.switches.find((s) => s.id === item.id)?.active, art);
  for (const g of level.gates) gate(ctx, g, state);
  drawShoal(ctx, level, state, art, opts);
  // Pieces share the field coordinate system and remain at their actual
  // bench positions. Paint the selected piece last, matching hit-test order.
  [...level.tools.entries()]
    .sort((a, b) => Number(a[1].id === selectedTool) - Number(b[1].id === selectedTool))
    .forEach(([index, item]) => {
      const current = state?.tools.find((entry) => entry.id === item.id);
      const position =
        opts.preview?.id === item.id ? opts.preview : toolPosition(item, index, current);
      drawTool(ctx, item.polygon, position, item.resource_key, art, item.id === selectedTool);
    });
}
