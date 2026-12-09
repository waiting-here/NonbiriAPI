import { hatchRadius, world } from './content';
import type { cameraBounds, Point } from './camera';

type View = ReturnType<typeof cameraBounds>;
const { width, height } = world;
const cx = width / 2,
  cy = height / 2;
const tileSpan = 248;
const turn = Math.PI * 2;

function segment(path: Path2D, x: number, y: number, tx: number, ty: number) {
  path.moveTo(x, y);
  path.lineTo(tx, ty);
}

function arc(path: Path2D, x: number, y: number, radius: number, from = 0, to = turn) {
  path.moveTo(x + Math.cos(from) * radius, y + Math.sin(from) * radius);
  path.arc(x, y, radius, from, to);
}

// Floor paint for the loading ramps, server banks, cargo berths and dry dock.
function quayMarks() {
  const loading = new Path2D();
  for (let i = -1; i <= 1; i++) {
    const x = i * 34;
    loading.moveTo(x - 24, -24);
    loading.lineTo(x - 7, -24);
    loading.lineTo(x + 16, 0);
    loading.lineTo(x - 7, 24);
    loading.lineTo(x - 24, 24);
    loading.lineTo(x - 1, 0);
    loading.closePath();
  }
  const circuits = new Path2D();
  for (let i = 0; i < 4; i++) {
    const y = i * 11 - 13,
      reach = i % 2 ? 98 : 72;
    circuits.moveTo(-reach, y + 17);
    circuits.lineTo(-25 + i * 4, y + 17);
    circuits.lineTo(6 + i * 4, y - 14);
    circuits.lineTo(reach - 10, y - 14);
    circuits.rect(reach - 10, y - 17, 6, 6);
  }
  const berth = new Path2D();
  for (let i = 0; i < 4; i++) {
    const a = (i * turn) / 4;
    arc(berth, 0, 0, 48, a + 0.13, a + 1.2);
    arc(berth, 0, 0, 42, a + 0.23, a + 0.78);
  }
  for (const x of [-15, 0, 15]) segment(berth, x - 6, 11, x + 6, -11);
  const tail = new Path2D(
    'M0 17 C-8 -4 -31 -13 -58 -15 Q-39 18 -8 16 L-2 27 L5 27 L8 14 Q37 11 55 -20 C28 -17 12 -11 0 6 Z',
  );
  const swells = new Path2D();
  for (const y of [29, 37]) {
    swells.moveTo(-82, y);
    for (let x = -82; x < 78; x += 32)
      swells.bezierCurveTo(x + 12, y - 8, x + 20, y + 8, x + 32, y);
  }
  return [
    { wash: '#1d9a9220', ink: '#67bac055', solid: loading, line: new Path2D() },
    { wash: '#7954ad22', ink: '#a591cc6e', solid: new Path2D(), line: circuits },
    { wash: '#996d2d1e', ink: '#c0a36865', solid: new Path2D(), line: berth },
    { wash: '#197b9b22', ink: '#6fb7c263', solid: tail, line: swells },
  ].map((mark, index) => {
    const x = (index % 2) * cx,
      y = Math.floor(index / 2) * cy;
    const solid = new Path2D(),
      line = new Path2D(),
      bays = new Path2D();
    const fittings: Point[] = [];
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 4; col++) {
        const mx = ((col + 0.5) * cx) / 4 + x,
          my = ((row + 0.5) * cy) / 3 + y;
        if ((col + row) % 2 === 0) {
          const transform = new DOMMatrix().translate(mx, my);
          solid.addPath(mark.solid, transform);
          line.addPath(mark.line, transform);
        } else {
          fittings.push({ x: mx, y: my });
        }
        // Painted L-corners leave open floor between the berths.
        for (const dx of [-1, 1])
          for (const dy of [-1, 1]) {
            const bx = mx + dx * 136,
              by = my + dy * 84;
            bays.moveTo(bx - dx * 34, by);
            bays.lineTo(bx, by);
            bays.lineTo(bx, by - dy * 14);
          }
      }
    }
    return { x, y, index, wash: mark.wash, ink: mark.ink, solid, line, bays, fittings };
  });
}

