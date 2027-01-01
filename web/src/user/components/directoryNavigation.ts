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

// Keep one last detail per list, for the lifetime of the current account.
// A detail can change in place (e.g. choosing another pool) before Back.
export function useDirectoryVisit(name: 'activities' | 'games') {
  const path = routePath('user', name);
  const { key, pathname, search, hash } = useLocation();
  const index = !!useMatch(path);
  const navigation = useNavigationType();
  const previous = useRef({ key, pathname, index });
  const last = useRef<{ key: string; href: string } | null>(null);
  // Rankings and privacy links have their own destinations.
  const restore = index && navigation === 'POP' && !(name === 'games' && hash);
  const visit = useMemo(
    () =>
      restore
        ? {
            restore: arrival(),
            previousLink() {
              return last.current?.key === key ? last.current.href : null;
            },
          }
        : null,
    [key, restore],
  );
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = { key, pathname, index };
    const detail = pathname.startsWith(path + '/');
    if (from.index && navigation === 'PUSH' && !index) {
      last.current = detail ? { key: from.key, href: pathname + search + hash } : null;
    }
    if ((index || detail) && navigation === 'PUSH' && from.pathname !== pathname && !hash) {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }
    return visit?.restore.listen();
  }, [hash, index, key, navigation, path, pathname, search, visit]);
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
        if (href && page.current) focusEntry(page.current, href);
      }
      setRestoring(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [restoring, visit, pending, pendingLink]);
  return { restoring, page, pendingReturn: visit?.restore.pending };
}
