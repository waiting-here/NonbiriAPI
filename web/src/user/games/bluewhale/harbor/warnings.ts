import { cellCenter, cellSize, inkColumns } from './ink';
import { clamp } from './content';
import type { Hazard } from './attacks';
import type { Run } from './run';
import type { CueKind } from './marks';

const cueLabels: Record<CueKind, string> = {
  fin: '落点',
  chain: '松链',
  basket: '货篮',
  crate: '拆箱',
  flag: '收旗',
  pump: '排水',
  rod: '引雷',
};
function landmark(ctx: CanvasRenderingContext2D, x: number, y: number, kind: CueKind) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = '#b2ffe3';
  ctx.fillStyle = '#103d47';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, -11);
  ctx.lineTo(10, 0);
  ctx.lineTo(0, 11);
  ctx.lineTo(-10, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.font = 'bold 12px system-ui';
  ctx.textAlign = 'center';
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#132638';
  ctx.fillStyle = '#dbfff1';
  ctx.strokeText(cueLabels[kind], 0, -15);
  ctx.fillText(cueLabels[kind], 0, -15);
  ctx.restore();
}
type Encounter = Pick<Run, 'hazards' | 'inkPools'> & {
  lightInk: Iterable<number>;
  darkInk: Iterable<number>;
};

function drawInkTrail(
  ctx: CanvasRenderingContext2D,
  cells: Iterable<number>,
  color: string,
  visible?: (p: { x: number; y: number }) => boolean,
) {
  const ink = cells instanceof Set ? cells : new Set(cells);
  ctx.strokeStyle = color;
  ctx.lineWidth = cellSize;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const cell of ink) {
    const at = cellCenter(cell);
    if (visible && !visible(at)) continue;
    const col = cell % inkColumns;
    const connect = (dx: number, dy: number) => {
      ctx.moveTo(at.x, at.y);
      ctx.lineTo(at.x + dx, at.y + dy);
    };
    // A round cap paints isolated drops. Join touching drops once per edge.
    connect(0.01, 0);
    const right = col + 1 < inkColumns && ink.has(cell + 1);
    const down = ink.has(cell + inkColumns);
    if (right) connect(cellSize, 0);
    if (down) connect(0, cellSize);
    if (!down && !right && col + 1 < inkColumns && ink.has(cell + inkColumns + 1))
      connect(cellSize, cellSize);
    if (!down && col > 0 && !ink.has(cell - 1) && ink.has(cell + inkColumns - 1))
      connect(-cellSize, cellSize);
  }
  ctx.stroke();
}

