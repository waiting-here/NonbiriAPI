import type { Device } from './device';
import type { Box, Layout } from './layout';
import type { Point } from './types';

const tile = {
  glow: 0,
  star: 1,
  streak: 2,
  arc: 3,
  wake: 4,
  petal: 5,
  hoof: 6,
  fleck: 7,
  crescent: 8,
  droplet: 9,
  ram: 10,
};
export type Shape = keyof typeof tile;
const resolution = 192;
const capacity = 448;

const vertex = `
attribute vec4 point;
attribute vec4 tint;
varying vec2 uv;
varying vec4 ink;
void main(){
  gl_Position=vec4(point.xy,0.,1.);
  uv=point.zw;
  ink=vec4(tint.rgb*tint.a,tint.a);
}
`;
const fragment = `
precision mediump float;
varying vec2 uv;
varying vec4 ink;
uniform sampler2D atlas;
void main(){gl_FragColor=texture2D(atlas,uv)*ink;}
`;

// Draw each brush once. Reuse a small sheet even on high-density displays.
// The large tile carries the artist's drawing of the ram in the fireworks.
function brushes(ram?: HTMLImageElement) {
  const sheet = document.createElement('canvas');
  sheet.width = sheet.height = resolution * 4;
  const ctx = sheet.getContext('2d');
  if (!ctx) throw new Error('renderer-unavailable');
  ctx.scale(resolution / 100, resolution / 100);
  const paint = (name: Shape, draw: () => void) => {
    const n = tile[name];
    ctx.save();
    ctx.translate(100 * (n % 4) + 50, 100 * Math.floor(n / 4) + 50);
    ctx.fillStyle = ctx.strokeStyle = '#fff';
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath();
    draw();
    ctx.restore();
  };
  const fading = (a: number, b: number, c: number, d: number) => {
    const gradient = ctx.createLinearGradient(a, b, c, d);
    gradient.addColorStop(0, '#fff0');
    gradient.addColorStop(0.43, '#ffff');
    gradient.addColorStop(1, '#fff0');
    return gradient;
  };
  paint('glow', () => {
    const fade = ctx.createRadialGradient(0, 0, 0, 0, 0, 49);
    fade.addColorStop(0, '#fff');
    fade.addColorStop(0.2, '#ffffffab');
    fade.addColorStop(0.48, '#ffffff38');
    fade.addColorStop(1, '#fff0');
    ctx.fillStyle = fade;
    ctx.fillRect(-49, -49, 98, 98);
  });
  paint('star', () => {
    ctx.shadowBlur = 7;
    ctx.shadowColor = '#fff';
    ctx.moveTo(0, -46);
    for (let i = 0; i < 4; i++) {
      ctx.bezierCurveTo(5, -10, 7, -4, 46, 0);
      ctx.rotate(Math.PI / 2);
    }
    ctx.fill();
  });
  paint('streak', () => {
    const fade = ctx.createLinearGradient(-49, 0, 49, 0);
    fade.addColorStop(0, '#fff0');
    fade.addColorStop(0.85, '#fff');
    fade.addColorStop(1, '#fffe');
    ctx.fillStyle = fade;
    ctx.moveTo(-48, 0);
    ctx.lineTo(30, -10);
    ctx.quadraticCurveTo(52, 0, 30, 10);
    ctx.closePath();
    ctx.fill();
  });
  paint('arc', () => {
    ctx.strokeStyle = fading(0, -37, 0, 37);
    ctx.lineWidth = 2.34;
    ctx.arc(0, 0, 42, -1.3, 1.3);
    ctx.stroke();
  });
  paint('wake', () => {
    ctx.strokeStyle = fading(-48, 0, 48, 0);
    ctx.lineWidth = 4;
    ctx.moveTo(-48, -10);
    ctx.bezierCurveTo(-41, 36, 26, 50, 48, -13);
    ctx.stroke();
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(-28, -4);
    ctx.bezierCurveTo(-21, 22, 18, 26, 34, 3);
    ctx.stroke();
  });
  paint('petal', () => {
    const color = ctx.createLinearGradient(-8, -30, 3, 45);
    color.addColorStop(0, '#fff');
    color.addColorStop(0.57, '#fff2ef');
    color.addColorStop(1, '#d88a85');
    ctx.fillStyle = color;
    ctx.moveTo(1, 44);
    ctx.bezierCurveTo(-54, 4, -23, -51, -7, -37);
    ctx.quadraticCurveTo(0, -29, 1, -35);
    ctx.bezierCurveTo(27, -57, 54, 4, 1, 44);
    ctx.fill();
    ctx.strokeStyle = '#fff8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(1, 36);
    ctx.quadraticCurveTo(12, 11, 6, -22);
    ctx.stroke();
  });
  paint('hoof', () => {
    for (let toe = 0; toe < 2; toe++) {
      ctx.beginPath();
      ctx.moveTo(3, -36);
      ctx.quadraticCurveTo(36, 6, 16, 26);
      ctx.quadraticCurveTo(-1, 39, 5, 10);
      ctx.closePath();
      ctx.fill();
      ctx.scale(-1, 1);
    }
  });
  paint('fleck', () => {
    ctx.ellipse(0, 0, 32, 33, -0.32, 0, 2 * Math.PI);
    ctx.fill();
  });
  paint('crescent', () => {
    ctx.strokeStyle = fading(-48, 0, 48, 0);
    ctx.lineWidth = 2.4;
    ctx.moveTo(-47, 17);
    ctx.bezierCurveTo(-24, -21, 16, -32, 46, 14);
    ctx.stroke();
  });
  paint('droplet', () => {
    ctx.fillStyle = '#fff7';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 4;
    ctx.moveTo(0, -43);
    ctx.bezierCurveTo(3, -20, 23, -9, 20, 15);
    ctx.bezierCurveTo(15, 50, -27, 42, -22, 12);
    ctx.quadraticCurveTo(-22, -5, 0, -43);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(-10, 14, 6, 0, Math.PI * 2);
    ctx.fill();
  });
  if (ram)
    paint('ram', () => {
      ctx.drawImage(ram, -49, -49, 198, 198);
    });
  const points: Point[] = [];
  if (ram) {
    const d = 2 * resolution;
    const pixels = ctx.getImageData(d, d, d, d).data;
    // Choose points on actual flecks of gold, never the empty sky in between.
    for (let y = 0; y < d; y += 11)
      for (let x = 0; x < d; x += 11) {
        let best = 90,
          choice = -1;
        for (let j = y; j < y + 11 && j < d; j++)
          for (let i = x; i < x + 11 && i < d; i++) {
            const n = j * d + i,
              alpha = pixels[4 * n + 3];
            if (alpha > best) {
              best = alpha;
              choice = n;
            }
          }
        if (choice >= 0) points.push([(choice % d) / d - 0.5, Math.floor(choice / d) / d - 0.5]);
      }
  }
  const firework = points.filter((_, i) => i % Math.ceil(points.length / 72) === 0);
  return { sheet, firework };
}

