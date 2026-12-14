import { tenthsLeft } from './content';
import type { Foe } from './run';
import { mailCapacity, mailCount, mailUploadTime, type Mailbag } from './mail';

// Bake the courier colours and satchel once, keeping the original linework.
let skin: HTMLCanvasElement | undefined;
function courierSkin(original: HTMLImageElement) {
  if (skin) return skin;
  const c = document.createElement('canvas');
  c.width = original.naturalWidth;
  c.height = original.naturalHeight;
  const g = c.getContext('2d')!;
  const filters = typeof g.filter === 'string';
  if (filters) g.filter = 'hue-rotate(108deg) saturate(1.03)';
  g.drawImage(original, 0, 0);
  if (filters) g.filter = 'none';
  else {
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = 'rgba(56, 209, 168, .55)';
    g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = 'source-over';
  }
  // The copper satchel sits on the original shoulder strap. Its cream envelope remains readable at game scale.
  g.scale(c.width / 180, c.height / 180);
  g.translate(66, 106);
  g.rotate(0.22);
  g.lineJoin = 'round';
  g.lineWidth = 5;
  g.strokeStyle = '#382431';
  g.fillStyle = '#ed8344';
  g.beginPath();
  if (g.roundRect) g.roundRect(-19, -14, 39, 31, 5);
  else g.rect(-19, -14, 39, 31);
  g.fill();
  g.stroke();
  g.fillStyle = '#ffebbd';
  g.fillRect(-14, -8, 28, 17);
  g.strokeStyle = '#96512c';
  g.lineWidth = 2.8;
  g.beginPath();
  g.moveTo(-14, -8);
  g.lineTo(0, 2);
  g.lineTo(14, -8);
  g.stroke();
  skin = c;
  return c;
}
export function drawMailFish(
  ctx: CanvasRenderingContext2D,
  original: HTMLImageElement,
  x: number,
  y: number,
  height: number,
  flip: boolean,
) {
  const im = courierSkin(original);
  const w = (height * im.width) / im.height;
  ctx.save();
  ctx.translate(x, y);
  if (flip) ctx.scale(-1, 1);
  ctx.drawImage(im, -w / 2, -height * 0.78, w, height);
  ctx.restore();
}
function drawAngerMark(ctx: CanvasRenderingContext2D, x: number) {
  ctx.save();
  ctx.translate(x, -1);
  ctx.rotate(-0.12);
  ctx.beginPath();
  for (let corner = 0; corner < 4; corner++) {
    ctx.moveTo(-7.2, -2.8);
    ctx.lineTo(-4.7, -2.8);
    ctx.quadraticCurveTo(-2.9, -2.8, -2.8, -4.6);
    ctx.lineTo(-2.6, -7.2);
    ctx.rotate(Math.PI / 2);
  }
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#ff7967';
  ctx.lineWidth = 2.3;
  ctx.stroke();
  ctx.restore();
}

export function mailLabel(bag: Mailbag, tier: number, time: number) {
  if (bag.uploadUntil !== undefined) {
    return '上传 ' + tenthsLeft(bag.uploadUntil - time) + 's';
  }
  const n = mailCount(bag);
  const capacity = mailCapacity(tier);
  return (bag.provoked ? '追击 ' : '邮袋 ') + (n > capacity ? n + '枚' : n + '/' + capacity);
}
export function drawMailLabel(
  ctx: CanvasRenderingContext2D,
  fish: Foe,
  time: number,
  x: number,
  y: number,
) {
  const bag = fish.mail!;
  const uploading = bag.uploadUntil !== undefined;
  const color = uploading ? '#ffbb73' : bag.provoked ? '#ffad9e' : '#a0ffda';
  ctx.save();
  ctx.translate(x, y);
  ctx.font = '800 12px system-ui';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const w = bag.provoked ? 90 : uploading ? 78 : 68;
  ctx.fillStyle = '#10282c';
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(-w / 2, -11, w, 22, 6);
  else ctx.rect(-w / 2, -11, w, 22);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  if (bag.provoked) drawAngerMark(ctx, -w / 2 + 12);
  ctx.fillText(mailLabel(bag, fish.tuning.tier, time), bag.provoked ? 9 : 0, -1.5);
  if (uploading) {
    const fraction = Math.min(1, Math.max(0, 1 - (bag.uploadUntil! - time) / mailUploadTime));
    ctx.fillStyle = '#634739';
    ctx.fillRect(-w / 2 + 5, 6, w - 10, 2);
    ctx.fillStyle = '#ffcc83';
    ctx.fillRect(-w / 2 + 5, 6, (w - 10) * fraction, 2);
  }
  const width = 75,
    unit = width / fish.maxHp,
    health = fish.hp * unit;
  const left = -width / 2;
  ctx.fillStyle = '#10282c';
  ctx.fillRect(left - 1, 12, width + 2, 7);
  ctx.fillStyle = '#40545b';
  ctx.fillRect(left, 13, width, 5);
  ctx.fillStyle = '#8ce7ae';
  ctx.fillRect(left, 13, health, 5);
  if (fish.shield) {
    ctx.fillStyle = '#78edff';
    ctx.fillRect(left + health, 13, fish.shield * unit, 5);
  }
  ctx.restore();
}
