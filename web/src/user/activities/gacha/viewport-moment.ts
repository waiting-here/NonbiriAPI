import type { MomentScene } from './moment-frame';

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Pixels in the original 1024×1536 character frame; expanded layers remain its children. */
export function viewportMomentLayout(scene: MomentScene, width: number, height: number) {
  const imageScale = Math.max(width / scene.canvas[0], height / scene.canvas[1]);
  const imageWidth = scene.canvas[0] * imageScale;
  const imageHeight = scene.canvas[1] * imageScale;
  const background = {
    left: (width - imageWidth) * 0.72,
    top: height - imageHeight,
    width: imageWidth,
    height: imageHeight,
  };
  // The short cover starts below the toolbar. A full-height wallpaper
  // needs clearance for it, including in landscape.
  const above = height < 380 ? height * 0.04 : 72;
  const placement = scene.viewport?.placement;
  if (!placement) {
    const frame = scene.originalRegion;
    background.top = clamp(above - frame.y * imageScale, height - imageHeight, 0);
    const target = width < 640 ? width / 2 : width * 0.83;
    background.left = clamp(
      target - (frame.x + frame.width / 2) * imageScale,
      width - imageWidth,
      0,
    );
    const left = background.left + frame.x * imageScale;
    return {
      background,
      character: {
        left,
        top: background.top + frame.y * imageScale,
        width: frame.width * imageScale,
        height: frame.height * imageScale,
      },
      reserve: width - left,
    };
  }
  const [left, top, right, bottom] = placement.bounds;
  const [ax, ay] = placement.anchor;
  const ground = height * (placement.floor ?? 0.95);
  const availableWidth =
    width < 640 ? width * 0.94 : width < 1280 ? width * 0.57 : Math.max(320, width - 960);
  const scale = Math.min(
    (height - above - 12) / (bottom - top),
    availableWidth / (right - left),
    (ground - above) / (ay - top),
    bottom > ay ? (height - ground) / (bottom - ay) : Infinity,
  );
  const margin = width < 640 ? width * 0.03 : 24;
  const target = clamp(
    width < 640 ? width / 2 : width - margin - (right - ax) * scale,
    margin + (ax - left) * scale,
    width - margin - (right - ax) * scale,
  );
  return {
    background,
    character: {
      left: target - ax * scale,
      top: ground - ay * scale,
      width: 1024 * scale,
      height: 1536 * scale,
    },
    reserve: (right - left) * scale + 24,
  };
}