export type Sprites = ReturnType<typeof sprites>;
export function sprites(gpu: Device, ram?: HTMLImageElement) {
  const { gl } = gpu;
  const shader = gpu.program(vertex, fragment);
  const { sheet: page, firework } = brushes(ram);
  const atlas = gpu.texture(page);
  page.width = page.height = 0;
  const vertices = new Float32Array(capacity * 4 * 8);
  const indices = new Uint16Array(capacity * 6);
  for (let i = 0; i < capacity; i++) {
    const j = i * 4;
    indices.set([j, j + 1, j + 2, j, j + 2, j + 3], i * 6);
  }
  const mesh = gpu.mesh({ vertices, indices }, true);
  shader.use();
  gl.uniform1i(shader.at('atlas'), 0);
  let count = 0;
  function draw() {
    if (!count) return;
    shader.use();
    atlas();
    shader.bind(mesh.vbo, [
      ['point', 4],
      ['tint', 4],
    ]);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices.subarray(0, count * 32));
    mesh.draw(count * 6);
    count = 0;
  }
  function plane(layout: Layout, box: Box, size: Point) {
    const sx = box.width / size[0],
      sy = box.height / size[1];
    return function stamp(
      name: Shape,
      x: number,
      y: number,
      w: number,
      h: number,
      radians: number,
      color: number,
      alpha: number,
    ) {
      if (alpha < 0.003 || !w || !h) return;
      const cx = box.left + x * sx,
        cy = box.top + y * sy;
      const max = Math.max(Math.abs(w) * sx, Math.abs(h) * sy);
      if (cx + max < 0 || cy + max < 0 || cx - max > layout.width || cy - max > layout.height)
        return;
      if (count >= capacity) draw();
      const n = tile[name];
      const u = (n % 4) * 0.25,
        v = Math.floor(n / 4) * 0.25;
      const span = name === 'ram' ? 0.5 : 0.25;
      const c = Math.cos(radians) * 0.5,
        s = Math.sin(radians) * 0.5;
      let j = count++ * 32;
      for (let i = 0; i < 4; i++) {
        const right = i === 1 || i === 2,
          down = i > 1;
        const dx = right ? w : -w,
          dy = down ? h : -h;
        vertices[j++] = ((cx + (dx * c - dy * s) * sx) * 2) / layout.width - 1;
        vertices[j++] = 1 - ((cy + (dx * s + dy * c) * sy) * 2) / layout.height;
        vertices[j++] = u + (right ? span : 0);
        vertices[j++] = v + (down ? span : 0);
        vertices[j++] = ((color >> 16) & 255) / 255;
        vertices[j++] = ((color >> 8) & 255) / 255;
        vertices[j++] = (color & 255) / 255;
        vertices[j++] = Math.min(1, alpha);
      }
    };
  }
  return { plane, draw, firework };
}
export type Stamp = ReturnType<Sprites['plane']>;
