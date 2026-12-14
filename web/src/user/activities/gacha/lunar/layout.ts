import type { LunarOptions, LunarRig, Point, Rect, Variant } from './types';

type Presentation = ReturnType<NonNullable<LunarOptions['presentation']>>;
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface Layout {
  actor: Box;
  scene: Box;
  reserve: number;
  width: number;
  height: number;
}
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

export function boxIn([x, y, w, h]: Rect, parent: Box, [pw, ph]: Point): Box {
  return {
    left: parent.left + (x * parent.width) / pw,
    top: parent.top + (y * parent.height) / ph,
    width: (w * parent.width) / pw,
    height: (h * parent.height) / ph,
  };
}

export function place([x, y]: Point, parent: Box, [w, h]: Point): Point {
  return [parent.left + (x * parent.width) / w, parent.top + (y * parent.height) / h];
}

/** One camera for WebGL, the still layers and the offline artwork export. */
export function lunarLayout(
  rig: LunarRig,
  width: number,
  height: number,
  variant: Variant,
  presentation?: Presentation,
): Layout {
  const [pw, ph] = rig.plate;
  const [x, y, w, h] = rig.bounds;
  const [ax, ay] = rig.anchor;
  const band = presentation === 'band';
  const workspace = presentation === 'workspace' && width >= 1240;
  const viewer = presentation === 'viewer';
  const card = variant === 'card';
  const cover = variant === 'cover';
  const narrow = width / height < 1;
  const config = rig.framing?.[band ? 'band' : variant];
  const full = !band && (workspace || viewer || (!card && !cover));
  // The wide illustration marks where shoes, seat or hull meet the scenery.
  // When width limits the figure, leave the space above that contact. Crop
  // the plate about the same line on ultrawide displays.
  const contact = full ? rig.framing?.illustration?.at?.[1] : undefined;
  const scale = Math.max(width / pw, height / ph);
  const camera = full && narrow ? rig.framing?.appearance : config;
  const [focusX, focusY] = camera?.focus ?? [pw * (card ? 0.47 : 0.57), ph * 0.5];
  // Give very wide screens a little more panorama to either side before
  // cropping a suspended object out of the scene. The actor keeps its aspect.
  const ceiling = rig.framing?.appearance?.maxTopCrop;
  const sceneHeight =
    contact && ceiling ? Math.min(ph * scale, height / (1 - ceiling / (ph * contact))) : ph * scale;
  const scene = {
    width: pw * scale,
    height: sceneHeight,
    left: clamp(width * 0.5 - focusX * scale, width - pw * scale, 0),
    top:
      contact === undefined
        ? clamp(height * 0.5 - focusY * scale, height - ph * scale, 0)
        : (height - sceneHeight) * contact,
  };

  // A short cover gives priority to the eyes and hands. In the reading
  // layout keep a real right column without squeezing the article or form.
  const bandScale = Math.min(1.9, Math.max(1.25, (h * 0.83) / Math.max(1, rig.prop[1] - y)));
  const fraction = config?.height ?? (band ? bandScale : card ? 1.13 : cover ? 1.48 : 0.92);
  const margin = Math.min(Math.max(width * 0.021, 10), 28);
  const available = workspace ? Math.max(290, width - 950) : width - margin * 2;
  const targetH = height * (full ? Math.min(fraction, workspace ? 0.945 : 0.96) : fraction);
  const actorScale = Math.min(targetH / h, full ? available / w : Infinity);
  const defaultX = narrow || band ? 0.5 : cover ? 0.67 : 0.65;
  const wantedX = config?.at
    ? width * config.at[0] - (ax - x) * actorScale
    : width * defaultX - (w * actorScale) / 2;
  const left = workspace
    ? width - margin - w * actorScale
    : full
      ? clamp(wantedX, margin, width - margin - w * actorScale)
      : wantedX;
  const rest = (height - actorScale * h) * 0.5;
  const targetY = contact ?? config?.at?.[1];
  const wantedY =
    targetY !== undefined
      ? height * targetY - (ay - y) * actorScale
      : full
        ? rest
        : height * (band ? 0.038 : 0.044);
  const top = full ? clamp(wantedY, height * 0.02, height * 0.984 - h * actorScale) : wantedY;
  const actor = {
    left: left - x * actorScale,
    top: top - y * actorScale,
    width: rig.actor[0] * actorScale,
    height: rig.actor[1] * actorScale,
  };
  return { actor, scene, reserve: Math.ceil(width - left + 32), width, height };
}
