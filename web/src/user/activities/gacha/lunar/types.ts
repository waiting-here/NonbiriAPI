import type { ArtworkPlayback } from '@shared/animation/artwork-playback';

export type Point = readonly [x: number, y: number];
export type Rect = readonly [x: number, y: number, width: number, height: number];

/** From the viewer's left to right, each point is on the centre line of the lash. */
export type Eye = readonly [
  left: Point,
  top: Point,
  right: Point,
  bottom: Point,
  lashWidth: number,
  iris?: Point,
];

/** Samples every tenth of the eye width, including both outer lash tips
 * (from -10% to 110%). Heights run downwards from the corner axis. */
type Lid = readonly [
  extent: Point,
  upper: readonly number[],
  lower: readonly number[],
  shut: readonly number[],
];

export interface Arm {
  shoulder: Point;
  elbow: Point;
  wrist: Point;
  palm: Point;
  /** Radius of the forearm. A polygon around the fingers and held object overrides it. */
  radius: number;
  /** Clearance for the projected elbow in source pixels when the arm rests by the ribs. */
  elbowTravel?: number;
  /** Inner crease of a lifted arm cut together with its elbow, from wrist to elbow. */
  fold?: [Point, Point];
  grip?: Point[];
  /** Supports fixed to the scene, the head or the other hand share that transform. */
  follow?: 'fixed' | 'head' | 'hand';
}

export interface Breeze {
  root: Point;
  tip: Point;
  /** Displacement at the free end in source pixels. */
  swing: Point;
  period?: number;
  delay?: number;
  /** Open polylines run along seams. The free edge remains mobile. */
  seams?: Point[][];
}

export type Joint =
  'fixed' | 'body' | 'head' | 'hand' | 'otherHand' | 'forearm' | 'otherForearm' | 'companion';

export interface LunarLayer {
  /** Transparent crop in motion/{card}/{name}.webp. Listed from back to front. */
  name: string;
  rect: Rect;
  behind?: boolean;
  space?: 'actor' | 'scene';
  parent?: Joint;
  cloth?: Breeze;
  bob?: { pivot: Point; degrees: number; period?: number; delay?: number };
  /** Use the actual displaced attachment point on an earlier layer. */
  attachedTo?: string;
  luminous?: boolean;
  /** An ephemeral sprite, not present in the clean backing plate. */
  effect?: boolean;
  /** Offset of the shadow cast onto the layer beneath it. */
  shadow?: Point;
}

export type Variant = 'card' | 'cover' | 'illustration' | 'appearance' | 'moment';

export interface Framing {
  /** Actor anchor in output fractions (default on the ground at ~95% height). */
  at?: Point;
  /** Visible fraction of output height taken by the full actor. */
  height?: number;
  /** Centre of the visible scenery in plate pixels. */
  focus?: Point;
  /** Leave enough sky above the ground contact for overhead lamps or fireworks. */
  maxTopCrop?: number;
}

export interface LunarRig {
  /** All actor coordinates, including independent pieces, use this shared frame. */
  actor: Point;
  plate: Point;
  /** Visible artwork, including accessories, as x, y, width, height. */
  bounds: Rect;
  /** Point resting on the bed, floor, seat or boat. */
  anchor: Point;
  /** Eye on viewer's left first. If omitted, the iris is midway between the lids. */
  eyes: [Eye, Eye];
  mouth: [Point, Point];
  neck: Point;
  shoulders: [Point, Point];
  waist: Point;
  /** Visible torso outline. Nearby arm joints must not carry these pixels. */
  torso?: { polygon: Point[]; feather: number };
  /** First hand drives the narrative gesture, other hand may follow in concert. */
  hand?: Arm;
  otherHand?: Arm;
  /** Fixed contacts in the actor, e.g. a knee crossing the torso. */
  pins?: Point[][];
  /** Restrict local movement to a painted polygon, e.g. a free outside curl. */
  hems?: (Breeze & { polygon: Point[] })[];
  layers?: LunarLayer[];
  /** Physical prop or point of attention, in actor pixels. */
  prop: Point;
  propParent?: Joint;
  /** Optional source of light if different from the prop, in actor pixels. */
  glow?: Point;
  /** Scene narrative focal point in plate pixels, e.g. the paper lantern. */
  event: Point;
  /** Fixed lamps or window lights, in plate pixels. */
  lights?: Point[];
  /** Optional polygon in plate coordinates, excluding banks, rails and buildings. */
  water?: Point[];
  /** A repainted moonlit plate may move the reflection or brighten other windows. */
  night?: Partial<Pick<LunarRig, 'event' | 'water' | 'lights' | 'tint'>>;
  /** Height of a hull's waterline in actor pixels. */
  waterline?: number;
  /** Optional crop of closed eyelids in motion/{card}/closed.webp. */
  closed?: Rect;
  /** Left and right eye, in hundredths of each eye's corner-to-corner span. */
  lids: [Lid, Lid];
  /** Colour of the brightest light. */
  tint?: string;
  /** Tune the eye and head response, in pixels and degrees. */
  glance?: Point;
  tilt?: number;
  /** Translation of the primary grip at full extension in actor pixels. */
  reach?: Point;
  framing?: Partial<Record<Variant | 'band', Framing>>;
}

export interface LunarOptions {
  variant?: Variant;
  landscape?: boolean;
  dark?: boolean;
  highResolution?: boolean;
  characterOnly?: boolean;
  characterPlate?: boolean;
  backgroundOnly?: boolean;
  exportSize?: boolean;
  frozenTime?: number;
  blink?: number;
  paused?: () => boolean;
  signal?: AbortSignal;
  playback?: ArtworkPlayback;
  ambient?: boolean;
  presentation?: () => 'band' | 'workspace' | 'viewer';
  playhead?: { seconds: number };
  /** The offline gallery supplies local blob URLs with the same registration. */
  resolve?: (path: string) => string;
  rig?: LunarRig;
  only?: string[];
  hide?: string[];
}
