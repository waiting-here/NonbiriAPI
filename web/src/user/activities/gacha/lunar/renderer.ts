import { artworkActivity, displayDensity, graphicsLimit } from '@shared/animation/artwork-playback';
import { PaintCadence } from '@shared/animation/illustration';
import { abortReason, throwIfAborted } from '@shared/query/cancellation';
import type { LunarTheme } from '../special-scenes';
import { lunarLayers, lunarRig, visible, type Layer } from './assets';
import { makeActor } from './actor';
import { device } from './device';
import { lunarLayout, type Layout } from './layout';
import { poseAt } from './performance';
import { makeScenery } from './scenery';
import { makeEffects } from './effects';
import type { LunarOptions } from './types';

function loadImage(path: string, signal: AbortSignal) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    const finish = () => {
      signal.removeEventListener('abort', abort);
      img.onload = img.onerror = null;
    };
    const abort = () => {
      finish();
      img.src = '';
      reject(abortReason(signal));
    };
    img.onload = () => {
      finish();
      resolve(img);
    };
    img.onerror = () => {
      finish();
      reject(new Error('image-unavailable'));
    };
    if (signal.aborted) abort();
    else {
      signal.addEventListener('abort', abort, { once: true });
      img.src = path;
    }
  });
}

async function load(layers: Layer[], signal?: AbortSignal) {
  throwIfAborted(signal);
  const controller = new AbortController();
  const abort = () => controller.abort();
  const images = new Map<string, HTMLImageElement>();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    await Promise.all(
      layers.map(async (layer) => {
        const image = await loadImage(layer.path, controller.signal);
        throwIfAborted(controller.signal);
        images.set(layer.name, image);
      }),
    );
    return images;
  } catch (error) {
    abort();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

export async function createLunarScene(
  canvas: HTMLCanvasElement,
  theme: LunarTheme,
  options: LunarOptions = {},
  failed?: () => void,
) {
  const registration = options.rig ?? lunarRig(theme);
  const rig =
    options.dark && registration.night ? { ...registration, ...registration.night } : registration;
  const layers = lunarLayers(theme, rig, options);
  const images = await load(layers, options.signal);
  throwIfAborted(options.signal);
  const exporting = !!options.exportSize;
  const gpu = device(canvas, exporting || options.frozenTime !== undefined);
  const { gl } = gpu;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    canvas.removeEventListener('webglcontextlost', lost);
    options.signal?.removeEventListener('abort', dispose);
    gpu.dispose();
  };
  const lost = () => {
    dispose();
    failed?.();
  };
  try {
    const limits = graphicsLimit(gl);
    const dark = !!options.dark;
    const plate = images.get('scene');
    const illuminate = visible(options, 'effects');
    const scenery = plate && makeScenery(gpu, rig, plate, dark, illuminate, theme);
    const actor = makeActor(gpu, rig, layers, images, dark, theme, illuminate);
    const effects = illuminate ? makeEffects(gpu, rig, images, dark) : undefined;
    const variant = options.variant ?? (options.landscape ? 'appearance' : 'card');
    const isolated = options.characterOnly || options.characterPlate;
    let layout: Layout;
    const measure = () => {
      const rect = exporting ? canvas : canvas.getBoundingClientRect();
      const width = rect.width || canvas.width,
        height = rect.height || canvas.height;
      layout = lunarLayout(rig, width, height, variant, options.presentation?.());
      if (isolated) layout.actor = { left: 0, top: 0, width, height };
      if (!exporting) {
        const edge =
          variant === 'card'
            ? options.highResolution
              ? 3840
              : 1536
            : options.highResolution
              ? 3840
              : 1920;
        const ratio = displayDensity(width, height, edge / Math.max(width, height), limits);
        const w = Math.max(1, Math.round(width * ratio)),
          h = Math.max(1, Math.round(height * ratio));
        if (canvas.width !== w) canvas.width = w;
        if (canvas.height !== h) canvas.height = h;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    const paint = (time: number, blink = options.blink) => {
      if (disposed) return;
      const pose = poseAt(theme, rig, time, blink);
      gl.clear(gl.COLOR_BUFFER_BIT);
      scenery?.(layout, pose);
      effects?.(layout, pose, false);
      actor(layout, pose);
      effects?.(layout, pose, true);
    };
    canvas.addEventListener('webglcontextlost', lost, { once: true });
    options.signal?.addEventListener('abort', dispose, { once: true });
    measure();
    return { paint, measure, dispose };
  } catch (error) {
    dispose();
    throw error;
  } finally {
    images.clear();
  }
}

/** The station and the gallery use the same continuous pose sampler. */
export async function renderLunar(
  canvas: HTMLCanvasElement,
  theme: LunarTheme,
  options: LunarOptions = {},
) {
  if (options.signal?.aborted) return () => {};
  const activity = artworkActivity(options.playback);
  const cadence = new PaintCadence(undefined, !!options.ambient, options.playback);
  const media = activity.systemMotion;
  const fixed = options.frozenTime !== undefined;
  let previous: number | undefined,
    request = 0,
    disposed = false;
  const clock = options.playhead ?? { seconds: 0 };
  const failed = () => {
    dispose();
    canvas.style.visibility = 'hidden';
    options.playback?.setFailed(true);
  };
  const scene = await createLunarScene(canvas, theme, options, failed);
  if (options.signal?.aborted) {
    scene.dispose();
    return () => {};
  }
  const paint = () => scene.paint(options.frozenTime ?? clock.seconds);
  const resize = () => {
    if (disposed) return;
    try {
      scene.measure();
      paint();
    } catch {
      failed();
    }
  };
  const suspended = () => activity.hidden || (!fixed && !!media?.matches);
  const tick = (now: number) => {
    request = 0;
    if (disposed || suspended()) return;
    if (!options.paused?.()) {
      if (previous !== undefined)
        clock.seconds += Math.min(0.067, Math.max(0, (now - previous) / 1000));
      if (cadence.due(now)) {
        try {
          paint();
        } catch {
          failed();
          return;
        }
      }
    }
    previous = now;
    if (!disposed && !suspended()) request = requestAnimationFrame(tick);
  };
  const reset = () => {
    cancelAnimationFrame(request);
    request = 0;
    previous = undefined;
    cadence.reset();
    if (!disposed && !fixed && !suspended()) request = requestAnimationFrame(tick);
  };
  const changed = () => {
    if (media?.matches && !fixed) canvas.style.visibility = 'hidden';
    else canvas.style.removeProperty('visibility');
    reset();
  };
  const observer =
    !fixed && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : undefined;
  function dispose() {
    if (disposed) return;
    disposed = true;
    canvas.dataset.ready = 'false';
    cancelAnimationFrame(request);
    observer?.disconnect();
    window.removeEventListener('resize', resize);
    activity.unlisten(reset);
    media?.removeEventListener('change', changed);
    options.signal?.removeEventListener('abort', dispose);
    scene.dispose();
  }
  try {
    paint();
    canvas.dataset.ready = 'true';
    if (!fixed) {
      observer?.observe(canvas);
      window.addEventListener('resize', resize);
      activity.listen(reset);
      media?.addEventListener('change', changed);
    }
    options.signal?.addEventListener('abort', dispose, { once: true });
    changed();
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
