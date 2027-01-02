import { useEffect, useRef } from 'react';

/** Keep record navigation inside the open sheet and return to the last row on close. */
export function useInspectionFocus(selected: string | null, restoreList = true) {
  const list = useRef<HTMLDivElement>(null);
  const record = useRef<HTMLDivElement>(null);
  const originRef = useRef<HTMLElement | null>(null);
  const previous = useRef<string | null>(null);

  useEffect(() => {
    const old = previous.current;
    previous.current = selected;
    if (selected) {
      // Keep the sheet mounted across records. A deep link may focus a specific attempt.
      const node = record.current;
      const viewport = node?.closest('.nb-sheet__body');
      if (viewport) viewport.scrollTop = 0;
      const sheet = node?.closest('[role="dialog"]');
      if (sheet) sheet.scrollTop = 0;
      if (old && !node?.contains(document.activeElement)) {
        sheet?.querySelector('h2')?.focus({ preventScroll: true });
      }
    } else if (old) {
      const opener = originRef.current;
      originRef.current = null;
      if (!restoreList) return;
      // Wait until the modal releases inertness. Adjacent navigation should
      // return to the last inspected row, not always the first row opened.
      const frame = requestAnimationFrame(() => {
        const triggers = list.current?.querySelectorAll<HTMLElement>('[data-inspect-id]');
        const row = triggers && Array.from(triggers).find((item) => item.dataset.inspectId === old);
        const target =
          opener?.isConnected && !opener.dataset.inspectId
            ? opener
            : (row ?? (opener?.isConnected ? opener : list.current));
        if (!target) return;
        target.focus({ preventScroll: true });
        if (row === target && opener !== target)
          target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [selected, restoreList]);

  return { list, record, originRef };
}
