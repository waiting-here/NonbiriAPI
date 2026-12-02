import {
  cargoIds,
  cargoItems,
  clamp,
  contractDefs,
  enemies,
  isBoss,
  isHeavy,
  isMajor,
  type EnemyId,
} from './content';
import { cameraBounds } from './camera';
import { createDeckLayer } from './deck';
import { orbitAngle, pose } from './motion';
import { drawTrawl, drawPilotStatus } from './feedback';
import { drawWarning } from './warnings';
import type { Run, Point } from './run';

const sprites = [
  'diver',
  'stride-a',
  'stride-b',
  ...(Object.keys(enemies) as EnemyId[]),
  'crystal',
  'deck',
  'quay-crest',
  'quay-fittings',
  ...cargoIds,
] as const;
type Sprite = (typeof sprites)[number];
const images = {} as Record<Sprite, HTMLImageElement>;
let drawDeck: ReturnType<typeof createDeckLayer>;
export async function loadArt() {
  await Promise.all(
    sprites.map(
      (key) =>
        new Promise<void>((resolve, reject) => {
          const im = new Image();
          im.onload = () => {
            images[key] = im;
            resolve();
          };
          im.onerror = () => reject(new Error('无法载入 ' + key));
          im.src = '/assets/bluewhale/' + key + '.webp';
        }),
    ),
  );
  drawDeck = createDeckLayer(
    document.getElementById('deck-layer') as HTMLCanvasElement,
    images.deck,
    images['quay-crest'],
    images['quay-fittings'],
  );
}

