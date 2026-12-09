import {
  artworkActivity,
  displayDensity,
  type ArtworkPlayback,
} from '@shared/animation/artwork-playback';
import { momentReferenceSize, type MomentFrame } from '../moment-frame';
import { createScene } from './compositor.js';
import { PaintCadence } from '@shared/animation/illustration';

export async function renderRomance(
  canvas: HTMLCanvasElement,
  id: 'elopement' | 'heart-thief',
  options: {
    polished?: boolean;
    exportSize?: boolean;
    blink?: number;
    variant?: 'card' | 'cover' | 'illustration' | 'appearance';
    landscape?: boolean;
    dark?: boolean;
    highResolution?: boolean;
    characterOnly?: boolean;
    momentFrame?: MomentFrame;
    characterPlate?: boolean;
    backgroundOnly?: boolean;
    frozenTime?: number;
    paused?: () => boolean;
    playback?: ArtworkPlayback;
    signal?: AbortSignal;
    ambient?: boolean;
  } = {},
) {
  const activity = artworkActivity(options.playback);
  if (options.signal?.aborted) return () => {};
  const scene = await createScene(id, options.polished, options);
  if (options.signal?.aborted) {
    scene.dispose();
    throw new DOMException('Cancelled', 'AbortError');
  }
  const landscape = options.landscape;
  const independentAppearance = options.polished && options.variant === 'appearance';
  const buffer = document.createElement('canvas');
  const cadence = new PaintCadence(undefined, options.ambient, options.playback?.highest);
  let request = 0,
    elapsed = options.frozenTime ?? 0,
    previous = 0,
    disposed = false;
  let referenceWidth: number | undefined;
  const measure = () => {
    if (options.exportSize) {
      buffer.width = canvas.width;
      buffer.height = canvas.height;
      return;
    }
    const box = canvas.getBoundingClientRect();
    const width = box.width || 768;
    const height = box.height || innerHeight;
    const ratio = window.devicePixelRatio || 1;
    const frame = options.characterOnly ? options.momentFrame : undefined;
    const cap = landscape
      ? 3840
      : (options.highResolution ? 2560 : 1280) *
        (frame ? frame.canvas[0] / frame.originalRegion.width : 1);
    canvas.width =
      options.playback?.highest && landscape
        ? Math.max(
            1,
            Math.round(
              width *
                displayDensity(
                  width,
                  height,
                  Math.min(scene.backgroundSize[0] / width, scene.backgroundSize[1] / height),
                ),
            ),
          )
        : Math.max(256, Math.min(cap, Math.round(width * ratio)));
    canvas.height = landscape
      ? Math.round((canvas.width * height) / width)
      : Math.round(
          canvas.width *
            (options.characterOnly && options.momentFrame
              ? options.momentFrame.canvas[1] / options.momentFrame.canvas[0]
              : 1.5),
        );
    const landscapeBufferCap = options.highResolution || options.playback?.highest ? 3840 : 2560;
    buffer.width = independentAppearance
      ? canvas.width
      : landscape
        ? Math.min(landscapeBufferCap, Math.max(canvas.width, (canvas.height * 16) / 9))
        : canvas.width;
    buffer.height = independentAppearance
      ? canvas.height
      : landscape
        ? Math.round((buffer.width * 9) / 16)
        : canvas.height;
    referenceWidth = momentReferenceSize(
      box.width || innerWidth,
      box.height || canvas.height,
      options.characterOnly ? options.momentFrame : undefined,
    ).width;
  };
  const paint = () => {
    const target =
      buffer.width === canvas.width && buffer.height === canvas.height ? canvas : buffer;
    if (options.characterPlate) scene.paintCharacter(target, options.dark, elapsed, options.blink);
    else
      scene.paint(
        target,
        elapsed,
        options.variant ?? (landscape ? 'appearance' : 'card'),
        options.dark,
        options.characterOnly ? 'hero' : options.backgroundOnly ? 'background' : 'complete',
        true,
        options.blink,
        referenceWidth,
      );
    if (target !== canvas) {
      const context = canvas.getContext('2d')!;
      context.imageSmoothingQuality = 'high';
      const scale = Math.max(canvas.width / buffer.width, canvas.height / buffer.height);
      const x = (canvas.width - buffer.width * scale) * 0.78;
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(buffer, x, 0, buffer.width * scale, buffer.height * scale);
      if (canvas.dataset.blink !== buffer.dataset.blink)
        canvas.dataset.blink = buffer.dataset.blink;
    }
    if (canvas.dataset.ready !== 'true') canvas.dataset.ready = 'true';
    const time = elapsed.toFixed(3);
    if (canvas.dataset.time !== time) canvas.dataset.time = time;
  };
  const tick = (now: number) => {
    if (disposed) return;
    if (!activity.hidden && !options.paused?.()) {
      elapsed += previous ? Math.min((now - previous) / 1000, 0.05) : 0;
      if (cadence.due(now)) paint();
    }
    previous = now;
    if (!activity.hidden) request = requestAnimationFrame(tick);
  };
  const visibility = () => {
    cancelAnimationFrame(request);
    previous = 0;
    cadence.reset();
    if (!activity.hidden && !disposed && options.frozenTime === undefined)
      request = requestAnimationFrame(tick);
  };
  measure();
  paint();
  const observer = new ResizeObserver(() => {
    measure();
    paint();
  });
  observer.observe(canvas);
  if (options.frozenTime === undefined && !activity.hidden) request = requestAnimationFrame(tick);
  activity.listen(visibility);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(request);
    observer.disconnect();
    activity.unlisten(visibility);
    options.signal?.removeEventListener('abort', dispose);
    scene.dispose();
    canvas.dataset.ready = 'false';
  };
  options.signal?.addEventListener('abort', dispose, { once: true });
  return dispose;
}
