import { displayDensity, type ArtworkPlayback } from '@shared/animation/artwork-playback';
import type { MomentFrame } from './moment-frame';

type SurfaceOptions = {
  playback?: ArtworkPlayback;
  landscape?: boolean;
  exportSize?: boolean;
  polished?: boolean;
  characterOnly?: boolean;
  momentFrame?: MomentFrame;
};

/** Mirror Sea and Amber composite a WebGL layer into a visible 2D canvas. */
export function createSurfaceSizer(
  canvas: HTMLCanvasElement,
  layer: HTMLCanvasElement,
  options: SurfaceOptions,
  limits?: readonly [number, number],
) {
  const frame = options.characterOnly ? options.momentFrame : undefined;
  const expansion = frame ? frame.canvas[0] / frame.originalRegion.width : 1;
  let previousWidth = 0,
    previousHeight = 0,
    previousRatio = 0;
  return (width: number, height: number, native: number) => {
    // ResizeObserver also notifies immediately after the first paint. Setting
    // either dimension, even to its current value, erases a ready frame.
    const ratio = window.devicePixelRatio || 1;
    if (width === previousWidth && height === previousHeight && ratio === previousRatio)
      return null;
    previousWidth = width;
    previousHeight = height;
    previousRatio = ratio;

    const density = options.playback?.highest
      ? displayDensity(width, height, native, limits)
      : options.exportSize
        ? 1
        : Math.min(ratio, (options.landscape ? 3840 : 2560 * expansion) / width);
    canvas.width = Math.max(1, Math.round(width * density));
    canvas.height = Math.max(1, Math.round(height * density));
    // Keep the original material density. Reducing it with the whole stage
    // can expose the cut edges of moving sleeves and hems.
    const sampling = options.playback?.highest
      ? displayDensity(canvas.width, canvas.height, native / density, limits, 2)
      : options.polished && !options.exportSize
        ? Math.min(2, (2048 * expansion) / canvas.width)
        : 1;
    const materialWidth = Math.max(1, Math.round(canvas.width * sampling));
    const materialHeight = Math.max(1, Math.round(canvas.height * sampling));
    // Keep supersampling fine hair and jewellery in small covers (up to
    // 400px at 2x). On larger auto surfaces, stop at display density.
    const auto = options.playback && !options.playback.highest;
    const scale = auto
      ? Math.min(sampling, Math.max(1, 800 / Math.max(canvas.width, canvas.height)))
      : sampling;
    layer.width = Math.max(1, Math.round(canvas.width * scale));
    layer.height = Math.max(1, Math.round(canvas.height * scale));
    return { materialWidth, materialHeight };
  };
}
