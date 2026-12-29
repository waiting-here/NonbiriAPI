import { useCallback, useEffect, useRef, type FocusEvent } from 'react';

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

// A dialog can return focus to a step without another button click. Keep that
// line visible through changes in viewport or type size. Never follow background
// progress or reclaim the position after the reader scrolls or leaves.
export function useBatchStepFocus({ followContent = false } = {}) {
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);
  return useCallback(
    ({ currentTarget: step }: FocusEvent<HTMLElement>) => {
      cancel.current?.();
      const doc = step.ownerDocument;
      const view = doc.defaultView;
      if (!view?.ResizeObserver) return;
      const root = doc.documentElement;
      let width = root.clientWidth;
      let height = view.innerHeight;
      let fontSize = view.getComputedStyle(root).fontSize;
      let extent = root.scrollHeight;
      let offset: number | undefined;
      const stop = () => {
        observer.disconnect();
        step.removeEventListener('blur', stop);
        view.removeEventListener('scroll', onScroll);
        view.removeEventListener('resize', align);
        if (cancel.current === stop) cancel.current = null;
      };
      const inset = () => parseFloat(view.getComputedStyle(step).scrollMarginBlockStart) || 0;
      const atEnd = (length: number) =>
        offset !== undefined &&
        offset > length - height &&
        Math.abs(view.scrollY + height - length) <= 1;
      const onScroll = () => {
        if (
          offset === undefined ||
          view.scrollY === offset ||
          root.clientWidth !== width ||
          view.innerHeight !== height
        )
          return;
        // Several preceding cards can shrink at once, leaving the original
        // position past the end. Let the resize observer handle that clamp.
        if (followContent && root.scrollHeight !== extent && atEnd(root.scrollHeight)) return;
        // A key can finish loading at the exact moment the reader scrolls.
        // Let the reader leave the heading even then. Batch dialogs can
        // restore their own offset as results arrive in the background.
        if (
          (followContent || root.scrollHeight === extent) &&
          Math.abs(step.getBoundingClientRect().top - inset()) > 1
        )
          return stop();
        offset = view.scrollY;
      };
      const align = () => {
        if (!step.isConnected || doc.activeElement !== step) return stop();
        const previousExtent = extent;
        extent = root.scrollHeight;
        const nextWidth = root.clientWidth;
        const nextHeight = view.innerHeight;
        const nextSize = view.getComputedStyle(root).fontSize;
        // The first observation follows the initial reveal or dialog restoration.
        if (offset === undefined) offset = view.scrollY;
        // A preceding key can finish loading and shrink without a viewport
        // change. Other workflows should ignore background progress updates.
        const contentChanged = followContent && extent !== previousExtent;
        if (
          !contentChanged &&
          width === nextWidth &&
          height === nextHeight &&
          fontSize === nextSize
        )
          return;
        width = nextWidth;
        height = nextHeight;
        fontSize = nextSize;
        const rect = step.getBoundingClientRect();
        const top = inset();
        // WebKit can clamp to either document height when a new viewport
        // height takes effect before the new width has reflowed the page.
        const clamped = view.scrollY === 0 || atEnd(extent) || atEnd(previousExtent);
        if (!clamped && view.scrollY !== offset && (rect.bottom <= 0 || rect.top >= height))
          return stop();
        if (rect.top < top - 1 || (rect.bottom > height && rect.top > top + 1))
          step.scrollIntoView({ block: 'start', behavior: 'instant' });
        offset = view.scrollY;
      };
      const observer = new view.ResizeObserver(align);
      // A height-only change may leave the document's dimensions untouched.
      view.addEventListener('resize', align);
      observer.observe(root);
      step.addEventListener('blur', stop);
      view.addEventListener('scroll', onScroll, { passive: true });
      cancel.current = stop;
    },
    [followContent],
  );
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