function quayHardware() {
  const rails = new Path2D(),
    studs = new Path2D(),
    rim = new Path2D();
  for (const sign of [-1, 1]) {
    const y = cy + sign * 17,
      x = cx + sign * 17;
    segment(rails, 4, y, cx - hatchRadius, y);
    segment(rails, cx + hatchRadius, y, width - 4, y);
    segment(rails, x, 4, x, cy - hatchRadius);
    segment(rails, x, cy + hatchRadius, x, height - 4);
    for (let i = 44; i < width; i += 64) {
      if (Math.abs(i - cx) > hatchRadius + 9) studs.rect(i, y - 1.1, 7, 2.2);
    }
    for (let i = 44; i < height; i += 64) {
      if (Math.abs(i - cy) > hatchRadius + 9) studs.rect(x - 1.1, i, 2.2, 7);
    }
  }
  for (let i = 15; i < width - 10; i += 29) {
    segment(rim, i, 5, i + 5, 11);
    segment(rim, i, height - 5, i + 5, height - 11);
  }
  for (let i = 15; i < height - 10; i += 29) {
    segment(rim, 5, i, 11, i + 5);
    segment(rim, width - 5, i, width - 11, i + 5);
  }
  const hatch = new Path2D(),
    bezel = new Path2D(),
    bolts = new Path2D(),
    inlays = new Path2D();
  arc(hatch, cx, cy, hatchRadius);
  for (const r of [hatchRadius - 10, hatchRadius - 2, hatchRadius + 2]) arc(bezel, cx, cy, r);
  for (let i = 0; i < 40; i++) {
    const a = ((i + 0.5) * turn) / 40,
      r = hatchRadius - 6;
    arc(bolts, cx + Math.cos(a) * r, cy + Math.sin(a) * r, 1.3);
  }
  for (let i = 0; i < 8; i++) {
    const a = (i * turn) / 8;
    arc(inlays, cx, cy, hatchRadius - 5.8, a - 0.07, a + 0.07);
  }
  return { rails, studs, rim, hatch, bezel, bolts, inlays };
}

function createDeck(plates: HTMLImageElement, crest: HTMLImageElement, fixtures: HTMLImageElement) {
  const districts = quayMarks();
  const { rails, studs, rim, hatch, bezel, bolts, inlays } = quayHardware();
  const cellW = fixtures.naturalWidth / 2,
    cellH = fixtures.naturalHeight / 2;
  const fittingW = 144,
    fittingH = (fittingW * cellH) / cellW;
  let pattern: CanvasPattern | null = null;
  return (ctx: CanvasRenderingContext2D, view: View) => {
    if (!pattern) {
      pattern = ctx.createPattern(plates, 'repeat');
      pattern?.setTransform(
        new DOMMatrix().scale(tileSpan / plates.naturalWidth, tileSpan / plates.naturalHeight),
      );
    }
    const left = Math.max(0, view.left - 8),
      top = Math.max(0, view.top - 8);
    const right = Math.min(width, view.right + 8),
      bottom = Math.min(height, view.bottom + 8);
    ctx.fillStyle = pattern ?? '#223548';
    ctx.fillRect(left, top, right - left, bottom - top);
    for (const d of districts) {
      if (right < d.x || left > d.x + cx || bottom < d.y || top > d.y + cy) continue;
      ctx.fillStyle = d.wash;
      ctx.fillRect(d.x, d.y, cx, cy);
      ctx.fillStyle = d.ink;
      ctx.strokeStyle = d.ink;
      ctx.fill(d.solid);
      ctx.lineWidth = 2.2;
      ctx.stroke(d.line);
      ctx.lineWidth = 1;
      ctx.stroke(d.bays);
      for (const p of d.fittings) {
        if (
          p.x + fittingW / 2 < left ||
          p.x - fittingW / 2 > right ||
          p.y + fittingH / 2 < top ||
          p.y - fittingH / 2 > bottom
        )
          continue;
        ctx.drawImage(
          fixtures,
          (d.index % 2) * cellW,
          Math.floor(d.index / 2) * cellH,
          cellW,
          cellH,
          p.x - fittingW / 2,
          p.y - fittingH / 2,
          fittingW,
          fittingH,
        );
      }
    }
    ctx.strokeStyle = '#0b1826';
    ctx.lineWidth = 7;
    ctx.stroke(rails);
    ctx.strokeStyle = '#577079';
    ctx.lineWidth = 2.3;
    ctx.stroke(rails);
    ctx.fillStyle = '#b0c2ae';
    ctx.fill(studs);
    if (
      left <= cx + hatchRadius + 5 &&
      right >= cx - hatchRadius - 5 &&
      top <= cy + hatchRadius + 5 &&
      bottom >= cy - hatchRadius - 5
    ) {
      ctx.save();
      ctx.clip(hatch);
      ctx.fillStyle = pattern ?? '#223548';
      ctx.fillRect(cx - hatchRadius, cy - hatchRadius, hatchRadius * 2, hatchRadius * 2);
      ctx.restore();
      ctx.fillStyle = '#18384490';
      ctx.fill(hatch);
      ctx.strokeStyle = '#13232e';
      ctx.lineWidth = 14;
      ctx.stroke(hatch);
      ctx.strokeStyle = '#9b947b';
      ctx.lineWidth = 1.6;
      ctx.stroke(bezel);
      ctx.fillStyle = '#93a7a7';
      ctx.fill(bolts);
      ctx.strokeStyle = '#62b5ba';
      ctx.lineWidth = 2.8;
      ctx.stroke(inlays);
      const w = 210,
        h = (w * crest.naturalHeight) / crest.naturalWidth;
      ctx.globalAlpha = 0.4;
      ctx.drawImage(crest, cx - w / 2, cy - h / 2, w, h);
      ctx.globalAlpha = 1;
    }
    if (left < 14 || top < 14 || right > width - 14 || bottom > height - 14) {
      ctx.strokeStyle = '#45646c';
      ctx.lineWidth = 2;
      ctx.strokeRect(2, 2, width - 4, height - 4);
      ctx.strokeRect(13, 13, width - 26, height - 26);
      ctx.strokeStyle = '#9d936e';
      ctx.lineWidth = 3;
      ctx.stroke(rim);
    }
  };
}

