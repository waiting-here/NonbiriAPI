import { useCallback, useEffect, useRef } from 'react';

// Tabs can finish laying out after a form mounts, and browser Back can
// restore an old offset. Never reclaim focus after the reader has moved.
export function revealAfterLayout(target: HTMLElement, block: 'start' | 'center' = 'start') {
  requestAnimationFrame(() => {
    if (target.isConnected && target.ownerDocument.activeElement === target) {
      target.scrollIntoView?.({ block, behavior: 'instant' });
    }
  });
}

export function focusAndReveal(
  target: HTMLElement | null | undefined,
  block: 'start' | 'center' = 'start',
) {
  if (!target) return;
  target.focus({ preventScroll: true });
  revealAfterLayout(target, block);
}

/** Keep details and their originating list reachable after navigation. */
export function useDetailNavigation<
  ListElement extends HTMLElement = HTMLDivElement,
  DetailElement extends HTMLElement = HTMLDivElement,
>(selection: string, ready: boolean | 'nested' | 'after-layout' = true) {
  const listNode = useRef<ListElement | null>(null);
  const detailNode = useRef<DetailElement | null>(null);
  const previousSelection = useRef('');
  const returnTarget = useRef<HTMLElement | null>(null);
  const pendingNavigation = useRef<string | null>(null);
  const pendingFocus = useRef<HTMLElement | null>(null);

  const listRef = useCallback((node: ListElement | null) => {
    listNode.current = node;
  }, []);
  const detailRef = useCallback((node: DetailElement | null) => {
    detailNode.current = node;
  }, []);

  const remember = useCallback((trigger?: HTMLElement) => {
    // Touch activation need not focus the button before its list unmounts.
    const active = trigger ?? document.activeElement;
    if (
      active instanceof HTMLElement &&
      listNode.current?.contains(active) &&
      !detailNode.current?.contains(active)
    )
      returnTarget.current = active;
  }, []);

  useEffect(() => {
    const previous = previousSelection.current;
    if (previous !== selection) {
      previousSelection.current = selection;
      const active = document.activeElement;
      pendingFocus.current =
        active instanceof HTMLElement && active !== document.body ? active : null;
      if (selection) {
        // Some activations leave focus on a different row. Never replace
        // the trigger supplied by the click with that stale focus.
        if (!returnTarget.current) remember();
        pendingNavigation.current = selection;
      } else if (previous) {
        pendingNavigation.current = '';
      }
    }

    // The detail shell mounts before its list and detail queries have settled.
    // Keep the navigation pending until the caller reports that the layout is
    // complete, so a later list response cannot move the focused target away.
    if (!ready || pendingNavigation.current !== selection) return;
    // A deep link can have its own destination inside this detail. Consume the
    // outer request even if a later page turn clears that inner selection.
    if (selection && ready === 'nested') {
      pendingNavigation.current = null;
      pendingFocus.current = null;
      return;
    }
    const active = document.activeElement;
    const currentFocus =
      active instanceof HTMLElement && active !== document.body && active.isConnected
        ? active
        : null;
    // Loading can disable the trigger and blur it to body. Only a different
    // focused element should cancel the pending navigation.
    if (currentFocus && currentFocus !== pendingFocus.current) {
      pendingNavigation.current = null;
      pendingFocus.current = null;
      return;
    }
    if (selection) {
      const target = detailNode.current;
      if (!target) return;
      target.focus({ preventScroll: true });
      if (ready === 'after-layout') revealAfterLayout(target);
      else target.scrollIntoView?.({ block: 'start', behavior: 'instant' });
    } else {
      const remembered = returnTarget.current;
      const list = listNode.current;
      const candidate = remembered?.isConnected
        ? remembered
        : remembered?.id
          ? list?.ownerDocument.getElementById(remembered.id)
          : null;
      const target =
        candidate &&
        list?.contains(candidate) &&
        !candidate.matches(':disabled') &&
        !candidate.closest('[hidden], [inert]')
          ? candidate
          : list;
      if (!target) return;
      target.focus({ preventScroll: true });
      // A source card can span the entire visible area. Nearest would keep
      // its title offscreen. The station header can occupy up to a third.
      const viewport = Math.min(window.innerHeight, window.visualViewport?.height ?? Infinity);
      const tall = target.getBoundingClientRect().height > (2 * viewport) / 3;
      if (tall) revealAfterLayout(target);
      else target.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
      returnTarget.current = null;
    }
    pendingNavigation.current = null;
    pendingFocus.current = null;
  }, [ready, selection, remember]);

  return { listRef, detailRef, remember };
}
