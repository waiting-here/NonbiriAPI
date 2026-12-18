import { Button } from '@shared/components/ui/Button';
import { useEffect, useEffectEvent, useId, useRef, type ReactNode } from 'react';
import './expandable-panel.css';

export function ExpandablePanel({
  open,
  onClose,
  title,
  closeLabel,
  busy = false,
  children,
  unmountOnClose = false,
  dismissOnEscape = false,
  footer,
  initialFocus,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  closeLabel: string;
  busy?: boolean;
  unmountOnClose?: boolean;
  dismissOnEscape?: boolean;
  children: ReactNode;
  footer?: ReactNode;
  initialFocus?: (panel: HTMLElement) => HTMLElement | null;
}) {
  const ref = useRef<HTMLElement>(null);
  const titleID = useId();
  const focusOnOpen = useEffectEvent((panel: HTMLElement) => {
    const field = initialFocus?.(panel);
    if (field && panel.contains(field)) {
      field.scrollIntoView?.({ block: 'center' });
      field.focus({ preventScroll: true });
    } else {
      panel.scrollIntoView?.({ block: 'start' });
      panel.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
    }
  });
  useEffect(() => {
    if (!open || !ref.current) return;
    const previous = document.activeElement;
    focusOnOpen(ref.current);
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open]);
  if (!open && unmountOnClose) return null;
  return (
    <section
      ref={ref}
      hidden={!open}
      onKeyDown={(event) => {
        if (dismissOnEscape && event.key === 'Escape' && !event.defaultPrevented && !busy) {
          event.stopPropagation();
          onClose();
        }
      }}
      className="nb-expandable-panel"
      aria-labelledby={titleID}
      aria-busy={busy}
    >
      <div className="nb-expandable-panel__head">
        <h2 id={titleID} tabIndex={-1}>
          {title}
        </h2>
        <Button type="button" disabled={busy} onClick={onClose}>
          {closeLabel}
        </Button>
      </div>
      <div className="nb-expandable-panel__body">{children}</div>
      {footer ? <div className="nb-expandable-panel__foot">{footer}</div> : null}
    </section>
  );
}
