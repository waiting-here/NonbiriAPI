import type { ChristmasCard } from './motion';

// Lamp cores in the common 1024 × 1536 room plate. The mask also includes
// pale ceiling trim, so a procedural row would light the wood instead.
const bulbs = [
  [37, 116],
  [85, 120],
  [128, 147],
  [172, 106],
  [229, 116],
  [264, 94],
  [325, 65],
  [390, 77],
  [420, 114],
  [479, 87],
  [528, 94],
  [572, 120],
  [610, 99],
  [649, 77],
  [731, 91],
  [818, 32],
  [891, 45],
  [921, 79],
  [978, 87],
  [1012, 42],
] as const;

/** Weather and light are painted behind the character, through registered material masks. */
export function createChristmasEnvironment(windows: HTMLImageElement, lamps: HTMLImageElement) {
  const layer = document.createElement('canvas');
  const context = layer.getContext('2d')!;
  return {
    paint(output: CanvasRenderingContext2D, time: number, width: number, height: number) {
      if (layer.width !== width || layer.height !== height) {
        layer.width = width;
        layer.height = height;
      }
      const sx = width / 1024,
        sy = height / 1536;
      context.clearRect(0, 0, width, height);
      context.save();
      context.scale(sx, sy);
      // Several depths: falling snow has a drifting trajectory, not an oscillating backdrop.
      for (let i = 0; i < 68; i++) {
        const depth = 0.35 + (i % 5) * 0.16,
          speed = 18 + depth * 30;
        const y = 145 + ((i * 89.71 + time * speed) % 640);
        const gust = Math.sin(time * 0.31 + i * 0.07) * 13 + Math.sin(time * 0.73 - y * 0.006) * 5;
        const x = ((i * 137.13 + time * (5 + depth * 3) + gust) % 1100) - 30;
        context.globalAlpha = 0.22 + depth * 0.34;
        context.fillStyle = '#e5f2ff';
        context.beginPath();
        context.ellipse(x, y, 1 + depth * 1.2, 1.4 + depth * 1.7, 0.2, 0, Math.PI * 2);
        context.fill();
      }
      // One brief distant streak, with a long quiet interval, remains outside the windows.
      const event = (time + 8) % 37,
        u = (event - 16) / 1.6;
      if (u > 0 && u < 1) {
        const x = 205 - u * 165,
          y = 193 + u * 70;
        const trail = context.createLinearGradient(x, y, x + 35, y - 15);
        trail.addColorStop(0, 'rgba(221,241,255,.65)');
        trail.addColorStop(1, 'rgba(221,241,255,0)');
        context.globalAlpha = Math.sin(Math.PI * u) ** 2;
        context.strokeStyle = trail;
        context.lineWidth = 1.6;
        context.beginPath();
        context.moveTo(x, y);
        context.lineTo(x + 35, y - 15);
        context.stroke();
      }
      context.restore();
      context.globalCompositeOperation = 'destination-in';
      context.drawImage(windows, 0, 0, width, height);
      context.globalCompositeOperation = 'source-over';
      output.drawImage(layer, 0, 0);
      context.clearRect(0, 0, width, height);
      context.save();
      context.scale(sx, sy);
      // A wave runs across the garland and recedes. The idle bulbs stay warm.
      const chase = time % 29.7;
      for (let i = 0; i < bulbs.length; i++) {
        const [x, y] = bulbs[i];
        const age = chase - 1.1 - i * 0.19;
        const flash = age > 0 && age < 1.65 ? Math.sin((Math.PI * age) / 1.65) ** 2 : 0;
        const pulse = 0.5 + 0.5 * Math.sin(time * (0.58 + 0.044 * (i % 5)) - i * 0.91);
        const r = 17 + 9 * flash + 2 * pulse;
        const glow = context.createRadialGradient(x, y, 0, x, y, r);
        glow.addColorStop(0, 'rgba(255,236,164,.96)');
        glow.addColorStop(0.26, 'rgba(255,195,91,.68)');
        glow.addColorStop(1, 'rgba(255,155,58,0)');
        context.globalAlpha = 0.08 + 0.19 * pulse * pulse + 0.56 * flash;
        context.fillStyle = glow;
        context.fillRect(x - r, y - r, 2 * r, 2 * r);
      }
      context.restore();
      context.globalCompositeOperation = 'destination-in';
      context.drawImage(lamps, 0, 0, width, height);
      context.globalCompositeOperation = 'source-over';
      output.save();
      output.globalCompositeOperation = 'screen';
      output.drawImage(layer, 0, 0);
      output.restore();
    },
    dispose() {
      layer.width = layer.height = 0;
    },
  };
}

/** Small narrative detail stays inside the held glass; its shell, hand and whale remain intact. */
export function paintChristmasDetail(
  output: CanvasRenderingContext2D,
  id: ChristmasCard,
  time: number,
  width: number,
  height: number,
) {
  if (id !== 't-deepseek') return;
  output.save();
  output.scale(width / 1024, height / 1536);
  output.beginPath();
  output.arc(733, 523, 43, 0, Math.PI * 2);
  output.clip();
  // The snow swirls around the little whale as DeepSeek leans in. Let it
  // settle before the next glance, fading out above the gold bow on the base.
  const age = (time % 17.6) - 0.45;
  const swirl = age > 0 && age < 4.8 ? Math.sin((Math.PI * age) / 4.8) ** 2 : 0;
  for (let i = 0; i < 13; i++) {
    const angle = i * 2.399 + time * 0.14 + swirl * (0.54 + 0.24 * (i % 4)),
      r = 12 + (i % 4) * 8;
    const fall = (i * 13 + time * (4 + (i % 3))) % 72;
    const depth = Math.sin((Math.PI * fall) / 72);
    const x = 733 + Math.sin(angle) * r,
      y = 482 + fall - swirl * depth * (8 + 5 * Math.cos(angle));
    const rim = Math.max(0, Math.min(1, (43 - Math.hypot(x - 733, y - 523)) / 5, (550 - y) / 7));
    output.globalAlpha = (0.53 + 0.25 * swirl) * depth * rim;
    output.fillStyle = '#f3f7ff';
    output.beginPath();
    output.arc(x, y, 0.8 + (i % 3) * 0.35, 0, Math.PI * 2);
    output.fill();
  }
  output.restore();
}
