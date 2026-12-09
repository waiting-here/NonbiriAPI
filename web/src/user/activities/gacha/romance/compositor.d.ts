import type { MomentFrame } from '../moment-frame';
export type SceneVariant = 'card' | 'cover' | 'illustration' | 'appearance';
export type SceneLayer = 'complete' | 'background' | 'hero';
export function createScene(
  id: 'elopement' | 'heart-thief',
  polished?: boolean,
  options?: {
    variant?: SceneVariant;
    highResolution?: boolean;
    dark?: boolean;
    characterOnly?: boolean;
    characterPlate?: boolean;
    backgroundOnly?: boolean;
    momentFrame?: MomentFrame;
    signal?: AbortSignal;
  },
): Promise<{
  backgroundSize: [number, number];
  paintCharacter(
    canvas: HTMLCanvasElement,
    dark?: boolean,
    time?: number,
    forcedBlink?: number,
  ): void;
  paint(
    canvas: HTMLCanvasElement,
    time: number,
    variant?: SceneVariant,
    dark?: boolean,
    layer?: SceneLayer,
    motion?: boolean,
    forcedBlink?: number,
    viewportWidth?: number,
  ): void;
  dispose(): void;
}>;
