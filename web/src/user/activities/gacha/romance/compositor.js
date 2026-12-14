import { momentReferenceSize } from '../moment-frame';
import { makeCharacterRenderer as makeClaude } from './elopement-character.js';
import {
  makeCharacterRenderer as makeGLM,
  makeBackgroundRenderer,
  invitationPose,
} from './heart-thief-character.js';
import { portraitWindows } from '../portrait';
import { heartThiefGroundPoint, heartThiefStance } from './heart-thief-stance';
import {
  heartThiefLandscapePlacement,
  romanceAppearancePlacement,
  romanceBackdropPlacement,
} from './layout';
import { elopementEnvironment, elopementDust } from './elopement-environment';
import { heartThiefEnvironment, heartThiefDust, heartThiefLight } from './heart-thief-environment';
import { romanceAssetSources } from './assets';
import { createMaterialPlates } from './material-plates';
import { elopementSkyResources, makeElopementSky } from './elopement-sky';

const clamp = (x) => Math.max(0, Math.min(1, x));
const ease = (x) => {
  const p = clamp(x);
  return p * p * (3 - 2 * p);
};
function blink(t, start, close, hold, open) {
  const p = t - start;
  if (p < 0 || p > close + hold + open) return 0;
  if (p < close) return ease(p / close);
  if (p < close + hold) return 1;
  return 1 - ease((p - close - hold) / open);
}
function load(url, signal, owned) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    owned.add(image);
    const finish = () => {
      signal.removeEventListener('abort', abort);
      image.onload = image.onerror = null;
    };
    const abort = () => {
      finish();
      image.src = '';
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    image.onload = () => {
      finish();
      resolve(image);
    };
    image.onerror = () => {
      finish();
      reject(Error('Artwork could not be loaded.'));
    };
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    image.src = url;
  });
}

