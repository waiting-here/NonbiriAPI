import {
  cargoIds,
  cargoItems,
  clamp,
  contractDefs,
  secondsLeft,
  tenthsLeft,
  enemies,
  isBoss,
  isHeavy,
  isMajor,
  type EnemyId,
} from './content';
import { grade, beeBraking } from './marks';
import { drawMailFish, drawMailLabel, mailLabel } from './mail-art';
import { drawFlashShield, drawShieldWaves, drawWaveStun } from './shield-wave-art';
import { cameraBounds } from './camera';
import { createDeckLayer, drawDanger } from './deck';
import { cargoWarning, paintCable, paintExpiry, paintVent } from './tide-art';
import { orbitAngle, pose } from './motion';
import { drawTrawl, drawPilotStatus } from './feedback';
import { drawAttackField, drawCounterTargets } from './warnings';
import type { Run, Point, BoatThreat, EscortState } from './run';

const sprites = [
  'diver',
  'stride-a',
  'stride-b',
  ...(Object.keys(enemies) as EnemyId[]),
  'crystal',
  'crystal-tiers',
  'deck',
  'quay-crest',
  'quay-fittings',
  ...cargoIds,
] as const;
type Sprite = (typeof sprites)[number];
const images = {} as Record<Sprite, HTMLImageElement>;
let drawDeck: ReturnType<typeof createDeckLayer>;
// Share in-flight loads as well as successful ones. A retry requests
// only the missing sprites, even if the first failure arrived early.
const spriteLoads = new Map<Sprite, Promise<void>>();
function loadSprite(key: Sprite) {
  const pending = spriteLoads.get(key);
  if (pending) return pending;
  const loading = new Promise<void>((resolve, reject) => {
    const im = new Image();
    im.alt = '';
    im.onload = () => {
      images[key] = im;
      resolve();
    };
    im.onerror = () => {
      spriteLoads.delete(key);
      reject(new Error('无法载入 ' + key));
    };
    im.src = '/assets/bluewhale/' + key + (key === 'crystal-tiers' ? '.svg' : '.webp');
  });
  spriteLoads.set(key, loading);
  return loading;
}
export async function loadArt() {
  await Promise.all(sprites.map(loadSprite));
  document.querySelector('.portrait')?.replaceChildren(images.diver);
  drawDeck = createDeckLayer(
    document.getElementById('deck-layer') as HTMLCanvasElement,
    images.deck,
    images['quay-crest'],
    images['quay-fittings'],
  );
}

export function drawSprite(
  ctx: CanvasRenderingContext2D,
  name: Sprite,
  x: number,
  y: number,
  height: number,
  flip = false,
) {
  const im = images[name];
  if (!im) return;
  const width = (height * im.naturalWidth) / im.naturalHeight;
  ctx.save();
  ctx.translate(x, y);
  if (flip) ctx.scale(-1, 1);
  ctx.drawImage(im, -width / 2, -height * 0.78, width, height);
  ctx.restore();
}

export function drawSleeve(
  ctx: CanvasRenderingContext2D,
  kind: EnemyId,
  tier: number,
  x: number,
  y: number,
) {
  const size = enemies[kind].size;
  const count = grade(tier);
  if (count && !isMajor(kind)) {
    ctx.save();
    ctx.translate(x + size * 0.27, y - size * 0.61);
    ctx.fillStyle = '#152739';
    const width = 6 + count * 5;
    ctx.fillRect(-width / 2, -6, width, 12);
    ctx.strokeStyle = '#ffdf8b';
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const offset = (i - (count - 1) / 2) * 5;
      ctx.moveTo(offset - 2, 3);
      ctx.lineTo(offset + 2, -3);
    }
    ctx.stroke();
    ctx.restore();
  }
}

