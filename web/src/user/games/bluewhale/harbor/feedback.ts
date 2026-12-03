import { clamp, trawlTiming } from './content';
import { hitGrace, impactDuration, type Effect, type Point, type Run } from './run';

const tau = Math.PI * 2;

export function drawTrawl(ctx: CanvasRenderingContext2D, e: Effect, p: Point, quiet: boolean) {
  const age = 1 - e.life / e.length;
  const cast = Math.min(1, age / trawlTiming.open),
    reel = clamp((age - trawlTiming.reel) / (1 - trawlTiming.reel), 0, 1);
  const eased = reel * reel * (3 - 2 * reel);
  const radius = 7 + (Number(e.text) - 7) * (1 - (1 - cast) ** 2) * (1 - eased);
  const x = e.x + (p.x - e.x) * eased,
    y = e.y + (p.y - e.y) * eased;
  const count = quiet ? 8 : 12,
    angle = -Math.PI / 2;
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = Math.min(1, (1 - age) / 0.1);
  const loop = (r: number, offset = 0) => {
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const a = angle + ((i + offset) * tau) / count,
        px = Math.cos(a) * r,
        py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  };
  loop(radius);
  ctx.strokeStyle = '#092835';
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.strokeStyle = '#84f5d5';
  ctx.lineWidth = 2;
  ctx.stroke();
  if (!quiet) {
    ctx.fillStyle = '#42bcaa12';
    ctx.fill();
    ctx.strokeStyle = '#6cceba91';
    ctx.lineWidth = 1;
    loop(radius * 0.64, 0.5);
    ctx.stroke();
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const a = angle + (i * tau) / count,
        b = a + tau / (2 * count);
      ctx.moveTo(Math.cos(a) * radius, Math.sin(a) * radius);
      ctx.lineTo(Math.cos(b) * radius * 0.64, Math.sin(b) * radius * 0.64);
      ctx.lineTo(Math.cos(a + tau / count) * radius, Math.sin(a + tau / count) * radius);
    }
    ctx.stroke();
  }
  // The corks hold on the rim, then travel all the way back with the net.
  for (let i = 0; i < count; i += 2) {
    const a = angle + (i * tau) / count;
    ctx.save();
    ctx.rotate(a);
    ctx.translate(radius, 0);
    ctx.fillStyle = '#f4cd88';
    ctx.fillRect(-2, -3, 4, 6);
    if (reel > 0.05 && radius > 18) {
      ctx.strokeStyle = '#dcfff3';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(-4, -4);
      ctx.lineTo(-9, 0);
      ctx.lineTo(-4, 4);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

export function drawPilotStatus(ctx: CanvasRenderingContext2D, r: Run, p: Point, quiet: boolean) {
  ctx.save();
  ctx.translate(p.x, p.y);
  if (r.impactLeft > 0) {
    const strength = r.impactLeft / impactDuration;
    ctx.save();
    ctx.translate(0, -13);
    ctx.rotate(r.impactAngle);
    ctx.globalAlpha = Math.min(1, strength * 2.4);
    if (r.impactGuarded) {
      // A faceted guard on the incoming side remains distinct from hull damage.
      ctx.strokeStyle = '#87f6ff';
      ctx.fillStyle = '#3386a84d';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(15, -19);
      ctx.lineTo(25, -12);
      ctx.lineTo(29, 0);
      ctx.lineTo(25, 12);
      ctx.lineTo(15, 19);
      ctx.lineTo(18, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.strokeStyle = '#312335';
      ctx.fillStyle = '#fff2bf';
      ctx.lineWidth = 2;
      const spread = quiet ? 0 : (1 - strength) * 4;
      ctx.translate(22 + spread, 0);
      ctx.beginPath();
      ctx.moveTo(-7, 0);
      ctx.lineTo(0, -3);
      ctx.lineTo(2, -13);
      ctx.lineTo(5, -4);
      ctx.lineTo(16, 0);
      ctx.lineTo(6, 3);
      ctx.lineTo(0, 11);
      ctx.lineTo(0, 4);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
  if (r.hurt > 0 && r.hpLost > 0) {
    const age = 1 - r.hurt / hitGrace,
      rise = quiet ? 0 : age * 12;
    ctx.save();
    ctx.globalAlpha = Math.min(1, (1 - age) * 3);
    ctx.strokeStyle = '#ff866e';
    ctx.lineWidth = 2.7;
    for (const sign of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(sign * 17, -32);
      ctx.lineTo(sign * 24, -27);
      ctx.lineTo(sign * 27, -17);
      ctx.stroke();
    }
    ctx.font = '900 17px system-ui';
    ctx.textAlign = 'center';
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#391828';
    ctx.fillStyle = '#ffb09b';
    const label = '−' + r.hpLost;
    ctx.strokeText(label, 0, -47 - rise);
    ctx.fillText(label, 0, -47 - rise);
    ctx.restore();
  }
  if (r.dashCharges < r.maxCharges || r.chargeGlow > 0 || r.maxCharges > 1) {
    const slots = r.maxCharges,
      gap = 3,
      total = 36,
      unit = (total - (slots - 1) * gap) / slots;
    const refill = clamp(1 - r.dashRecharge / r.dashCooldown, 0, 1);
    ctx.fillStyle = '#082332';
    ctx.strokeStyle = r.chargeGlow > 0 ? '#b8ffdf' : '#78919b';
    ctx.lineWidth = 1;
    ctx.fillRect(-total / 2 - 2, 12, total + 4, 8);
    ctx.strokeRect(-total / 2 - 2, 12, total + 4, 8);
    for (let i = 0; i < slots; i++) {
      const x = -total / 2 + i * (unit + gap);
      ctx.fillStyle = '#35424e';
      ctx.fillRect(x, 14, unit, 4);
      const full = i < r.dashCharges,
        fill = full ? 1 : i === r.dashCharges ? refill : 0;
      ctx.fillStyle = full ? '#81f3da' : '#ffd079';
      ctx.fillRect(x, 14, unit * fill, 4);
    }
    if (!r.dashCharges) {
      ctx.font = 'bold 11px system-ui';
      ctx.textAlign = 'center';
      ctx.strokeStyle = '#102432';
      ctx.lineWidth = 3;
      ctx.fillStyle = '#ffe2aa';
      const label = r.dashRecharge.toFixed(1) + 's';
      ctx.strokeText(label, 0, 32);
      ctx.fillText(label, 0, 32);
    }
  }
  ctx.restore();
}