export async function createScene(id, polished = false, options = {}) {
  const claude = id === 'elopement';
  const refined = polished;
  const daylight = refined && claude && options.variant === 'appearance';
  const needsBackground = !options.characterOnly && !options.characterPlate;
  const needsCharacter = !options.backgroundOnly || !needsBackground;
  const sources = romanceAssetSources(id, options.highResolution, options.dark);
  const loading = new AbortController();
  const cancel = () => loading.abort();
  const ownedImages = new Set();
  const releaseImages = () => {
    for (const image of ownedImages) {
      image.onload = image.onerror = null;
      image.src = '';
    }
    ownedImages.clear();
  };
  options.signal?.addEventListener('abort', cancel, { once: true });
  let images, materials, environmentMaterials, character, background, environment;
  try {
    if (options.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    images = Object.fromEntries(
      await Promise.all(
        Object.entries(sources)
          .filter(([name]) => needsCharacter || name === 'background')
          .map(async ([name, source]) => [name, await load(source, loading.signal, ownedImages)]),
      ),
    );
    if (refined && needsCharacter) {
      materials = await createMaterialPlates(
        claude ? 'p-claude' : 'q-glm',
        claude ? images.offer : images.character,
        loading.signal,
      );
    }
    if (refined && needsBackground) {
      if (daylight) {
        const resources = elopementSkyResources(options.dark, options.highResolution);
        const [clouds, visibility] = await Promise.all(
          [resources.clouds, resources.visibility].map(({ src }) =>
            load(src, loading.signal, ownedImages),
          ),
        );
        environmentMaterials = makeElopementSky(
          images.background,
          clouds,
          visibility,
          options.dark,
        );
      } else {
        environmentMaterials = await createMaterialPlates(
          claude ? 'p-claude' : 'q-glm',
          images.background,
          loading.signal,
          `environment-${options.dark ? 'dark' : 'light'}`,
        );
      }
    }
    if (loading.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (needsCharacter) {
      character = claude
        ? makeClaude(images, !!materials)
        : makeGLM(images.character, images['hair-backing-v3'], !!materials);
    }
    if (needsBackground) {
      background =
        environmentMaterials ??
        (claude ? { draw: () => images.background } : makeBackgroundRenderer(images.background));
      if (refined)
        environment = claude
          ? elopementEnvironment(images.background, environmentMaterials, daylight)
          : heartThiefEnvironment(images.background, background);
    }
  } catch (error) {
    loading.abort();
    character?.dispose?.();
    background?.dispose?.();
    environment?.dispose?.();
    materials?.dispose();
    environmentMaterials?.dispose();
    releaseImages();
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', cancel);
  }
  let sceneDisposed = false;
  const dust = claude ? elopementDust : heartThiefDust;
  const width = claude ? 1024 : 1086,
    height = claude ? 1536 : 1448;
  const lit = refined && needsCharacter ? document.createElement('canvas') : null;
  if (lit) {
    lit.width = width;
    lit.height = height;
  }
  function lighting(body, dark, time) {
    if (!polished) return body;
    const ctx = lit.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    if (!claude && refined) {
      const [x, y] = heartThiefStance.anchor;
      ctx.translate(x, y);
      ctx.rotate(heartThiefStance.angle);
      ctx.translate(-x, -y);
    }
    ctx.drawImage(body, 0, 0, width, height);
    ctx.restore();
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';
    if (claude) {
      ctx.fillStyle = dark ? 'rgba(31,49,92,.29)' : 'rgba(91,107,143,.055)';
      ctx.fillRect(0, 0, width, height);
      const side = ctx.createLinearGradient(0, height * 0.4, width, height * 0.15);
      side.addColorStop(0, dark ? 'rgba(125,153,220,.12)' : 'rgba(255,192,116,.14)');
      side.addColorStop(0.53, 'rgba(255,219,165,0)');
      side.addColorStop(1, dark ? 'rgba(255,207,139,.14)' : 'rgba(105,143,203,.075)');
      ctx.fillStyle = side;
      ctx.fillRect(0, 0, width, height);
      const ground = ctx.createLinearGradient(0, height * 0.8, 0, height);
      ground.addColorStop(0, 'rgba(190,208,240,0)');
      ground.addColorStop(
        1,
        `rgba(143,168,213,${dark ? 0.1 : 0.055 + 0.008 * Math.sin(time * 0.18)})`,
      );
      ctx.fillStyle = ground;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
      return lit;
    }
    ctx.fillStyle = dark ? 'rgba(31,44,77,.19)' : 'rgba(61,86,137,.06)';
    ctx.fillRect(0, 0, width, height);
    const { candle, moon } = heartThiefLight(time);
    const side = ctx.createLinearGradient(0, height * 0.4, width, height * 0.1);
    side.addColorStop(0, `rgba(255,184,99,${(dark ? 0.18 : 0.07) * candle})`);
    side.addColorStop(0.5, 'rgba(176,207,255,0)');
    side.addColorStop(1, `rgba(166,200,255,${(dark ? 0.075 : 0.17) * (0.9 + 0.1 * moon)})`);
    ctx.fillStyle = side;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
    return lit;
  }
  function eyelidAt(time, motion, forcedBlink) {
    const cycle = time % (claude ? 17.6 : 17.4);
    return (
      forcedBlink ??
      (motion
        ? claude
          ? [2.2, 7.4, 13.1].reduce((v, s) => v + blink(cycle, s, 0.13, 0.045, 0.24), 0)
          : [1.9, 6.7, 12.25].reduce((v, s) => v + blink(cycle, s, 0.115, 0.035, 0.21), 0)
        : 0)
    );
  }
  function drawCharacter(time, motion, phase, eyelid) {
    // The shoulder leads the invitation. The elbow and wrist follow the
    // existing joint hierarchy. Stay in the painted rest pose between gestures.
    const cycle = motion ? time % (claude ? 17.6 : 17.4) : 0;
    let body;
    if (claude) {
      const drawBack = ease((cycle - 5.3) / 1.75);
      const reach = ease((cycle - 7.62) / 1.24);
      const hand = drawBack - reach;
      const shoulder = ease((cycle - 5.16) / 1.64) - ease((cycle - 7.4) / 1.13);
      const soften = ease((cycle - 5.6) / 1.46) - ease((cycle - 7.45) / 0.82);
      const wrist = ease((cycle - 5.52) / 1.63) - ease((cycle - 7.82) / 1.42);
      body = character.draw(
        phase,
        1 - 0.72 * hand,
        1 - soften,
        eyelid,
        -0.025 * wrist,
        1 - 0.64 * shoulder,
      );
    } else {
      const tuck = ease((cycle - 4.76) / 1.58) - ease((cycle - 6.67) / 1.86);
      body = character.draw(phase, invitationPose(6.18 - 1.73 * tuck), eyelid);
    }
    return materials ? materials.draw(motion ? time : 0, body) : body;
  }
  function shadow(ctx, hero, scale) {
    ctx.save();
    if (!claude && refined) {
      const density = Math.abs(ctx.getTransform().a);
      // The near toe and stiletto heel support the pose; the far foot stays lifted.
      for (const [x, y, rx, ry, angle, alpha, blur] of [
        [430, 1435, 74, 19, -0.22, 0.19, 13],
        [452, 1411, 57, 15, -0.68, 0.28, 8],
        [566, 1430, 53, 9, 0.18, 0.13, 12],
        [421, 1437, 16, 3, -0.18, 0.66, 1.2],
        [486, 1382, 5, 2, 0, 0.62, 1.2],
      ]) {
        ctx.fillStyle = `rgba(5,8,18,${alpha})`;
        ctx.shadowColor = `rgba(5,8,18,${alpha * 0.6})`;
        ctx.shadowBlur = blur * scale * density;
        const ground = heartThiefGroundPoint(x, y);
        ctx.beginPath();
        ctx.ellipse(
          hero.x + ground[0] * scale,
          hero.y + ground[1] * scale,
          rx * scale,
          ry * scale,
          angle + heartThiefStance.angle,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
      ctx.restore();
      return;
    }
    ctx.fillStyle = 'rgba(8,15,26,.32)';
    ctx.shadowColor = 'rgba(8,15,26,.28)';
    ctx.shadowBlur = refined ? 6 * scale : 6;
    const feet = claude
      ? [
          [523, 1518, 59, 10],
          [588, 1405, 42, 8],
        ]
      : [
          [455, 1422, 51, 8],
          [650, 1290, 25, 6],
        ];
    for (const [x, y, rx, ry] of feet) {
      ctx.beginPath();
      ctx.ellipse(
        hero.x + x * scale,
        hero.y + y * scale,
        rx * scale,
        ry * scale,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
    ctx.restore();
  }
  function paintCharacter(canvas, dark = false, time = 0, forcedBlink = 0) {
    materials?.setResolution(Math.max(width, canvas.width), Math.max(height, canvas.height));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.scale(
      canvas.width / width,
      canvas.height / (!claude && refined ? heartThiefStance.plateHeight : height),
    );
    shadow(ctx, { x: 0, y: 0 }, 1);
    const body = drawCharacter(time, true, (claude ? 8 : 12) + time, forcedBlink);
    ctx.drawImage(lighting(body, dark, time), 0, 0, width, height);
    ctx.restore();
    const blink = forcedBlink.toFixed(4);
    if (canvas.dataset.blink !== blink) canvas.dataset.blink = blink;
  }
  function paint(
    canvas,
    time,
    variant = 'card',
    dark = false,
    layer = 'complete',
    motion = true,
    forcedBlink = null,
    viewportWidth = canvas.width,
  ) {
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    const card = variant === 'card',
      cover = variant === 'cover',
      appearance = refined && variant === 'appearance';
    const window = polished && card ? portraitWindows[id] : [0, 0, 1, 1];
    const stageWidth = appearance ? canvas.width : card ? ((1024 * 2) / 3) * window[2] : 1536,
      stageHeight = appearance ? canvas.height : card ? 1024 * window[3] : 864;
    const ratio = canvas.width / viewportWidth;
    const cssPlacement = appearance
      ? romanceAppearancePlacement(viewportWidth, canvas.height / ratio, id)
      : null;
    const placement = cssPlacement
      ? Object.fromEntries(Object.entries(cssPlacement).map(([key, value]) => [key, value * ratio]))
      : null;
    const landscape =
      !claude && refined && !card && !appearance ? heartThiefLandscapePlacement(cover) : null;
    const scale =
      landscape?.scale ??
      (appearance
        ? placement.height / height
        : card
          ? claude
            ? 0.59
            : 0.62
          : cover
            ? claude
              ? 0.65
              : 0.66
            : claude
              ? 0.5
              : 0.52);
    const hero = {
      x:
        landscape?.left ??
        (appearance
          ? placement.left
          : card
            ? claude
              ? 690
              : 570
            : cover
              ? claude
                ? 795
                : 810
              : claude
                ? 875
                : 795),
      y:
        landscape?.top ?? (appearance ? placement.top : card ? 64 : cover ? 40 : claude ? 54 : 115),
      s: scale,
    };
    const cropX = card
      ? hero.x + (width * hero.s) / 2 - 1024 / 3 + ((1024 * 2) / 3) * window[0]
      : 0;
    const sourceScale =
      momentReferenceSize(
        canvas.width,
        canvas.height,
        options.characterOnly ? options.momentFrame : undefined,
      ).width / stageWidth;
    // Keep character material plates at or above native plate resolution so lighting()
    // composites 1:1 instead of downsampling to stage size and upsampling back to lit.
    materials?.setResolution(
      Math.max(width, width * scale * sourceScale),
      Math.max(height, height * scale * sourceScale),
    );
    const phase = (claude ? 8 : 12) + (motion ? time : 0);
    const eyelid = eyelidAt(time, motion, forcedBlink);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    const frame = options.characterOnly ? options.momentFrame : undefined;
    const reference = momentReferenceSize(canvas.width, canvas.height, frame);
    if (frame) {
      ctx.translate(
        (frame.originalRegion.x * canvas.width) / frame.canvas[0],
        (frame.originalRegion.y * canvas.height) / frame.canvas[1],
      );
    }
    ctx.scale(reference.width / stageWidth, reference.height / stageHeight);
    ctx.translate(-cropX, -(card ? 1024 * window[1] : 0));
    const backdrop = appearance
      ? !claude && layer === 'background'
        ? { left: 0, top: 0, scale: canvas.width / 1536 }
        : romanceBackdropPlacement(canvas.width, canvas.height, viewportWidth, id)
      : { left: 0, top: landscape?.backgroundTop ?? 0, scale: 1 };
    if (layer !== 'hero') {
      ctx.save();
      ctx.translate(backdrop.left, backdrop.top);
      ctx.scale(backdrop.scale, backdrop.scale);
      const projection = ctx.getTransform();
      background.setProjectionScale?.(Math.max(Math.abs(projection.a), Math.abs(projection.d)));
      if (environment) {
        environmentMaterials?.setResolution(
          Math.max(1536, 1536 * backdrop.scale * sourceScale),
          Math.max(1024, 1024 * backdrop.scale * sourceScale),
        );
        environment.draw(ctx, motion ? time : 0, dark);
        dust(ctx, motion ? time : 0, dark, false);
      } else {
        ctx.drawImage(background.draw(phase), 0, 0, 1536, 1024);
        const glow = ctx.createRadialGradient(
          claude ? 115 : 55,
          claude ? 350 : 275,
          20,
          claude ? 115 : 55,
          claude ? 350 : 275,
          claude ? 820 : 320,
        );
        glow.addColorStop(
          0,
          claude
            ? 'rgba(255,189,118,' + (0.07 + 0.025 * Math.sin(phase * 0.6)) + ')'
            : 'rgba(255,176,87,' + (0.055 + 0.012 * Math.sin(phase * 3.2)) + ')',
        );
        glow.addColorStop(1, 'rgba(255,190,120,0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, 1536, 1024);
      }
      ctx.restore();
    }
    if (layer !== 'background') {
      const body = drawCharacter(time, motion, phase, eyelid);
      if (appearance && !claude && layer === 'complete') {
        const { x, y, rx, ry, color } = heartThiefStance.cast;
        ctx.save();
        ctx.translate(hero.x + x * scale, hero.y + y * scale);
        ctx.scale(rx * scale, ry * scale);
        const cast = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
        cast.addColorStop(0, color);
        cast.addColorStop(1, 'transparent');
        ctx.fillStyle = cast;
        ctx.fillRect(-1, -1, 2, 2);
        ctx.restore();
      }
      shadow(ctx, hero, scale);
      ctx.drawImage(lighting(body, dark, time), hero.x, hero.y, width * scale, height * scale);
    }
    if (layer === 'complete') {
      ctx.save();
      ctx.translate(backdrop.left, backdrop.top);
      ctx.scale(backdrop.scale, backdrop.scale);
      if (refined) dust(ctx, motion ? time : 0, dark, true);
      ctx.restore();
    }
    ctx.restore();
    if (!refined && variant === 'appearance' && layer === 'complete') {
      ctx.save();
      ctx.globalCompositeOperation = 'source-atop';
      ctx.fillStyle = dark
        ? claude
          ? 'rgba(16,24,48,.18)'
          : 'rgba(7,15,35,.13)'
        : claude
          ? 'rgba(255,229,196,.045)'
          : 'rgba(207,222,252,.075)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.restore();
    }
    const blink = eyelid.toFixed(4);
    if (canvas.dataset.blink !== blink) canvas.dataset.blink = blink;
    canvas.dataset.time = time.toFixed(3);
    if (canvas.dataset.scene !== id) canvas.dataset.scene = id;
  }
  return {
    backgroundSize: [images.background.naturalWidth, images.background.naturalHeight],
    paint,
    paintCharacter,
    dispose() {
      if (sceneDisposed) return;
      sceneDisposed = true;
      loading.abort();
      character?.dispose?.();
      materials?.dispose();
      background?.dispose?.();
      environment?.dispose();
      releaseImages();
      if (lit) lit.width = lit.height = 0;
    },
  };
}
/* global Image, document, DOMException, AbortController */