// Old impacts can fade under the ink. New warnings must stay readable over both kinds of ink.
export function drawAttackField(
  ctx: CanvasRenderingContext2D,
  run: Encounter,
  visible?: (p: { x: number; y: number }) => boolean,
) {
  for (const h of run.hazards) if (h.fired) drawWarning(ctx, h);
  ctx.save();
  drawInkTrail(ctx, run.lightInk, '#e5b6ffd4', visible);
  drawInkTrail(ctx, run.darkInk, '#5f287fdf', visible);
  for (const pool of run.inkPools) {
    ctx.lineWidth = 2 * pool.radius;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#5f287fdf';
    ctx.beginPath();
    ctx.moveTo(pool.from.x, pool.from.y);
    ctx.lineTo(pool.to.x + 0.01, pool.to.y);
    ctx.stroke();
    ctx.fillStyle = '#793b99c0';
    ctx.beginPath();
    ctx.arc(pool.from.x, pool.from.y, pool.radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  for (const h of run.hazards) if (!h.fired) drawWarning(ctx, h);
  ctx.save();
  for (const h of run.hazards) {
    const c = h.cue;
    if (!c || h.fired || h.delay > h.warning) continue;
    if (c.ghosts) {
      ctx.strokeStyle = '#c8e8e6a8';
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 5]);
      for (const ghost of c.ghosts) {
        ctx.beginPath();
        ctx.ellipse(ghost.x, ghost.y, 13, 7, 0.3, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    if (c.kind === 'basket' && c.pivot) {
      const a = c.axis!,
        nx = -Math.sin(a) * 50,
        ny = Math.cos(a) * 50;
      ctx.strokeStyle = '#f4d892';
      ctx.lineWidth = 2;
      for (const s of [-1, 1]) {
        ctx.beginPath();
        ctx.ellipse(c.pivot.x + s * nx, c.pivot.y + s * ny, 24, 12, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    if (c.kind === 'rod' && c.locked) {
      ctx.strokeStyle = '#fff4c3';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(h.x, h.y);
      ctx.lineTo(h.tx, h.ty);
      ctx.stroke();
    }
  }
  ctx.restore();
}

// An enemy can now walk across its own switch while the pilot is trying to reach it.
export function drawCounterTargets(ctx: CanvasRenderingContext2D, run: Encounter) {
  const pump = run.inkPools[0]?.pump;
  if (pump) landmark(ctx, pump.x, pump.y, 'pump');
  for (const h of run.hazards) {
    const c = h.cue;
    if (c && c.kind !== 'pump' && !h.fired && h.delay <= h.warning)
      landmark(ctx, c.at.x, c.at.y, c.kind);
  }
}

const colors: Record<Hazard['ink'], string> = {
  heat: '#ff9876',
  post: '#8eefd1',
  echo: '#ffb66e',
  merge: '#ff96c9',
  clock: '#f9d27b',
  chalk: '#e6c8ff',
  race: '#ffd068',
  ping: '#91eaff',
  press: '#9df2bb',
  pause: '#ffae84',
  bait: '#ff7be5',
  fever: '#ff85a8',
  slice: '#7ef3ff',
  vibe: '#ff7668',
  pouch: '#f5c77e',
  toll: '#ffdf6b',
  spin: '#7ce8ff',
  paper: '#ffdda0',
};

function drawWarning(ctx: CanvasRenderingContext2D, h: Hazard) {
  if (h.delay > h.warning) return;
  const t = clamp(1 - h.delay / h.warning, 0, 1);
  const color = h.fired ? '#fff2bf' : h.cue?.kind === 'pump' ? '#ffa6ef' : colors[h.ink];
  ctx.save();
  ctx.translate(h.x, h.y);
  ctx.strokeStyle = color;
  ctx.fillStyle = color + (h.fired ? '92' : '38');
  ctx.lineWidth = h.fired ? 3.5 : 2;
  ctx.setLineDash(h.fired ? [] : [6, 3]);
  if (h.shape === 'ring') {
    ctx.beginPath();
    ctx.arc(0, 0, h.radius, 0, 2 * Math.PI);
    ctx.moveTo(h.inner, 0);
    ctx.arc(0, 0, h.inner, 0, 2 * Math.PI, true);
    ctx.fill('evenodd');
    ctx.stroke();
    ctx.setLineDash([]);
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6,
        x = Math.cos(a),
        y = Math.sin(a);
      ctx.beginPath();
      ctx.moveTo(x * (h.radius - 8), y * (h.radius - 8));
      ctx.lineTo(x * h.radius, y * h.radius);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(0, 0, (h.inner + h.radius) / 2, -Math.PI / 2, -Math.PI / 2 + t * 2 * Math.PI);
    ctx.stroke();
  } else if (h.shape === 'disc') {
    ctx.beginPath();
    ctx.arc(0, 0, h.radius, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(2, h.radius * t), 0, 2 * Math.PI);
    ctx.stroke();
    if (h.ink === 'chalk' || h.ink === 'bait') ctx.rotate(Math.PI / 4);
    ctx.fillStyle = color;
    if (h.ink === 'pause') {
      ctx.fillRect(-5, -6, 3, 12);
      ctx.fillRect(2, -6, 3, 12);
    } else if (h.ink === 'toll') {
      ctx.strokeRect(-6, -6, 12, 12);
      ctx.fillRect(-2, -2, 4, 4);
    } else if (h.ink === 'spin') {
      ctx.beginPath();
      ctx.arc(0, 0, 8, 0, Math.PI * 1.55);
      ctx.stroke();
    } else {
      ctx.fillRect(-5, -1, 10, 2);
      ctx.fillRect(-1, -5, 2, 10);
    }
    if (h.ink === 'echo' || h.ink === 'fever') {
      ctx.beginPath();
      ctx.arc(0, 0, 10, -0.8, 0.8);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 16, -0.8, 0.8);
      ctx.stroke();
    }
  } else {
    const angle = Math.atan2(h.ty - h.y, h.tx - h.x);
    const len = Math.hypot(h.tx - h.x, h.ty - h.y);
    ctx.save();
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.arc(0, 0, h.radius, Math.PI / 2, -Math.PI / 2);
    ctx.arc(len, 0, h.radius, -Math.PI / 2, Math.PI / 2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = color + '90';
    ctx.fillRect(0, -2.5, len * t, 5);
    if (h.ink === 'paper') {
      ctx.fillStyle = color;
      for (let x = 7; x < len - 3; x += 13) ctx.fillRect(x, -h.radius + 3, 4, 2);
      ctx.beginPath();
      ctx.moveTo(len - 10, h.radius - 2);
      ctx.lineTo(len - 2, h.radius - 10);
      ctx.lineTo(len - 2, h.radius - 2);
      ctx.fill();
    }
    if (h.shape === 'lane' || h.ink === 'merge' || h.ink === 'slice' || h.ink === 'vibe') {
      ctx.strokeStyle = color;
      for (let x = 28; x < len - 8; x += 46) {
        ctx.beginPath();
        ctx.moveTo(x - 5, -5);
        ctx.lineTo(x + 1, 0);
        ctx.lineTo(x - 5, 5);
        ctx.stroke();
      }
    }
    ctx.restore();
    if (h.gate) {
      ctx.save();
      ctx.translate(h.gate.x - h.x, h.gate.y - h.y);
      const span = h.ink === 'toll' ? 36 : 96;
      const gateAngle = h.gate.angle ?? angle;
      const dx = Math.cos(gateAngle) * span,
        dy = Math.sin(gateAngle) * span;
      ctx.setLineDash([2, 8]);
      ctx.strokeStyle = '#9bf8d8a0';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-dx, -dy);
      ctx.lineTo(dx, dy);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.translate(dx * side, dy * side);
        ctx.strokeStyle = '#bcffe7';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(0, 5);
        ctx.lineTo(0, -13);
        ctx.stroke();
        ctx.fillStyle = '#b1ffe4';
        ctx.fillRect(0, -13, 12, 8);
        ctx.fillStyle = '#165668';
        ctx.fillRect(0, -13, 4, 4);
        ctx.fillRect(4, -9, 4, 4);
        ctx.fillRect(8, -13, 4, 4);
        ctx.restore();
      }
      ctx.restore();
    }
  }
  ctx.restore();
}