// Bake the alpha outline once. Keep the warning steady, even with reduced effects.
let beeGlow: HTMLCanvasElement | undefined;
export function drawBeeAlert(ctx: CanvasRenderingContext2D, x: number, y: number, flip: boolean) {
  const im = images.rate;
  if (!im) return;
  const h = enemies.rate.size,
    w = (h * im.width) / im.height,
    pad = 12;
  if (!beeGlow) {
    beeGlow = document.createElement('canvas');
    beeGlow.width = Math.ceil((w + pad * 2) * 2);
    beeGlow.height = (h + pad * 2) * 2;
    const g = beeGlow.getContext('2d')!;
    g.scale(2, 2);
    g.drawImage(im, pad, pad, w, h);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = '#ffda67';
    g.fillRect(0, 0, w + 2 * pad, h + 2 * pad);
    g.globalCompositeOperation = 'source-over';
    g.shadowColor = '#ff742a';
    g.shadowBlur = 14;
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      g.drawImage(im, pad + Math.cos(a) * 1.8, pad + Math.sin(a) * 1.8, w, h);
    }
    g.shadowBlur = 0;
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = '#ffdc71';
    g.fillRect(0, 0, w + 2 * pad, h + 2 * pad);
    g.globalCompositeOperation = 'destination-out';
    g.globalAlpha = 0.72;
    g.drawImage(im, pad, pad, w, h);
  }
  ctx.save();
  ctx.translate(x, y);
  if (flip) ctx.scale(-1, 1);
  ctx.drawImage(beeGlow, -w / 2 - pad, -h * 0.78 - pad, beeGlow.width / 2, beeGlow.height / 2);
  ctx.restore();
}

export function flipEnemy(kind: EnemyId, x: number, playerX: number) {
  const facesRight =
    kind === 'rate' ||
    kind === 'packet' ||
    kind === 'wrap' ||
    kind === 'probe' ||
    kind === 'inject' ||
    isHeavy(kind);
  const facesLeft = kind === 'temp' || kind === 'quant';
  return (facesRight && x > playerX) || (facesLeft && x < playerX);
}

