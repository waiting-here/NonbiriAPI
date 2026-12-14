import { lazy, Suspense } from 'react';
import { useArtworkPolicy } from '@shared/artwork/context';
import { isLunarTheme, lunarMoment } from '../activities/gacha/special-scenes';
import { ArtworkStage } from './stage';
import { eligibleMoment, useOptionalAppearance } from './context';

const Scene = lazy(() =>
  import('./SceneBackdrop').then((module) => ({ default: module.AppearanceBackdrop })),
);

export function ActiveAppearanceBackdrop() {
  const state = useOptionalAppearance()?.state;
  return state?.unlocked.includes(state.selected) ? (
    <AppearanceBackdrop selected={state.selected} moment={eligibleMoment(state)} />
  ) : null;
}

export function AppearanceBackdrop({ selected, moment }: { selected: string; moment?: string }) {
  const policy = useArtworkPolicy();
  if (selected === 'default' || !policy.allowed('appearance:' + selected)) return null;
  const heart = selected === 'heart-moment';
  const key = heart && moment && policy.allowed(policy.momentKeys(moment)) ? moment : undefined;
  const lunar = key ? lunarMoment(key) : undefined;
  // Reserve the portrait lane or the short cover as soon as the selection
  // arrives. Loading the scene must not reflow an already usable table.
  return (
    <ArtworkStage
      group={heart && !key?.startsWith('card:') && !lunar}
      lunar={!!lunar || isLunarTheme(selected)}
    >
      <Suspense fallback={null}>
        <Scene selected={selected} moment={key} />
      </Suspense>
    </ArtworkStage>
  );
}