// Draw on the live canvas so a stationary camera sees both the warning and the changeover.
export function drawDanger(
  ctx: CanvasRenderingContext2D,
  view: View,
  zone: number,
  warning: boolean,
  time: number,
  quiet: boolean,
) {
  if (zone < 0) return;
  const x = (zone % 2) * cx,
    y = Math.floor(zone / 2) * cy;
  const left = Math.max(view.left - 8, x),
    right = Math.min(view.right + 8, x + cx);
  const top = Math.max(view.top - 8, y),
    bottom = Math.min(view.bottom + 8, y + cy);
  if (right <= left || bottom <= top) return;
  const glow = warning && !quiet ? 0.8 + 0.2 * Math.cos(time * Math.PI * 2) : 1;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, cx, cy);
  ctx.clip();
  ctx.beginPath();
  ctx.rect(x, y, cx, cy);
  ctx.moveTo(cx + hatchRadius, cy);
  ctx.arc(cx, cy, hatchRadius, 0, turn);
  ctx.clip('evenodd');
  ctx.globalAlpha = glow;
  ctx.fillStyle = warning ? '#ffb52c34' : '#ea153b46';
  ctx.fillRect(left, top, right - left, bottom - top);
  ctx.beginPath();
  for (let i = Math.floor((left + top) / 42) * 42; i < right + bottom; i += 42) {
    ctx.moveTo(i - top, top);
    ctx.lineTo(i - bottom, bottom);
  }
  ctx.strokeStyle = warning ? '#ffd95750' : '#ff566636';
  ctx.lineWidth = warning ? 9 : 5;
  ctx.stroke();
  ctx.strokeStyle = warning ? '#ffdd66' : '#ff5465';
  ctx.lineWidth = 7;
  if (warning) ctx.setLineDash([13, 7]);
  ctx.strokeRect(x, y, cx, cy);
  ctx.beginPath();
  ctx.arc(cx, cy, hatchRadius, 0, turn);
  ctx.stroke();
  ctx.restore();
}

export function createDeckLayer(
  layer: HTMLCanvasElement,
  plates: HTMLImageElement,
  crest: HTMLImageElement,
  fixtures: HTMLImageElement,
) {
  const draw = createDeck(plates, crest, fixtures);
  const ctx = layer.getContext('2d', { alpha: false })!;
  let width = 0,
    height = 0,
    scaleX = 0,
    scaleY = 0,
    left = 0,
    top = 0;
  let lastX = NaN,
    lastY = NaN;
  return (front: HTMLCanvasElement, view: View, px: number, py: number) => {
    const w = front.width,
      h = front.height,
      sx = w / (view.right - view.left),
      sy = h / (view.bottom - view.top);
    const resized =
      w !== width || h !== height || Math.abs(sx - scaleX) > 1e-6 || Math.abs(sy - scaleY) > 1e-6;
    if (resized) {
      width = w;
      height = h;
      scaleX = sx;
      scaleY = sy;
      const pad = Math.ceil(Math.min(w, h) * 0.14);
      layer.width = w + 2 * pad;
      layer.height = h + 2 * pad;
      layer.style.width = (100 * layer.width) / w + '%';
      layer.style.height = (100 * layer.height) / h + '%';
      lastX = lastY = NaN;
    }
    if (
      resized ||
      px < left ||
      py < top ||
      px + w > left + layer.width ||
      py + h > top + layer.height
    ) {
      left = px - (layer.width - w) / 2;
      top = py - (layer.height - h) / 2;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#081c29';
      ctx.fillRect(0, 0, layer.width, layer.height);
      ctx.setTransform(sx, 0, 0, sy, -left, -top);
      ctx.imageSmoothingQuality = 'high';
      draw(ctx, {
        left: left / sx,
        top: top / sy,
        right: (left + layer.width) / sx,
        bottom: (top + layer.height) / sy,
      });
    }
    const x = (100 * (left - px)) / layer.width,
      y = (100 * (top - py)) / layer.height;
    if (x !== lastX || y !== lastY) {
      layer.style.transform = 'translate3d(' + x + '%,' + y + '%,0)';
      lastX = x;
      lastY = y;
    }
  };
}
