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
  function listen() {
    if (done) return;
    for (const event of interactions)
      window.addEventListener(event, finish, { capture: true, passive: true });
    return clear;
  }
  return { pending: () => !done, finish, listen };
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
    return visit?.listen();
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

export const ActivityVisit = createContext<ReturnType<typeof useActivityVisit>>(null);

// Remember only the last detail entered from this account's activity list.
// Navigating forward can reopen the detail with a different pool selected.
export function useActivityVisit() {
  const list = useRef<string | null>(null);
  const last = useRef<{ key: string; href: string } | null>(null);
  const { key, pathname, search, hash } = useLocation();
  const index = !!useMatch(routePath('user', 'activities'));
  const navigation = useNavigationType();
  const visit = useMemo(
    () =>
      index && navigation === 'POP'
        ? {
            restore: arrival(),
            previousLink() {
              return last.current?.key === key ? last.current.href : null;
            },
          }
        : null,
    [index, key, navigation],
  );
  useLayoutEffect(() => {
    if (list.current && navigation === 'PUSH' && !index) {
      last.current = pathname.startsWith(routePath('user', 'activities') + '/')
        ? { key: list.current, href: pathname + search + hash }
        : null;
    }
    list.current = index ? key : null;
    return visit?.restore.listen();
  }, [hash, index, key, navigation, pathname, search, visit]);
  return visit;
}

function focusEntry(page: HTMLElement, href: string) {
  if (document.activeElement !== document.body && document.activeElement !== page.closest('main'))
    return;
  if (document.querySelector('dialog[open]')) return;
  const link = Array.from(page.querySelectorAll<HTMLAnchorElement>('a[href]')).find(
    (a) => a.getAttribute('href') === href,
  );
  if (!link || link.tabIndex < 0 || link.getAttribute('aria-disabled') === 'true') return;
  const rect = link.getBoundingClientRect();
  if (
    rect.width &&
    rect.height &&
    rect.top < window.innerHeight &&
    rect.bottom > 0 &&
    rect.left < window.innerWidth &&
    rect.right > 0
  )
    link.focus({ preventScroll: true });
}

// Let the browser restore the saved position before anchoring the remounted
// list or following an old sign-in fragment a second time.
export function useActivityRestoration() {
  const navigation = useNavigationType();
  const [restoring, setRestoring] = useState(navigation === 'POP');
  const page = useRef<HTMLDivElement>(null);
  const visit = useContext(ActivityVisit);
  useLayoutEffect(() => {
    if (!restoring) return;
    const frame = requestAnimationFrame(() => {
      if (visit?.restore.pending()) {
        visit.restore.finish();
        const href = visit.previousLink();
        if (href && page.current) focusEntry(page.current, href);
      }
      setRestoring(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [restoring, visit]);
  return { restoring, page };
}

type GachaReading = {
  key: string;
  pool: string;
  english: boolean;
  width: number;
  height: number;
  font: string;
  zoom: string;
  content: number;
  y: number;
};

export const GachaVisit = createContext<ReturnType<typeof useGachaNavigation>>(null);

// Only the last pool's position belongs to this mounted account. The game
// still loads its current state on entry, including any pending operation.
export function useGachaNavigation(active: boolean) {
  const { key, hash } = useLocation();
  const navigation = useNavigationType();
  const last = useRef<GachaReading | null>(null);
  const visit = useMemo(
    () =>
      active && !hash
        ? {
            key,
            takePosition() {
              const position = last.current;
              last.current = null;
              return position;
            },
            savePosition(position: GachaReading) {
              last.current = position;
            },
            restore: navigation === 'POP' ? arrival() : null,
          }
        : null,
    [active, hash, key, navigation],
  );
  useLayoutEffect(() => visit?.restore?.listen(), [visit]);
  return visit;
}

export function useGachaReading(ready: boolean, pool: string | null, english: boolean) {
  const visit = useContext(GachaVisit);
  useLayoutEffect(() => {
    if (!visit || !ready) return;
    const { key, restore } = visit;
    const previous = visit.takePosition();
    if (!pool) {
      restore?.finish();
      return;
    }
    const root = document.documentElement;
    const apply = () => {
      if (!restore?.pending()) return;
      restore.finish();
      if (
        !previous ||
        previous.key !== key ||
        previous.pool !== pool ||
        previous.english !== english ||
        previous.width !== window.innerWidth ||
        previous.height !== window.innerHeight ||
        document.querySelector('dialog[open]')
      )
        return;
      const style = getComputedStyle(root);
      if (previous.font !== style.fontSize || previous.zoom !== style.zoom) return;
      // Follow a moved footer only when the reader was at the very end.
      const atEnd = previous.y > 0 && previous.content - previous.height - previous.y <= 2;
      if (!atEnd && Math.abs(root.scrollHeight - previous.content) > 2) return;
      window.scrollTo({ top: atEnd ? root.scrollHeight : previous.y, behavior: 'instant' });
    };
    let frame: number | undefined;
    if (restore?.pending()) {
      frame = requestAnimationFrame(() => {
        // WebKit can paint the pool before reserving room for the draw bar.
        if (restore.pending() && previous && Math.abs(root.scrollHeight - previous.content) > 2)
          frame = requestAnimationFrame(apply);
        else apply();
      });
    }
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      const style = getComputedStyle(root);
      visit.savePosition({
        key,
        pool,
        english,
        width: window.innerWidth,
        height: window.innerHeight,
        font: style.fontSize,
        zoom: style.zoom,
        content: root.scrollHeight,
        y: window.scrollY,
      });
    };
  }, [visit, ready, pool, english]);
}
