import { useEffect, useRef, type ReactNode } from 'react';
import { Sheet } from '@shared/components/ui';
import './inspection.css';

interface Props {
  selected: string | null;
  title: ReactNode;
  closeLabel: string;
  onClose: () => void;
  navigation?: ReactNode;
  detail: ReactNode;
  children: ReactNode;
}

/** Keep the filter, column widths and scroll anchor independent of the inspector. */
export function InspectionWorkspace({
  selected,
  title,
  closeLabel,
  onClose,
  navigation,
  detail,
  children,
}: Props) {
  const list = useRef<HTMLDivElement>(null);
  const record = useRef<HTMLDivElement>(null);
  const origin = useRef<HTMLElement | null>(null);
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
      const opener = origin.current;
      origin.current = null;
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
  }, [selected]);

  return (
    <div className="inspection-workspace">
      <div
        ref={list}
        tabIndex={-1}
        className="inspection-list"
        onFocusCapture={(event) => {
          const trigger = event.target.closest<HTMLElement>('[data-inspect-trigger]');
          if (trigger) origin.current = trigger;
        }}
      >
        {children}
      </div>
      {selected && (
        <Sheet
          open
          title={title}
          size="lg"
          closeLabel={closeLabel}
          onClose={onClose}
          footer={navigation}
        >
          <div key={selected} ref={record} className="inspection-record" data-record={selected}>
            {detail}
          </div>
        </Sheet>
      )}
    </div>
  );
}
