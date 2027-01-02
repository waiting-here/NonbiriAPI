import { useState, type ReactNode } from 'react';

export function Fold({
  title,
  summary,
  summaryLabel,
  meta,
  children,
  defaultOpen = false,
  plain = false,
  persistKey,
  open: controlledOpen,
  onOpenChange,
  className = '',
  lazy = false,
}: {
  title: ReactNode;
  summary?: ReactNode;
  summaryLabel?: string;
  meta?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  plain?: boolean;
  persistKey?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  lazy?: boolean;
}) {
  const storageKey = persistKey ? `nb.fold.${persistKey}` : null;
  const [localOpen, setOpen] = useState(() => {
    if (!storageKey) return defaultOpen;
    try {
      const saved = sessionStorage.getItem(storageKey);
      return saved === '1' ? true : saved === '0' ? false : defaultOpen;
    } catch {
      return defaultOpen;
    }
  });
  const open = controlledOpen ?? localOpen;
  const [visited, setVisited] = useState(open);
  if (open && !visited) setVisited(true);
  function update(next: boolean) {
    if (next === open) return;
    setOpen(next);
    onOpenChange?.(next);
    if (storageKey) {
      try {
        sessionStorage.setItem(storageKey, next ? '1' : '0');
      } catch {
        // Disclosure remains usable when browser storage is unavailable.
      }
    }
  }
  const heading = (
    <span className="nb-fold__title">
      <strong>{title}</strong>
      {summary ? <span>{summary}</span> : null}
    </span>
  );
  return (
    <details
      className={`nb-fold${plain ? ' nb-fold--plain' : ''} ${className}`.trim()}
      open={open}
      onToggle={(event) => update(event.currentTarget.open)}
    >
      <summary
        aria-label={summaryLabel}
        title={summaryLabel}
        onFocus={(event) => {
          const item = event.currentTarget;
          if (event.target !== item || !item.matches(':focus-visible:not(:active)')) return;
          // Reverse tab navigation can reveal only the tail of a description
          // that is taller than the viewport. Reveal the name as well.
          item.querySelector('.nb-fold__title > strong')?.scrollIntoView?.({
            block: 'nearest',
            inline: 'nearest',
            behavior: 'instant',
          });
        }}
        onClick={(event) => {
          event.preventDefault();
          update(!open);
        }}
      >
        {meta || meta === 0 ? (
          <span className="nb-fold__heading">
            {heading}
            <span className="nb-fold__meta">{meta}</span>
          </span>
        ) : (
          heading
        )}
      </summary>

      {!lazy || visited ? <div className="nb-fold__body">{children}</div> : null}
    </details>
  );
}
