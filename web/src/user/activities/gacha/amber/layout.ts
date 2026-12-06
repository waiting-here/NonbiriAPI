import { amber } from './config';
import { portraitView } from '../portrait';

export function amberAppearancePlacement(width: number, height: number) {
  const desktop = width >= 1024;
  const reserve = width >= 1280 ? Math.max(288, Math.min(544, width * 0.28)) : Infinity;
  const rightPad = Math.max(16, Math.min(48, (width - 1440) * 0.06 + 16));
  const heroHeight = desktop
    ? Math.min(height * 0.72, ((reserve - rightPad) * 1516) / 1037)
    : height * 0.75;
  const heroWidth = (heroHeight * 1037) / 1516;
  // The open book reaches x = 1036 / 1037 (99.9% of the plate); keep its right edge
  // inside the viewport while keeping the left staff edge outside the desktop content column.
  const center = desktop
    ? width - Math.max(heroWidth / 2 + rightPad, Math.min(180, (width - 1184) / 4))
    : width * 0.6;
  return {
    left: center - heroWidth / 2,
    top: height * 0.965 - heroHeight,
    width: heroWidth,
    height: heroHeight,
    groundAligned: width >= 640,
  };
}

export function amberLayout(
  width: number,
  height: number,
  landscape: boolean,
  polished: boolean,
  appearance = false,
) {
  if (!landscape) {
    const view = polished ? portraitView(amber.portraitCrop, 'amber') : amber.portraitCrop;
    const [x, y, w, h] = amber.portraitHero;
    const [cx, cy, cw, ch] = amber.portraitCrop;
    return { view, heroBox: [cx + x * cw, cy + y * ch, w * cw, h * ch] };
  }
  const aspect = width / height;
  const original = 1672 / 941;
  const vw = Math.min(1, aspect / original);
  const vh = Math.min(1, original / aspect);
  const view = [(1 - vw) * (polished ? 0.82 : amber.cropPosition), 0, vw, vh];
  if (!appearance) return { view, heroBox: amber.landscapeHero };

  // A full-page backdrop keeps the face in the side margin independently of the hall crop.
  const box = amberAppearancePlacement(width, height);
  // The wide band crops the hall above the floor on which the character stands.
  view[1] = box.groundAligned ? 1 - vh : 0;
  return {
    view,
    heroBox: [
      view[0] + (box.left / width) * vw,
      view[1] + (box.top / height) * vh,
      (box.width / width) * vw,
      (box.height / height) * vh,
    ],
  };
}
