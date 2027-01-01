import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { useLocation, useMatch, useNavigationType } from 'react-router';
import { routePath } from '@shared/routing/routeRegistry';

const interactions = ['pointerdown', 'touchstart', 'wheel', 'keydown'] as const;
function arrival() {
  let done = false;
  function clear() {
    for (const event of interactions) window.removeEventListener(event, finish, true);
  }
  function finish() {
    done = true;
    clear();
  }
  return { pending: () => !done, finish, clear };
}
export const AttendanceArrival = createContext<ReturnType<typeof arrival> | null>(null);

// Observe input from the route change, including while the page bundle loads.
export function useActivityNavigation() {
  const location = useLocation();
  const navigation = useNavigationType();
  const section = useMatch(routePath('user', 'activities') + '/*');
  const addressed = !!section && !section.params['*'] && location.hash === '#attendance';
  const visit = useMemo(() => (addressed ? arrival() : null), [addressed]);
  const previous = useRef(location);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = location;
    if (navigation === 'POP' && from !== location) visit?.finish();
    // Only an explicit navigation to a different page starts at the top.
    if (section && navigation === 'PUSH' && from.pathname !== location.pathname && !location.hash) {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }
    if (!visit?.pending()) return;
    for (const event of interactions)
      window.addEventListener(event, visit.finish, { capture: true, passive: true });
    return visit.clear;
  }, [location, navigation, section, visit]);
  return visit;
}

export function useAttendanceDestination(
  heading: RefObject<HTMLHeadingElement | null>,
  poolsPending: boolean,
) {
  const visit = useContext(AttendanceArrival);
  const [directoryReady, setDirectoryReady] = useState(false);
  useLayoutEffect(() => {
    const target = heading.current;
    if (!visit?.pending() || !target) return;
    const frame = requestAnimationFrame(() => {
      if (!visit.pending() || !target.isConnected) return;
      // The two optional card lists above sign-in can arrive independently.
      if (!poolsPending && directoryReady) visit.finish();
      if (document.activeElement !== target) target.focus({ preventScroll: true });
      target.scrollIntoView({ behavior: 'instant', block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [heading, visit, poolsPending, directoryReady]);
  return { requested: !!visit, onDirectoryReady: visit ? setDirectoryReady : undefined };
}

// Let the browser restore the saved position before anchoring the remounted
// list or following an old sign-in fragment a second time.
export function useActivityRestoration() {
  const navigation = useNavigationType();
  const [restoring, setRestoring] = useState(navigation === 'POP');
  useLayoutEffect(() => {
    if (!restoring) return;
    const frame = requestAnimationFrame(() => setRestoring(false));
    return () => cancelAnimationFrame(frame);
  }, [restoring]);
  return restoring;
}
