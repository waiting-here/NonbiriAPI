import { clamp, secondsLeft, tenthsLeft } from './content';
import type { cameraBounds, Point } from './camera';

const waveWarning = 1.2;
const waveSpeed = 250;
const waveDuration = (upgraded: boolean) => (upgraded ? 3 : 2.4);
const waveWidth = (upgraded: boolean) => (upgraded ? 30 : 24);
const waveReach = (upgraded: boolean) => waveSpeed * waveDuration(upgraded);

export interface ShieldWave extends Point {
  start: number;
  upgraded: boolean;
}

function waveRadius(w: ShieldWave, now: number) {
  return Math.max(0, Math.min(waveReach(w.upgraded), (now - w.start - waveWarning) * waveSpeed));
}

const circle = Math.PI * 2;
type View = ReturnType<typeof cameraBounds>;

function rim(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  width: number,
) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, circle);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string) {
  ctx.font = '800 13px system-ui';
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#182036';
  ctx.lineWidth = 4;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

export function drawShieldWaves(
  ctx: CanvasRenderingContext2D,
  waves: ShieldWave[],
  now: number,
  view: View,
) {
  for (const w of waves) {
    const reach = waveReach(w.upgraded);
    const nearestX = clamp(w.x, view.left, view.right),
      nearestY = clamp(w.y, view.top, view.bottom);
    if (Math.hypot(w.x - nearestX, w.y - nearestY) > reach) continue;
    const delay = w.start + waveWarning - now > 1e-7 ? w.start + waveWarning - now : 0;
    const color = w.upgraded ? '#ffafd4' : '#ffb578';
    const name = w.upgraded ? '大浪' : '环浪';
    ctx.save();
    if (delay > 0) {
      // The dashed limit and stationary source stay distinct from the moving, solid damage band.
      ctx.setLineDash([10, 12]);
      rim(ctx, w.x, w.y, reach, color + 'b0', 2);
      ctx.setLineDash([]);
      rim(ctx, w.x, w.y, 18, '#262138', 6);
      rim(ctx, w.x, w.y, 18, color, 2.5);
      if (w.upgraded) rim(ctx, w.x, w.y, 24, color, 2);
      ctx.beginPath();
      ctx.arc(w.x, w.y, 14, -Math.PI / 2, -Math.PI / 2 + circle * (1 - delay / waveWarning));
      ctx.strokeStyle = '#fff4d6';
      ctx.lineWidth = 3;
      ctx.stroke();
    } else {
      const radius = waveRadius(w, now);
      const width = Math.min(radius, waveWidth(w.upgraded));
      if (width > 0) {
        rim(ctx, w.x, w.y, radius - width / 2, w.upgraded ? '#fa498b6b' : '#ff784d69', width);
        rim(ctx, w.x, w.y, radius, '#272238', 5);
        rim(ctx, w.x, w.y, radius, color, 2.5);
        if (w.upgraded && radius > width * 0.4)
          rim(ctx, w.x, w.y, radius - width * 0.4, '#ffe5dc', 2);
        if (radius > width) rim(ctx, w.x, w.y, radius - width, color, 1.5);
      }
    }
    const mx = clamp(w.x, view.left + 64, view.right - 64);
    const my = clamp(w.y, view.top + 76, view.bottom - 54);
    if (mx !== w.x || my !== w.y) {
      ctx.save();
      ctx.translate(mx, my);
      ctx.rotate(Math.atan2(w.y - my, w.x - mx));
      ctx.beginPath();
      ctx.moveTo(12, 0);
      ctx.lineTo(-5, -6);
      ctx.lineTo(-2, 0);
      ctx.lineTo(-5, 6);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.strokeStyle = '#182036';
      ctx.lineWidth = 2;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      label(ctx, delay ? name + ' ' + tenthsLeft(delay) + 's' : name + '来向', mx, my + 21, color);
    } else if (delay) {
      label(ctx, name + ' ' + tenthsLeft(delay) + 's', w.x, w.y + 42, color);
    }
    ctx.restore();
  }
}

export function drawWaveStun(ctx: CanvasRenderingContext2D, x: number, y: number, time: number) {
  const bob = Math.sin(time * 12) * 1.5;
  ctx.save();
  label(ctx, '✦', x - 6, y + bob, '#ffe082');
  label(ctx, '✧', x + 6, y - bob - 3, '#fff1af');
  ctx.restore();
}

export function drawFlashShield(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  left: number,
) {
  ctx.save();
  ctx.beginPath();
  const r = size * 0.38;
  const cy = y - size * 0.26;
  for (let i = 0; i <= 6; i++) {
    const angle = (i * Math.PI) / 3 - Math.PI / 2;
    const px = x + Math.cos(angle) * r,
      py = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.lineWidth = 4.5;
  ctx.strokeStyle = '#172838';
  ctx.stroke();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#c3fffc';
  ctx.setLineDash([8, 3]);
  ctx.stroke();
  ctx.setLineDash([]);
  label(ctx, '闪盾 ' + secondsLeft(left) + 's', x, y - size * 0.84 - 4, '#c3fffc');
  ctx.restore();
}
