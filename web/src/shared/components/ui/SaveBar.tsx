import { Button } from '@shared/components/ui/Button';
import { type ReactNode, useLayoutEffect, useRef } from 'react';

// Sticky actions appear on the first edit and can wrap onto additional lines.
// Browsers scroll a focused input into the viewport, including the area behind
// a sticky bar. Move it only if the bar actually overlaps the control.
function keepEditorVisible(bar: HTMLElement) {
  const field = document.activeElement;
  if (
    !(field instanceof HTMLElement) ||
    !bar.parentElement?.contains(field) ||
    bar.contains(field) ||
    field.closest('dialog') !== bar.closest('dialog') ||
    !field.matches('input,textarea,select,[contenteditable="true"],button')
  )
    return;
  const target = field.closest<HTMLElement>('.nb-toggle,.nb-seg') ?? field;
  const area = target.getBoundingClientRect();
  const actions = bar.getBoundingClientRect();
  if (
    area.bottom > actions.top &&
    area.top < actions.bottom &&
    area.left < actions.right &&
    area.right > actions.left
  ) {
    target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  }
}

export function SaveBar({
  dirtyCount,
  scope,
  busy,
  saveDisabled,
  onSave,
  onDiscard,
  saveLabel,
  discardLabel,
  dirtyLabel,
}: {
  dirtyCount: number;
  scope?: ReactNode;
  busy?: boolean;
  saveDisabled?: boolean;
  onSave: () => void;
  onDiscard: () => void;
  saveLabel: string;
  discardLabel: string;
  dirtyLabel: (count: number) => string;
}) {
  const element = useRef<HTMLDivElement>(null);
  const visible = dirtyCount > 0;
  useLayoutEffect(() => {
    const bar = element.current;
    const parent = bar?.parentElement;
    if (!bar || !parent) return;
    const check = () => {
      // A pointer press focuses the target before the click. Moving a partially
      // covered button at that point makes the release land on a different row.
      if (!parent.matches(':active')) keepEditorVisible(bar);
    };
    check();
    parent.addEventListener('focusin', check);
    parent.addEventListener('click', check);
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    sizes?.observe(bar);
    return () => {
      parent.removeEventListener('focusin', check);
      parent.removeEventListener('click', check);
      sizes?.disconnect();
    };
  }, [visible]);
  if (!visible) return null;
  return (
    <div ref={element} className="nb-savebar" role="region" aria-label={dirtyLabel(dirtyCount)}>
      <span className="nb-savebar__state" aria-live="polite">
        <strong>{dirtyLabel(dirtyCount)}</strong>
        {scope ? <> · {scope}</> : null}
      </span>
      <span className="nb-savebar__actions">
        <Button
          type="button"

          disabled={busy}
          onClick={onDiscard}
        >
          {discardLabel}
        </Button>
        <Button type="button" variant="primary" disabled={busy || saveDisabled} onClick={onSave}>
          {saveLabel}
        </Button>
      </span>
    </div>
  );
}
