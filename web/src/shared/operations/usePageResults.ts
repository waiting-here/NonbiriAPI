import { useCallback, useId, useRef } from 'react';

/** For views that replace the entire results panel while the next page loads.
 * Connect request to onTurn and mount the destination with ref={reveal}.
 * A warm-cache hit needs a new key even if there was no loading screen. */
export function usePageTurnOnMount() {
  const origin = useRef<Element | null>(null);
  const request = () => {
    origin.current = document.activeElement;
  };
  const reveal = useCallback((node: HTMLElement | null) => {
    if (!node || !origin.current) return;
    const previous = origin.current;
    origin.current = null;
    if (document.activeElement !== document.body && document.activeElement !== previous) return;
    node.focus({ preventScroll: true });
    node.scrollIntoView?.({ block: 'start', behavior: 'instant' });
  }, []);
  return { request, reveal };
}

/** Spread on the start of this list. Keep it mounted when retaining the previous page. */
export function usePageResults(label: string) {
  return pageResults(useId(), label);
}

export function pageResults(id: string, label: string) {
  return {
    id,
    role: 'group',
    'aria-label': label,
    'data-page-results': '',
    tabIndex: -1,
  } as const;
}

function alignPageStart(start: HTMLElement) {
  const top = start.getBoundingClientRect().top;
  const margin = Number.parseFloat(getComputedStyle(start).scrollMarginBlockStart) || 0;
  // A sheet, picker or detail panel can clip the list even when its start is
  // inside the browser viewport. Leave a visible list in place.
  const containers: HTMLElement[] = [];
  let first = 0;
  let last = window.innerHeight;
  for (
    let parent = start.parentElement;
    parent && parent !== document.body;
    parent = parent.parentElement
  ) {
    const style = getComputedStyle(parent);
    if (!style.overflowY || style.overflowY === 'visible') continue;
    containers.push(parent);
    const box = parent.getBoundingClientRect();
    first = Math.max(first, box.top + parent.clientTop);
    last = Math.min(last, box.bottom);
  }
  if (top < first + margin || top >= last) {
    start.scrollIntoView?.({ block: 'start', inline: 'nearest', behavior: 'instant' });
  }
  return containers;
}

// Move focus only on the user's page turn. A shorter summary above the list
// can shift it out of view when the new rows arrive. Correct that shift once,
// only if the reader hasn't already moved focus or scrolled away.
export function revealPageResults(id?: string) {
  const start = id ? document.getElementById(id) : null;
  if (!start) return;
  start.focus({ preventScroll: true });
  const positions = alignPageStart(start).map((element) => ({ element, top: element.scrollTop }));
  const pageTop = window.scrollY;
  return () => {
    if (
      document.activeElement !== start ||
      window.scrollY !== pageTop ||
      positions.some(({ element, top }) => element.scrollTop !== top)
    )
      return;
    alignPageStart(start);
  };
}
