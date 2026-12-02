import { clamp } from './content';
import type { Hazard } from './attacks';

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

export function drawWarning(ctx: CanvasRenderingContext2D, h: Hazard) {
  if (h.delay > h.warning) return;
  const t = clamp(1 - h.delay / h.warning, 0, 1);
  const color = h.fired ? '#fff2bf' : colors[h.ink];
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
    ctx.roundRect(-h.radius, -h.radius, len + 2 * h.radius, 2 * h.radius, h.radius);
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
