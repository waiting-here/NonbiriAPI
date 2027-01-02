import { createContext, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';

type GameReturn = {
  key: string;
  pathname: string;
  section: string;
};

let previous: GameReturn | undefined;
const interactions = ['pointerdown', 'keydown', 'wheel', 'touchstart'];

// Watch from the route boundary, before the lazy game or its data arrive.
// Only the request that is still current may move the reader.
export function useGameNavigation() {
  const location = useLocation();
  const action = useNavigationType();
  const completed = useRef<typeof location | null>(null);
  const visit = useMemo(() => {
    function clear() {
      for (const event of interactions) window.removeEventListener(event, finish, true);
    }
    function finish() {
      completed.current = location;
      clear();
    }
    return {
      location,
      clear,
      finish,
      finished: () => completed.current === location,
      returning: () =>
        action === 'POP' &&
        previous?.key === location.key &&
        previous.pathname === location.pathname
          ? previous.section
          : undefined,
    };
  }, [location, action]);
  useLayoutEffect(() => {
    if (
      location.hash === '#game-rankings' ||
      location.hash === '#game-privacy' ||
      visit.returning()
    ) {
      for (const event of interactions)
        window.addEventListener(event, visit.finish, { capture: true, passive: true });
    }
    return () => {
      visit.clear();
      // The destination carries its origin so Forward, then Back also restores it.
      previous = location.state?.gameReturn;
    };
  }, [location, visit]);
  return visit;
}

export const GameNavigation = createContext<ReturnType<typeof useGameNavigation> | null>(null);

export function focusRanking(target: HTMLElement) {
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'start', behavior: 'instant' });
  // On a phone the selected tab can be several rows below the anchor.
  target
    .querySelector<HTMLElement>(':scope > .rank-switcher [role="tab"][aria-selected="true"]')
    ?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
}

export function useRankingDestination(
  pending: boolean,
  {
    show,
    layoutPending,
    id = 'game-rankings',
  }: {
    show?: (open: boolean) => void;
    layoutPending?: boolean;
    id?: 'game-rankings' | 'game-privacy';
  } = {},
) {
  const visit = useContext(GameNavigation);
  useLayoutEffect(() => {
    if (
      !visit ||
      visit.location.hash !== '#' + id ||
      visit.finished() ||
      visit.returning() ||
      pending
    )
      return;
    const target = document.getElementById(id);
    if (!target) {
      visit.finish();
      return;
    }
    show?.(true);
    const frame = requestAnimationFrame(() => {
      if (visit.finished() || !target.isConnected) return;
      // Show immediately, then realign if a late game card moves the board.
      if (!layoutPending) visit.finish();
      focusRanking(target);
    });
    return () => cancelAnimationFrame(frame);
  }, [visit, pending, show, layoutPending, id]);
}
