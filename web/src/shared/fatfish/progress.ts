import type { ActivityText } from '@shared/limitedactivities/copy';
import type { EngineState, Level } from './engine/types';
import { stars } from './engine/protocol';
import { TICKS_PER_SECOND } from './engine/types';

export function clockLabel(seconds: number) {
  const time = Math.max(0, Math.ceil(seconds));
  return Math.floor(time / 60) + ':' + String(time % 60).padStart(2, '0');
}
export function mealProgress(level: Level, state: EngineState | null) {
  const counts = state?.bowls ?? [];
  let fed = 0,
    lost = 0;
  for (const fish of state?.fish ?? []) {
    if (fish.status === 'fed') fed++;
    if (fish.status === 'lost') lost++;
  }
  const [earned, passed] = stars(level.thresholds, fed, level.bowls, counts);
  const bowls = level.bowls.map((bowl, i) => {
    const count = counts.find((v) => v.id === bowl.id)?.count ?? 0;
    return { ...bowl, label: String.fromCharCode(65 + i), count, met: count >= bowl.required };
  });
  return {
    fed,
    lost,
    passed,
    earned,
    bowls,
    total: level.fish.length,
    unmet: bowls.filter((b) => !b.met).length,
    need: Math.max(0, level.thresholds[0] - fed),
    seconds: Math.ceil(level.duration_seconds - (state?.tick ?? 0) / TICKS_PER_SECOND),
  };
}
export type MealProgress = ReturnType<typeof mealProgress>;

export function fishFailure(cause: unknown, text: ActivityText) {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (/storage is blocked/i.test(message)) return text('fish.blocked');
  if (/storage|database|transaction|quotaexceedederror|could not be saved|IDB/i.test(message))
    return text('fish.saveError');
  if (/already open|another tab|cannot control/i.test(message))
    return text('common.thisChallengeIsActiveInAnotherTab');
  if (/minimum fish|bowl quotas/i.test(message)) return text('fish.unready');
  if (/window has ended|time is up/i.test(message)) return text('fish.late');
  if (
    /challenge (?:version|content|record|rules|capability)|recovery material|damaged/i.test(message)
  )
    return text('fish.mismatch');
  return text('fish.unavailable');
}
