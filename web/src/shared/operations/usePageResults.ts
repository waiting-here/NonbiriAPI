import { useId } from 'react';

/** Spread on the start of this list. Keep it mounted when retaining the previous page. */
export function usePageResults(label: string) {
  return {
    id: useId(),
    role: 'group',
    'aria-label': label,
    'data-page-results': '',
    tabIndex: -1,
  } as const;
}

// Act on the page turn itself. A response arriving later must not steal focus
// from the next thing the reader did, or disturb a browser history restore.
export function revealPageResults(id?: string) {
  const start = id ? document.getElementById(id) : null;
  if (!start) return;
  const top = start.getBoundingClientRect().top;
  const margin = Number.parseFloat(getComputedStyle(start).scrollMarginBlockStart) || 0;
  start.focus({ preventScroll: true });
  if (top < margin || top >= window.innerHeight) {
    start.scrollIntoView?.({ block: 'start', inline: 'nearest', behavior: 'instant' });
  }
}
