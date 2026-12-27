import { useLayoutEffect, useRef } from 'react';

// The introduction survives page changes, even while the old buttons disappear.
// Only follow a navigation the reader started, and only while focus is still here.
export function useHistoryPageFocus<T extends HTMLElement>(loading: boolean) {
  const intro = useRef<HTMLParagraphElement>(null);
  const item = useRef<T>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const empty = useRef<HTMLParagraphElement>(null);
  const requested = useRef(false);
  const begin = () => {
    requested.current = true;
    intro.current?.focus({ preventScroll: true });
    intro.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  };
  useLayoutEffect(() => {
    if (!requested.current) return;
    const start = intro.current;
    if (!start || start.ownerDocument.activeElement !== start) {
      requested.current = false;
      return;
    }
    if (loading) return;
    requested.current = false;
    const target = retry.current ?? item.current ?? empty.current ?? start;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
  });
  return { begin, intro, item, retry, empty };
}