export function drawBoatLine(
  ctx: CanvasRenderingContext2D,
  t: BoatThreat,
  boatAt: Point,
  time: number,
  quiet: boolean,
) {
  const dx = boatAt.x - t.from.x,
    dy = boatAt.y - t.from.y,
    len = Math.hypot(dx, dy);
  if (len < 4) return;
  const ang = Math.atan2(dy, dx);
  const prog = clamp(1 - t.left / t.warning, 0, 1);
  ctx.save();
  ctx.translate(t.from.x, t.from.y);
  ctx.rotate(ang);
  ctx.fillStyle = '#ff52472b';
  ctx.fillRect(0, -13, len, 26);
  ctx.strokeStyle = '#ff6b5e';
  ctx.lineWidth = 2.2;
  ctx.setLineDash([8, 5]);
  ctx.strokeRect(0, -13, len, 26);
  ctx.setLineDash([]);
  ctx.fillStyle = '#ffbf5e99';
  ctx.fillRect(0, -3, len * prog, 6);
  ctx.strokeStyle = '#ffe596';
  ctx.lineWidth = 2;
  const shift = quiet ? 0 : (time * 90) % 44;
  for (let x = 18 + shift; x < len - 16; x += 44) {
    ctx.beginPath();
    ctx.moveTo(x - 7, -6);
    ctx.lineTo(x + 2, 0);
    ctx.lineTo(x - 7, 6);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawRescueHull(
  ctx: CanvasRenderingContext2D,
  e: Pick<EscortState, 'boat' | 'threats' | 'rescued'>,
  { x, y }: Point,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(e.boat.heading);
  if (e.boat.shield > 0 || e.boat.overload > 0) {
    ctx.save();
    ctx.strokeStyle = e.boat.overload > 0 ? '#ff8468' : '#75eaff';
    ctx.fillStyle = e.boat.overload > 0 ? '#fb60321f' : '#71e7ff22';
    ctx.lineWidth = 2.2;
    if (e.boat.overload > 0) ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.ellipse(0, 0, 44, 26, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  // Outer orange rescue hull
  ctx.fillStyle = e.boat.flash > 0 ? '#ffd0c4' : '#f47d38';
  ctx.strokeStyle = '#102436';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(36, 0);
  ctx.quadraticCurveTo(22, -18, -24, -16);
  ctx.lineTo(-32, -10);
  ctx.lineTo(-32, 10);
  ctx.lineTo(-24, 16);
  ctx.quadraticCurveTo(22, 18, 36, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // White inner deck & cabin
  ctx.fillStyle = '#e9f7fb';
  ctx.beginPath();
  ctx.moveTo(25, 0);
  ctx.quadraticCurveTo(14, -11, -22, -10);
  ctx.lineTo(-22, 10);
  ctx.quadraticCurveTo(14, 11, 25, 0);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#1b4a64';
  ctx.fillRect(-6, -8, 17, 16);
  ctx.fillStyle = '#7bf5e6';
  ctx.fillRect(3, -6, 6, 12);
  // Amber beacon lamp + rescued crew pips
  ctx.fillStyle = e.threats.length > 0 ? '#ff6459' : '#ffd86b';
  ctx.beginPath();
  ctx.arc(0, 0, 3.6, 0, Math.PI * 2);
  ctx.fill();
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = i < e.rescued ? '#6ef7b2' : '#355366';
    ctx.beginPath();
    ctx.arc(-15, (i - 1) * 6, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  // Overhead hull HP bar
  const ratio = clamp(e.boat.hp / e.boat.maxHp, 0, 1);
  ctx.fillStyle = '#091928e6';
  ctx.fillRect(x - 32, y - 34, 64, 6);
  ctx.strokeStyle = '#5e8b9ecc';
  ctx.lineWidth = 1;
  ctx.strokeRect(x - 32, y - 34, 64, 6);
  ctx.fillStyle = ratio < 0.35 ? '#ff7262' : '#6cf5c2';
  ctx.fillRect(x - 31, y - 33, 62 * ratio, 4);
  ctx.fillStyle = '#78efff';
  ctx.fillRect(x - 31, y - 38, (62 * e.boat.shield) / e.boat.maxShield, 3);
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
  const dodging = run.dashLeft > 0 || !!run.cablePull;
  const wakeFrom = run.cablePull?.from ?? run.dashFrom;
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
  drawDanger(ctx, view, run.dangerZone, false, run.time, quiet);
  drawDanger(ctx, view, run.warningZone, true, run.time, quiet);
  paintVent(ctx, run, view, quiet);
  ctx.imageSmoothingEnabled = true;
  const visible = (p: Point, m = 105) =>
    p.x >= left - m && p.x <= left + viewW + m && p.y >= top - m && p.y <= top + viewH + m;
  function sprite(name: Sprite, x: number, y: number, height: number, flip = false) {
    drawSprite(ctx, name, x, y, height, flip);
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
  if (run.escort) {
    const e = run.escort;
    const boatAt = pose(e.boat, alpha);
    const activeDest = e.leg < 3 ? e.beacons[e.leg] : e.pier;
    if (e.phase === 'sailing') {
      ctx.save();
      ctx.strokeStyle = '#6beee044';
      ctx.lineWidth = 3;
      ctx.setLineDash([12, 10]);
      ctx.beginPath();
      ctx.moveTo(boatAt.x, boatAt.y);
      ctx.lineTo(activeDest.x, activeDest.y);
      ctx.stroke();
      ctx.restore();
    }
    for (const b of e.beacons) {
      if (!visible(b, b.radius + 40)) continue;
      ctx.save();
      ctx.translate(b.x, b.y);
      const isCurrent = e.leg === b.index && e.phase !== 'arrived';
      const tone =
        b.status === 'rescued'
          ? '#7ef7b8'
          : b.status === 'missed'
            ? '#9aaab4'
            : b.status === 'docking'
              ? e.boat.disruptLeft > 0
                ? '#ff8770'
                : '#6ef7e4'
              : isCurrent
                ? '#ffd770'
                : '#6bc7d6';
      ctx.fillStyle = tone + (b.status === 'docking' ? '22' : '14');
      ctx.beginPath();
      ctx.arc(0, 0, b.status === 'docking' ? b.radius : 56, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = tone + (b.status === 'missed' ? '66' : 'cc');
      ctx.lineWidth = b.status === 'docking' ? 2.6 : 2;
      ctx.setLineDash(b.status === 'rescued' ? [] : [8, 6]);
      ctx.beginPath();
      ctx.arc(0, 0, b.status === 'docking' ? b.radius : 56, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      if (b.status === 'docking') {
        const prog = clamp(e.boarded / e.boardGoal, 0, 1);
        ctx.strokeStyle = e.boat.disruptLeft > 0 ? '#ff8b73' : '#9effc8';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(0, 0, b.radius - 6, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = '#0c2436';
      ctx.strokeStyle = tone;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(0, 0, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.font = '800 12px system-ui';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = '#071828';
      ctx.fillStyle = tone;
      const label =
        b.status === 'docking'
          ? e.boat.disruptLeft > 0
            ? `⚠ 登船受阻 ${tenthsLeft(e.boat.disruptLeft)}s · 窗口剩 ${secondsLeft(e.windowLeft)}s`
            : `登船 ${e.boarded.toFixed(1)}/${e.boardGoal}s · 窗口剩 ${secondsLeft(e.windowLeft)}s`
          : b.status === 'rescued'
            ? `✓ ${b.name} · 已获救`
            : b.status === 'missed'
              ? `${b.name} · 已起锚`
              : `⚑ ${b.name}`;
      const ly = -(b.status === 'docking' ? b.radius + 10 : 66);
      ctx.strokeText(label, 0, ly);
      ctx.fillText(label, 0, ly);
      ctx.restore();
    }
    if (visible(e.pier, e.pier.radius + 45)) {
      ctx.save();
      ctx.translate(e.pier.x, e.pier.y);
      const warnEmpty = e.leg === 3 && e.rescued === 0;
      const pierColor = warnEmpty ? '#ff967d' : '#ffd875';
      ctx.strokeStyle = pierColor + (e.leg === 3 ? 'dd' : '77');
      ctx.fillStyle = pierColor + '16';
      ctx.lineWidth = e.leg === 3 ? 3 : 2;
      ctx.setLineDash([10, 6]);
      ctx.beginPath();
      ctx.arc(0, 0, e.pier.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '800 12.5px system-ui';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = '#071828';
      ctx.fillStyle = pierColor;
      const pierText = warnEmpty
        ? '⚠ 终点码头 · 尚未救起遇险者（0/3）'
        : `⚓ ${e.pier.name} · 已救 ${e.rescued}/3 批`;
      ctx.strokeText(pierText, 0, -e.pier.radius - 10);
      ctx.fillText(pierText, 0, -e.pier.radius - 10);
      ctx.restore();
    }
    for (const t of e.threats) {
      drawBoatLine(ctx, t, boatAt, run.time, quiet);
      if (visible(t.from, 70)) {
        ctx.save();
        ctx.strokeStyle = '#ff6b5e';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(t.from.x, t.from.y, 26, 0, Math.PI * 2);
        ctx.stroke();
        ctx.font = '800 11.5px system-ui';
        ctx.textAlign = 'center';
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#091929';
        ctx.fillStyle = '#ffd27d';
        const tag = `⚠ 撞船 ${tenthsLeft(t.left)}s · 冲刺截停`;
        ctx.strokeText(tag, t.from.x, t.from.y - 33);
        ctx.fillText(tag, t.from.x, t.from.y - 33);
        ctx.restore();
      }
    }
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
  if (dodging) wake(wakeFrom, p, 0.88);
  for (const e of run.effects)
    if (e.kind === 'wake') wake(e, { x: e.tx, y: e.ty }, (0.7 * e.life) / e.length);
  for (const g of run.drops)
    if (visible(g, 15)) {
      const { x, y } = pose(g, alpha);
      const tier = g.tier,
        count = g.value / tier;
      const s = (count >= 25 ? 19 : count >= 7 ? 16 : 13) + (tier > 1 ? 3 : 0);
      ellipse(x, y - 2, s * 0.47, s * 0.44, '#07283ec9');
      if (!quiet) ellipse(x, y + 3, s * 0.6, 3, '#62dfce60');
      const bobY = y + (quiet ? 0 : Math.sin(x + run.time * 4) * 1.7);
      if (tier === 1) sprite('crystal', x, bobY, s);
      else
        ctx.drawImage(
          images['crystal-tiers'],
          (tier - 2) * 32,
          0,
          32,
          32,
          x - s / 2,
          bobY - s * 0.78,
          s,
          s,
        );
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
      if (d.expiresIn > 0 && d.expiresIn <= cargoWarning)
        paintExpiry(ctx, { x, y }, d.expiresIn, quiet);
      if (!quiet) {
        ctx.fillStyle = color;
        ctx.fillRect(x + 13, y - 18 + bob, 5, 1.5);
        ctx.fillRect(x + 15, y - 20 + bob, 1.5, 5);
      }
    }
  drawAttackField(ctx, run, visible);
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
    if (dodging && !quiet) {
      for (let i = 1; i <= 2; i++) {
        ctx.save();
        ctx.globalAlpha = 0.17 * i;
        const t = i / 3;
        sprite(
          'stride-a',
          wakeFrom.x + (p.x - wakeFrom.x) * t,
          wakeFrom.y + (p.y - wakeFrom.y) * t,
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
  const boatPose = run.escort ? pose(run.escort.boat, alpha) : undefined;
  function rescueBoat() {
    if (!run.escort || !boatPose || !visible(boatPose, 75)) return;
    const e = run.escort;
    const { x, y } = boatPose;
    if (e.phase === 'sailing' && !quiet) {
      const back = {
        x: x - Math.cos(e.boat.heading) * 44,
        y: y - Math.sin(e.boat.heading) * 44,
      };
      wake(back, boatAtOr(boatPose), 0.52);
    }
    ellipse(x, y + 7, 34, 13, '#05111dc4');
    drawRescueHull(ctx, e, boatPose);
  }
  function boatAtOr(pt: Point) {
    return pt;
  }
  let boatPainted = !boatPose;
  const alerts: { x: number; y: number; flip: boolean; tier: number }[] = [];
  let heroPainted = false;
  for (const f of figures) {
    const { x, y } = pose(f, alpha);
    if (!boatPainted && boatPose && y >= boatPose.y) {
      rescueBoat();
      boatPainted = true;
    }
    if (!heroPainted && y >= p.y) {
      hero();
      heroPainted = true;
    }
    const size = enemies[f.kind].size;
    ellipse(x, y + 4, size * 0.29, size * 0.1, '#06101ab3');
    const bob = quiet ? 0 : Math.sin(f.age * (f.kind === 'rate' ? 10 : 4) + f.seed) * 1.8;
    const flip = f.mail?.facingLeft ?? flipEnemy(f.kind, x, p.x);
    if (f.mail) drawMailFish(ctx, images.packet, x, y + bob, size + 5, flip);
    else sprite(f.kind, x, y + bob, size, flip);
    if (f.exposed > 0) {
      ctx.save();
      ctx.strokeStyle = '#c6ffda';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([7, 4]);
      ctx.beginPath();
      ctx.ellipse(f.x, f.y, enemies[f.kind].radius + 8, 12, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    drawSleeve(ctx, f.kind, f.tuning.tier, x, y + bob);
    if (f.flash > 0.035) {
      ctx.strokeStyle = '#fff0b0ce';
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.arc(x, y - size * 0.23, enemies[f.kind].radius + 2, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (f.waveState === 2)
      drawWaveStun(
        ctx,
        clamp(x, left + 13, left + viewW - 13),
        Math.max(top + 16, y - size * 0.65),
        run.time,
      );
    if (beeBraking(f, run.hazards)) alerts.push({ x, y: y + bob, flip, tier: f.tuning.tier });
    if (isMajor(f.kind)) {
      ctx.fillStyle = '#151525';
      ctx.fillRect(x - 23, y - size * 0.82, 46, 3);
      ctx.fillStyle = isBoss(f.kind) ? '#e4a4ff' : '#ffc16b';
      ctx.fillRect(x - 23, y - size * 0.82, 46 * clamp(f.hp / f.maxHp, 0, 1), 3);
      if (f.shield) {
        ctx.fillStyle = '#78edff';
        ctx.fillRect(x - 23 + (46 * f.hp) / f.maxHp, y - size * 0.82, (46 * f.shield) / f.maxHp, 3);
      }
    } else if ((isHeavy(f.kind) && f.hp < f.maxHp) || (!f.mail && f.waveState)) {
      ctx.fillStyle = '#162738';
      ctx.fillRect(x - 15, y - size * 0.84, 30, 2.5);
      ctx.fillStyle = '#9cd7cc';
      ctx.fillRect(x - 15, y - size * 0.84, (30 * f.hp) / f.maxHp, 2.5);
    }
  }
  // Other sprites can cover the bee, so composite the soft warning over the crowd.
  for (const a of alerts) {
    drawBeeAlert(ctx, a.x, a.y, a.flip);
    drawSleeve(ctx, 'rate', a.tier, a.x, a.y);
  }
  if (!boatPainted) rescueBoat();
  if (!heroPainted) hero();
  if (!dodging) {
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
    const mailSpeech = e.kind === 'mailSpeech';
    const callout = e.kind === 'callout' || e.kind === 'bark' || mailSpeech;
    const steamBark = e.kind === 'bark' && run.steamBarkUntil > run.time;
    if (e.kind === 'wake' || !visible(e) || (quiet && (e.kind === 'text' || callout) && !steamBark))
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
    } else if (callout) {
      ctx.font = '900 14px system-ui';
      ctx.textAlign = 'center';
      const half = ctx.measureText(e.text).width / 2 + 9;
      const rise = (1 - ratio) * 15;
      let x = e.x,
        y = e.y - (e.kind === 'bark' || mailSpeech ? 80 : 54) - rise;
      if (mailSpeech) {
        x = clamp(x, left + half + 6, left + viewW - half - 6);
        if (y < top + 24) y = e.y + 38;
      }
      ctx.translate(x, y);
      ctx.rotate(-0.055);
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
  drawShieldWaves(ctx, run.shieldWaves, run.time, view);
  for (const f of run.majors) {
    if (f.hp <= 0 || !f.shield || f.flashShieldLeft <= 0 || !visible(f)) continue;
    const at = pose(f, alpha);
    drawFlashShield(ctx, at.x, at.y, enemies[f.kind].size, f.flashShieldLeft);
  }
  paintCable(ctx, run, p, view);
  drawCounterTargets(ctx, run);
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
  const edgeArrow = (target: Point, color: string, label: string) => {
    const mx = clamp(target.x, left + 42, left + viewW - 42),
      my = clamp(target.y, top + 86, top + viewH - 38);
    const ang = Math.atan2(target.y - my, target.x - mx);
    ctx.save();
    ctx.translate(mx, my);
    ctx.save();
    ctx.rotate(ang);
    ctx.fillStyle = color;
    ctx.strokeStyle = '#071828';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(11, 0);
    ctx.lineTo(-6, -7);
    ctx.lineTo(-3, 0);
    ctx.lineTo(-6, 7);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    ctx.font = '800 11px system-ui';
    ctx.textAlign = mx > left + viewW - 95 ? 'right' : mx < left + 95 ? 'left' : 'center';
    const tx = mx > left + viewW - 95 ? -13 : mx < left + 95 ? 13 : 0;
    const ty = tx === 0 ? (my > top + viewH - 70 ? -13 : 19) : 4;
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#071828';
    ctx.fillStyle = color;
    ctx.strokeText(label, tx, ty);
    ctx.fillText(label, tx, ty);
    ctx.restore();
  };
  const courier = run.mailFish;
  if (courier?.mail) {
    const at = pose(courier, alpha);
    if (visible(at, -18)) {
      drawMailLabel(
        ctx,
        courier,
        run.time,
        clamp(at.x, left + 47, left + viewW - 47),
        Math.max(top + 18, at.y - 48),
      );
    } else {
      edgeArrow(at, '#ffcd89', mailLabel(courier.mail, courier.tuning.tier, run.time));
    }
  }
  if (run.escort && boatPose) {
    const e = run.escort;
    if (!visible(boatPose, -18)) {
      const alert = e.threats.length > 0 || e.boat.overload > 0;
      edgeArrow(
        boatPose,
        alert ? '#ff7b6b' : '#7af7e4',
        e.boat.overload > 0
          ? '过载 ' + tenthsLeft(e.boat.overload) + 's'
          : `救援艇 ${Math.ceil((e.boat.hp / e.boat.maxHp) * 100)}%`,
      );
    }
    const dest = e.leg < 3 ? e.beacons[e.leg] : e.pier;
    if (!visible(dest, -18) && Math.hypot(dest.x - boatPose.x, dest.y - boatPose.y) > 95) {
      edgeArrow(dest, '#ffd875', e.leg < 3 ? `航标 ${e.leg + 1}` : '终点码头');
    }
    for (const t of e.threats) {
      if (!visible(t.from, -14)) {
        edgeArrow(t.from, '#ff685c', `⚠ 撞船 ${tenthsLeft(t.left)}s`);
      }
    }
  }
  ctx.restore();
}
