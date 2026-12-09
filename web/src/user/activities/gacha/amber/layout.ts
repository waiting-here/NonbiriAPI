import { amber } from './config';
import { portraitView } from '../portrait';

export function amberAppearancePlacement(width: number, height: number) {
  // The staff and open book reach both edges of the 1037 × 1516 plate.
  // On desktop use at most 24px of the shell's 32px inner margin. Amber's
  // normal pages restore that margin, while wide tables keep their full width.
  const desktop = width >= 1280;
  const edge = 12;
  const available = desktop ? Math.min(544, width * 0.28) + 24 - edge : width - 2 * edge;
  const heroHeight = Math.min(
    height * (desktop ? 0.84 : 0.86),
    (Math.max(1, available) * 1516) / 1037,
  );
  const heroWidth = (heroHeight * 1037) / 1516;
  // Move from the centre of the mobile background to the right-hand column
  // continuously, including while the wider workspace still uses a band.
  const center = Math.min(
    width * 0.6 + Math.max(0, width - 768),
    width - Math.max(heroWidth / 2 + edge, Math.min(180, (width - 1184) / 4)),
  );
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
