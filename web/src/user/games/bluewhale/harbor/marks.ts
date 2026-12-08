import type { Hazard } from './attacks';
import type { Foe, Point } from './run';

export type CueKind = 'fin' | 'chain' | 'basket' | 'crate' | 'flag' | 'pump' | 'rod';
export interface EncounterCue {
  kind: CueKind;
  at: Point;
  radius: number;
  ghosts?: Point[];
  landed?: boolean;
  pool?: boolean;
  warningStarted?: boolean;
  locked?: boolean;
  loaded?: boolean;
  baited?: boolean;
  pivot?: Point;
  axis?: number;
  side?: number;
  reach?: number;
}
export function grade(tier: number) {
  return tier < 3 ? 0 : tier < 5 ? 1 : tier === 5 ? 2 : 3;
}
export function beeBraking(foe: Foe, hazards: readonly Hazard[]) {
  if (foe.kind !== 'rate' || foe.lunge) return false;
  if (foe.tuning.tier < 3) return foe.next < 0.68;
  return (
    foe.committed > 0 &&
    hazards.some(
      (h) => h.owner === foe.id && h.shape === 'lane' && !h.fired && h.delay <= h.warning,
    )
  );
}