export function paint(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  run: Run,
  quiet: boolean,
  alpha: number,
) {
  const w = canvas.width,
    h = canvas.height;
  if (!w || !h) return;
  const { width: viewW, height: viewH } = run.viewport;
  const p = pose(run.player, alpha);
  const view = cameraBounds(p, run.viewport);
  const { left, top } = view;
  const zx = w / viewW,
    zy = h / viewH;
  const shake = quiet ? 0 : run.pulse * 5;
  ctx.save();
  const px = Math.round((left - Math.sin(run.time * 96) * shake) * zx),
    py = Math.round(top * zy);
  drawDeck(canvas, view, px, py);
  ctx.setTransform(zx, 0, 0, zy, -px, -py);
  ctx.imageSmoothingEnabled = true;
  const visible = (p: Point, m = 105) =>
    p.x >= left - m && p.x <= left + viewW + m && p.y >= top - m && p.y <= top + viewH + m;
  function sprite(name: Sprite, x: number, y: number, height: number, flip = false) {
    const im = images[name],
      width = (height * im.width) / im.height;
    ctx.save();
    ctx.translate(x, y);
    if (flip) ctx.scale(-1, 1);
    ctx.drawImage(im, -width / 2, -height * 0.78, width, height);
    ctx.restore();
  }
  function ellipse(x: number, y: number, rx: number, ry: number, c: string) {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  function wake(from: Point, to: Point, alpha: number) {
    const dx = to.x - from.x,
      dy = to.y - from.y,
      len = Math.hypot(dx, dy);
    if (len < 2) return;
    ctx.save();
    ctx.translate(from.x, from.y - 7);
    ctx.rotate(Math.atan2(dy, dx));
    ctx.globalAlpha *= alpha;
    const bands = quiet ? 1 : 3;
    for (let i = 0; i < bands; i++) {
      const offset = i === 0 ? 0 : i === 1 ? -10 : 10;
      ctx.fillStyle = ['#75f9ef', '#f8d66a', '#ff7fae'][i];
      ctx.beginPath();
      ctx.moveTo(0, offset * 1.4);
      ctx.lineTo(len * 0.85, offset - 3);
      ctx.lineTo(len, offset);
      ctx.lineTo(len * 0.68, offset + 4);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
  if (run.contract && visible(run.contract, 85)) {
    const c = run.contract;
    const info = contractDefs[c.kind];
    const progress = clamp(c.hold / c.goal, 0, 1);
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.globalAlpha = c.ttl < 3 ? 0.45 + 0.45 * Math.abs(Math.sin(run.time * 7)) : 0.92;
    ctx.fillStyle = info.color + '20';
    ctx.beginPath();
    ctx.arc(0, 0, c.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = info.color + '99';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.arc(0, 0, c.radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    if (progress > 0) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(0, 0, c.radius - 4, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
      ctx.stroke();
    }
    ctx.font = '800 12px system-ui';
    ctx.textAlign = 'center';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#071828';
    ctx.fillStyle = info.color;
    const tag = (c.kind === 'valley' ? '⚡ ' : c.kind === 'blindbox' ? '★ ' : '✚ ') + info.title;
    ctx.strokeText(tag, 0, -c.radius - 8);
    ctx.fillText(tag, 0, -c.radius - 8);
    ctx.restore();
  }
  if (run.dashLeft > 0) wake(run.dashFrom, p, 0.88);
  for (const e of run.effects)
    if (e.kind === 'wake') wake(e, { x: e.tx, y: e.ty }, (0.7 * e.life) / e.length);
  for (const g of run.drops)
    if (visible(g, 15)) {
      const { x, y } = pose(g, alpha);
      const s = g.value >= 25 ? 19 : g.value >= 7 ? 16 : 13;
      ellipse(x, y - 2, s * 0.47, s * 0.44, '#07283ec9');
      if (!quiet) ellipse(x, y + 3, s * 0.6, 3, '#62dfce60');
      sprite('crystal', x, y + (quiet ? 0 : Math.sin(x + run.time * 4) * 1.7), s);
    }
  for (const d of run.cargo)
    if (visible(d, 30)) {
      const { x, y } = pose(d, alpha);
      const color = cargoItems[d.kind].color,
        bob = quiet ? 0 : Math.sin(run.time * 4 + d.x) * 2;
      ellipse(x, y + 4, 14, 4, '#051826b8');
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.ellipse(x, y + 4, 13, 5, 0, 0, Math.PI * 2);
      ctx.stroke();
      sprite(d.kind, x, y - 1 + bob, 29);
      if (!quiet) {
        ctx.fillStyle = color;
        ctx.fillRect(x + 13, y - 18 + bob, 5, 1.5);
        ctx.fillRect(x + 15, y - 20 + bob, 1.5, 5);
      }
    }
  for (const h of run.hazards) drawWarning(ctx, h);
  for (const s of run.shots)
    if (visible(s, 28)) {
      const { x, y } = pose(s, alpha);
      const a = Math.atan2(s.vy, s.vx);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(a);
      if (s.whale) {
        ctx.fillStyle = '#5ef7ea75';
        ctx.beginPath();
        ctx.moveTo(-26, 0);
        ctx.lineTo(4, -13);
        ctx.lineTo(14, 0);
        ctx.lineTo(4, 13);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#ffe588';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(1, 0, 11, -1.15, 1.15);
        ctx.stroke();
        ctx.fillStyle = '#fff9d6';
        ctx.fillRect(-4, -3.2, 13, 6.4);
      } else {
        ctx.fillStyle = run.thinkLeft > 0 ? '#ffd85ec4' : '#ed9a458f';
        ctx.beginPath();
        ctx.moveTo(-17, 0);
        ctx.lineTo(1, -2.1);
        ctx.lineTo(1, 2.1);
        ctx.fill();
        ctx.fillStyle = run.thinkLeft > 0 ? '#ffef99' : '#ffdf8f';
        ctx.fillRect(-3, -2.3, 8, 4.6);
        ctx.fillStyle = '#fff8d4';
        ctx.fillRect(2, -1, 4, 2);
      }
      ctx.restore();
    }
  const figures = run.foes.filter((f) => f.hp > 0 && visible(f)).sort((a, b) => a.y - b.y);
  function hero() {
    if (run.dashLeft > 0 && !quiet) {
      for (let i = 1; i <= 2; i++) {
        ctx.save();
        ctx.globalAlpha = 0.17 * i;
        const t = i / 3;
        sprite(
          'stride-a',
          run.dashFrom.x + (p.x - run.dashFrom.x) * t,
          run.dashFrom.y + (p.y - run.dashFrom.y) * t,
          52,
          run.facing < 0,
        );
        ctx.restore();
      }
    }
    ellipse(p.x, p.y + 5, 16, 5.4, '#060f1ba8');
    ctx.save();
    if (run.thinkLeft > 0) {
      ctx.strokeStyle = '#ffe37d';
      ctx.lineWidth = 2.2;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.ellipse(p.x, p.y + 2, 26, 10, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.strokeStyle = run.thinkLeft > 0 ? '#fff2a6' : '#8cfff3';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(p.x, p.y + 2, 19, 7, 0, 0, Math.PI * 2);
    ctx.stroke();
    const frame = run.moving
      ? (['stride-a', 'stride-b'][Math.floor(run.time * 7) % 2] as Sprite)
      : 'diver';
    sprite(
      frame,
      p.x,
      p.y - (run.moving && !quiet ? Math.abs(Math.sin(run.time * 14)) * 1.7 : 0),
      52,
      run.facing < 0,
    );
    ctx.restore();
  }
  let heroPainted = false;
  for (const f of figures) {
    const { x, y } = pose(f, alpha);
    if (!heroPainted && y >= p.y) {
      hero();
      heroPainted = true;
    }
    const size = enemies[f.kind].size;
    ellipse(x, y + 4, size * 0.29, size * 0.1, '#06101ab3');
    const bob = quiet ? 0 : Math.sin(f.age * (f.kind === 'rate' ? 10 : 4) + f.seed) * 1.8;
    const facesRight =
      f.kind === 'rate' ||
      f.kind === 'packet' ||
      f.kind === 'wrap' ||
      f.kind === 'probe' ||
      f.kind === 'inject' ||
      isHeavy(f.kind);
    const facesLeft = f.kind === 'temp' || f.kind === 'quant';
    const flip = (facesRight && x > p.x) || (facesLeft && x < p.x);
    sprite(f.kind, x, y + bob, size, flip);
    if (f.tuning.tier >= 3 && !isMajor(f.kind)) {
      ctx.save();
      ctx.translate(x + size * 0.27, y - size * 0.61 + bob);
      ctx.fillStyle = '#152739';
      ctx.fillRect(-8, -6, 16, 12);
      ctx.strokeStyle = '#ffdf8b';
      ctx.lineWidth = 2.3;
      ctx.beginPath();
      for (const offset of [-3, 2]) {
        ctx.moveTo(offset - 2, 3);
        ctx.lineTo(offset + 2, -3);
      }
      ctx.stroke();
      ctx.restore();
    }
    if (f.flash > 0.035) {
      ctx.strokeStyle = '#fff0b0ce';
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.arc(x, y - size * 0.23, enemies[f.kind].radius + 2, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (f.kind === 'rate' && f.next < 0.4) ellipse(x, y - size * 0.7, 3, 3, '#ffb476');
    if (isMajor(f.kind)) {
      ctx.fillStyle = '#151525';
      ctx.fillRect(x - 23, y - size * 0.82, 46, 3);
      ctx.fillStyle = isBoss(f.kind) ? '#e4a4ff' : '#ffc16b';
      ctx.fillRect(x - 23, y - size * 0.82, 46 * clamp(f.hp / f.maxHp, 0, 1), 3);
    } else if (isHeavy(f.kind) && f.hp < f.maxHp) {
      ctx.fillStyle = '#162738';
      ctx.fillRect(x - 15, y - size * 0.84, 30, 2.5);
      ctx.fillStyle = '#9cd7cc';
      ctx.fillRect(x - 15, y - size * 0.84, (30 * f.hp) / f.maxHp, 2.5);
    }
  }
  if (!heroPainted) hero();
  if (run.dashLeft === 0) {
    const { x, y } = run.heading;
    ctx.save();
    // Keep the arrow just beyond the silhouette, including when pointing up.
    ctx.translate(p.x + 25 * x, p.y + (y < 0 ? 45 : 22) * y);
    ctx.rotate(Math.atan2(y, x));
    ctx.fillStyle = run.dashCharges ? '#8efceb' : '#8797ac';
    ctx.strokeStyle = '#102235';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(5, 0);
    ctx.lineTo(-4, -3.6);
    ctx.lineTo(-2, 0);
    ctx.lineTo(-4, 3.6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  if (run.ranks.orbit) {
    ctx.strokeStyle = '#68ebe934';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, run.ringRadius, 0, Math.PI * 2);
    ctx.stroke();
    const angle = orbitAngle(run, alpha);
    for (const o of run.ringPositions(p, angle)) {
      ctx.save();
      ctx.translate(o.x, o.y);
      ctx.rotate(angle * 0.7);
      ctx.fillStyle = '#5fccdd';
      ctx.fillRect(-7, -7, 14, 14);
      ctx.strokeStyle = '#ebfff2';
      ctx.strokeRect(-6, -6, 12, 12);
      ctx.fillStyle = '#114756';
      ctx.fillRect(-2, -2, 4, 4);
      ctx.restore();
    }
    if (run.ranks.paged) {
      for (const o of run.innerRingPositions(p, angle)) {
        ctx.save();
        ctx.translate(o.x, o.y);
        ctx.rotate(-angle * 1.2 + Math.PI / 4);
        ctx.fillStyle = '#ffcf6e';
        ctx.fillRect(-5.5, -5.5, 11, 11);
        ctx.strokeStyle = '#fff7d6';
        ctx.strokeRect(-4.5, -4.5, 9, 9);
        ctx.restore();
      }
    }
  }
  for (const e of run.effects) {
    if (e.kind === 'wake' || !visible(e) || (quiet && (e.kind === 'text' || e.kind === 'callout')))
      continue;
    const ratio = e.life / e.length;
    ctx.save();
    ctx.globalAlpha = Math.min(1, ratio * 2);
    ctx.strokeStyle = e.color;
    ctx.fillStyle = e.color;
    if (e.kind === 'arc') {
      const dx = e.tx - e.x,
        dy = e.ty - e.y,
        side = Math.sin((e.x + e.ty) * 2) * 0.075;
      ctx.lineWidth = quiet ? 1.5 : 3.1;
      ctx.beginPath();
      ctx.moveTo(e.x, e.y - 5);
      ctx.lineTo(e.x + dx * 0.32 - dy * side, e.y + dy * 0.32 + dx * side - 5);
      ctx.lineTo(e.x + dx * 0.64 + dy * side, e.y + dy * 0.64 - dx * side - 5);
      ctx.lineTo(e.tx, e.ty - 5);
      ctx.stroke();
    } else if (e.kind === 'net') {
      drawTrawl(ctx, e, p, quiet);
    } else if (e.kind === 'shock') {
      const radius = Number(e.text) * (1 - ratio * 0.86);
      ctx.lineWidth = quiet ? 1.6 : 2 + ratio * 2;
      ctx.beginPath();
      ctx.arc(e.x, e.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      if (!quiet) {
        ctx.setLineDash([4, 8]);
        ctx.beginPath();
        ctx.arc(e.x, e.y, radius * 0.83, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (e.kind === 'callout') {
      ctx.translate(e.x, e.y - 54 - (1 - ratio) * 15);
      ctx.rotate(-0.055);
      ctx.font = '900 14px system-ui';
      ctx.textAlign = 'center';
      const half = ctx.measureText(e.text).width / 2 + 9;
      ctx.fillStyle = '#bf4c79';
      ctx.fillRect(-half + 3, -13, half * 2, 20);
      ctx.fillStyle = '#11243b';
      ctx.strokeStyle = e.color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-half + 3, -16);
      ctx.lineTo(half + 4, -16);
      ctx.lineTo(half, 4);
      ctx.lineTo(-half - 3, 4);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = e.color;
      ctx.fillText(e.text, 0, -1);
    } else if (e.kind === 'text') {
      ctx.font = 'bold 12px system-ui';
      ctx.textAlign = 'center';
      ctx.lineWidth = 2.8;
      ctx.strokeStyle = '#092237';
      ctx.strokeText(e.text, e.x, e.y - 17 - (1 - ratio) * 17);
      ctx.fillText(e.text, e.x, e.y - 17 - (1 - ratio) * 17);
    } else {
      const rad = (1 - ratio) * 18 + 4;
      if (!quiet && e.kind === 'burst' && ratio > 0.35) {
        ctx.beginPath();
        for (let i = 0; i < 12; i++) {
          const a = (i * Math.PI) / 6 + e.x,
            ray = i % 2 ? rad * 0.45 : rad * 1.25;
          const x = e.x + Math.cos(a) * ray,
            y = e.y + Math.sin(a) * ray;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = '#fff3aa';
        ctx.fill();
      }
      ctx.lineWidth = ratio * 2 + 0.6;
      ctx.beginPath();
      ctx.arc(e.x, e.y, rad, 0, Math.PI * 2);
      ctx.stroke();
      if (!quiet)
        for (let i = 0; i < 5; i++) {
          const a = i * 1.256 + e.x;
          ctx.fillRect(e.x + Math.cos(a) * rad, e.y + Math.sin(a) * rad, 2, 2);
        }
    }
    ctx.restore();
  }
  drawPilotStatus(ctx, run, p, quiet);
  if (run.contract && !visible(run.contract, -12)) {
    const c = run.contract;
    const mx = clamp(c.x, left + 34, left + viewW - 34),
      my = clamp(c.y, top + 82, top + viewH - 34);
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(Math.atan2(c.y - my, c.x - mx));
    ctx.fillStyle = contractDefs[c.kind].color;
    ctx.strokeStyle = '#071c2b';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(7, 0);
    ctx.lineTo(-4, -4.5);
    ctx.lineTo(-2, 0);
    ctx.lineTo(-4, 4.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  for (const special of run.majors) {
    if (visible(special, -8)) continue;
    const mx = clamp(special.x, left + 28, left + viewW - 28),
      my = clamp(special.y, top + 75, top + viewH - 28);
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(Math.atan2(special.y - my, special.x - mx));
    ctx.fillStyle = isBoss(special.kind) ? '#efaaff' : '#ffc47b';
    ctx.beginPath();
    ctx.moveTo(9, 0);
    ctx.lineTo(-6, -6);
    ctx.lineTo(-6, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}
