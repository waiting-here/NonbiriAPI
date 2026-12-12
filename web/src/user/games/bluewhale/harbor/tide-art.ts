import { hatchRadius, world } from './content';
import type { cameraBounds, Point } from './camera';
import type { Run } from './run';

const hatch = { x: world.width / 2, y: world.height / 2 };
export const cargoWarning = 3;

type View = ReturnType<typeof cameraBounds>;
const turn = Math.PI * 2;

export function paintVent(ctx: CanvasRenderingContext2D, run: Run, view: View, quiet: boolean) {
  if (run.challenge < 12) return;
  const hot = run.venting > 1e-7,
    r = hatchRadius;
  if (!hot && run.warningZone < 0) return;
  if (
    view.left > hatch.x + r ||
    view.right < hatch.x - r ||
    view.top > hatch.y + r ||
    view.bottom < hatch.y - r
  )
    return;
  ctx.save();
  ctx.translate(hatch.x, hatch.y);
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, turn);
  ctx.fillStyle = hot ? '#ef703d42' : '#ffca3423';
  ctx.fill();
  ctx.lineWidth = hot ? 5 : 4;
  ctx.strokeStyle = hot ? '#ffac73' : '#ffdc66';
  if (!hot) ctx.setLineDash([14, 8]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.clip();
  // Each pressure valve has a dark slit. Vapour stays translucent, between the floor and the actors.
  for (const [x, y] of [
    [0, 0],
    [-73, -48],
    [73, -48],
    [-73, 66],
    [73, 66],
  ]) {
    ctx.fillStyle = '#132d39';
    ctx.beginPath();
    ctx.ellipse(x, y + 4, 18, 5, 0, 0, turn);
    ctx.fill();
    ctx.lineCap = 'round';
    for (let j = -1; j <= 1; j++) {
      const lift = hot ? 27 : 11;
      const shift = quiet ? 0 : 3 * Math.sin(run.time * (hot ? 6 : 3) + x + j);
      const sx = x + j * 9;
      ctx.lineWidth = hot ? 4 : 2.7;
      ctx.strokeStyle = hot ? '#ffe5c9da' : '#ffdf7ac9';
      ctx.beginPath();
      ctx.moveTo(sx, y + 2);
      ctx.bezierCurveTo(
        sx + shift + 8,
        y - lift * 0.28,
        sx + shift - 7,
        y - lift * 0.57,
        sx + shift,
        y - lift,
      );
      ctx.stroke();
    }
  }
  ctx.restore();
}

// Draw over the crowd so the tether can still be followed while the deck is full.
export function paintCable(ctx: CanvasRenderingContext2D, run: Run, p: Point, view: View) {
  const a = run.cablePull?.to ?? run.anchor;
  if (!a || run.cableCut) return;
  const cut = run.canCutCable,
    color = cut ? '#85ffdf' : '#ffe08a';
  ctx.save();
  // Double strands make the cable distinct from straight enemy attack lanes.
  ctx.beginPath();
  ctx.moveTo(p.x, p.y + 3);
  ctx.lineTo(a.x, a.y);
  ctx.lineWidth = 4.5;
  ctx.strokeStyle = '#122635';
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.setLineDash(run.cablePull ? [] : cut ? [5, 7] : [8, 3]);
  ctx.stroke();
  ctx.setLineDash([]);
  const x = Math.max(view.left + 32, Math.min(view.right - 32, a.x));
  const y = Math.max(view.top + 68, Math.min(view.bottom - 30, a.y));
  ctx.translate(x, y);
  if (x !== a.x || y !== a.y) {
    ctx.save();
    ctx.rotate(Math.atan2(a.y - y, a.x - x));
    ctx.beginPath();
    ctx.moveTo(25, 0);
    ctx.lineTo(14, -6);
    ctx.lineTo(14, 6);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }
  ctx.beginPath();
  ctx.arc(0, 0, 14, 0, turn);
  ctx.fillStyle = '#112636';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.arc(0, -6, 2.2, 0, turn);
  ctx.moveTo(0, -4);
  ctx.lineTo(0, 8);
  ctx.moveTo(-4, -1);
  ctx.lineTo(4, -1);
  ctx.moveTo(-8, 2);
  ctx.quadraticCurveTo(-7, 7, 0, 8);
  ctx.quadraticCurveTo(7, 7, 8, 2);
  ctx.stroke();
  ctx.restore();
}

export function paintExpiry(
  ctx: CanvasRenderingContext2D,
  p: Point,
  seconds: number,
  quiet: boolean,
) {
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.beginPath();
  ctx.arc(0, -7, 19, 0, turn);
  ctx.strokeStyle = '#252531';
  ctx.lineWidth = 4;
  ctx.stroke();
  const lamp = quiet ? 1 : 0.67 + 0.33 * Math.cos(seconds * turn);
  ctx.globalAlpha = lamp;
  ctx.strokeStyle = '#ffd875';
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 4]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#382b23';
  ctx.fillRect(11, -30, 20, 16);
  ctx.strokeStyle = '#ffdd88';
  ctx.strokeRect(11, -30, 20, 16);
  ctx.fillStyle = quiet || lamp > 0.63 ? '#fff2a2' : '#ae732b';
  ctx.beginPath();
  ctx.arc(10, -30, 3.3, 0, turn);
  ctx.fill();
  ctx.fillStyle = '#fff1c6';
  ctx.font = 'bold 12px system-ui';
  ctx.textAlign = 'center';
  ctx.fillText(Math.max(1, Math.ceil(seconds - 1e-7)) + 's', 21, -18);
  ctx.restore();
}
