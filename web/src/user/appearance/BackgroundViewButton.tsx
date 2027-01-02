import { lazy, Suspense } from 'react';
import { useOptionalAppearance } from './context';

const Viewer = lazy(() =>
  import('./BackgroundViewer').then((module) => ({ default: module.BackgroundViewButton })),
);
export function BackgroundViewButton(
  props: { cover?: boolean; requestedScene?: string; onReturn?: () => void } = {},
) {
  const state = useOptionalAppearance()?.state;
  // A sheet preview still needs to return its draft when the current scene disappears.
  const available =
    state && state.selected !== 'default' && state.unlocked.includes(state.selected);
  return available || props.requestedScene ? (
    <Suspense fallback={null}>
      <Viewer {...props} />
    </Suspense>
  ) : null;
}
