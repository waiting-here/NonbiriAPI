import type { Point } from './camera';
import type { EncounterCue } from './marks';
export interface Hazard extends Point {
  cue?: EncounterCue;
  shape: 'disc' | 'lane' | 'stripe' | 'ring';
  ink:
    | 'heat'
    | 'post'
    | 'echo'
    | 'merge'
    | 'clock'
    | 'chalk'
    | 'race'
    | 'ping'
    | 'press'
    | 'pause'
    | 'bait'
    | 'fever'
    | 'slice'
    | 'vibe'
    | 'pouch'
    | 'toll'
    | 'paper'
    | 'spin';
  tx: number;
  ty: number;
  radius: number;
  inner: number;
  delay: number;
  warning: number;
  fired: boolean;
  owner: number;
  damage: number;
  gate?: Point & { angle?: number };
  // A later beat may reacquire once when its marker first becomes visible.
  leadOnReveal?: number;
}
