import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useMatch, useNavigationType } from 'react-router';
import { routePath } from '@shared/routing/routeRegistry';

const interactions = ['pointerdown', 'touchstart', 'wheel', 'keydown'] as const;
export function arrival() {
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

export const DirectoryVisit = createContext<ReturnType<typeof useDirectoryVisit>>(null);

// An explicit return opens a new history entry. Only the current account's
// in-memory visit can associate that action with an originating list card.
export function useGameCenterReturn() {
  const { key } = useLocation();
  return { fromGameKey: key };
}

// Keep one last detail per list, for the lifetime of the current account.
// A detail can change in place (e.g. choosing another pool) before Back.
export function useDirectoryVisit(name: 'activities' | 'games') {
  const path = routePath('user', name);
  const { key, pathname, search, hash, state } = useLocation();
  const index = !!useMatch(path);
  const navigation = useNavigationType();
  const previous = useRef({ key, pathname, index });
  const last = useRef<{ key: string; detailKey: string; href: string } | null>(null);
  const fromGame =
    name === 'games' && navigation === 'PUSH' && typeof state?.fromGameKey === 'string'
      ? state.fromGameKey
      : undefined;
  // Rankings and privacy links have their own destinations.
  const restore = index && (navigation === 'POP' || !!fromGame) && !(name === 'games' && hash);
  const visit = useMemo(
    () =>
      restore
        ? {
            restore: arrival(),
            reveal: !!fromGame,
            previousLink() {
              const origin = last.current;
              if (!origin) return null;
              const matches = fromGame ? origin.detailKey === fromGame : origin.key === key;
              return matches ? origin.href : null;
            },
          }
        : null,
    [key, restore, fromGame],
  );
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = { key, pathname, index };
    const detail = pathname.startsWith(path + '/');
    if (from.index && navigation === 'PUSH' && !index) {
      last.current = detail
        ? { key: from.key, detailKey: key, href: pathname + search + hash }
        : null;
    } else if (detail && from.pathname === pathname && last.current?.detailKey === from.key) {
      // Switching opponents in the same game can replace the search string.
      last.current.detailKey = key;
    }
    if ((index || detail) && navigation === 'PUSH' && from.pathname !== pathname && !hash) {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }
    return visit?.restore.listen();
  }, [hash, index, key, navigation, path, pathname, search, visit]);
  return visit;
}

function focusEntry(page: HTMLElement, href: string, reveal: boolean) {
  if (document.activeElement !== document.body && document.activeElement !== page.closest('main'))
    return;
  if (document.querySelector('dialog[open]')) return;
  const link = Array.from(page.querySelectorAll<HTMLAnchorElement>('a[href]')).find(
    (a) => a.getAttribute('href') === href,
  );
  if (!link || link.tabIndex < 0 || link.getAttribute('aria-disabled') === 'true') return;
  const rect = link.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  if (reveal) {
    // A zoomed card can be taller than the screen. Bring its name into view.
    (link.querySelector('h2') ?? link).scrollIntoView({ block: 'center', behavior: 'instant' });
  } else if (
    rect.top >= window.innerHeight ||
    rect.bottom <= 0 ||
    rect.left >= window.innerWidth ||
    rect.right <= 0
  )
    return;
  link.focus({ preventScroll: true });
}

// Let the browser restore the history position before anchoring the list.
// An optional card should only delay a return to that particular card.
export function useDirectoryRestoration({
  pending,
  pendingLink,
}: { pending?: boolean; pendingLink?: string } = {}) {
  const visit = useContext(DirectoryVisit);
  const [restoring, setRestoring] = useState(!!visit);
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!restoring) return;
    const frame = requestAnimationFrame(() => {
      if (visit?.restore.pending()) {
        const href = visit.previousLink();
        if (href && (pending || href === pendingLink)) return;
        visit.restore.finish();
        if (href && page.current) focusEntry(page.current, href, visit.reveal);
      }
      setRestoring(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [restoring, visit, pending, pendingLink]);
  return { restoring, page, pendingReturn: visit?.restore.pending };
}
