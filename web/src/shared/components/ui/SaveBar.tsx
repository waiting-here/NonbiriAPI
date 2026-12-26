import { Button } from '@shared/components/ui/Button';
import { type ReactNode, useLayoutEffect, useRef } from 'react';

// Sticky actions appear on the first edit and can wrap onto additional lines.
// Browsers scroll a focused input into the viewport, including the area behind
// a sticky bar. Resizing a dialog or changing text size can also leave
// the same focused control completely outside its scroll area.
function keepEditorVisible(bar: HTMLElement, scroller: HTMLElement | null) {
  const field = document.activeElement;
  if (
    !(field instanceof HTMLElement) ||
    !bar.parentElement?.contains(field) ||
    bar.contains(field) ||
    field.closest('dialog') !== bar.closest('dialog') ||
    !field.matches('input,textarea,select,[contenteditable="true"],button,a[href],summary')
  )
    return;
  const target = field.closest<HTMLElement>('.nb-toggle,.nb-seg') ?? field;
  const area = target.getBoundingClientRect();
  const actions = bar.getBoundingClientRect();
  const covered =
    area.bottom > actions.top &&
    area.top < actions.bottom &&
    area.left < actions.right &&
    area.right > actions.left;
  // A switch's native input can fit while its visible indicator is on a
  // different line. Check the whole control, including after a resize.
  const bounds = scroller?.getBoundingClientRect();
  const header =
    !scroller && !field.closest('dialog')
      ? field.ownerDocument.querySelector('.site-header')?.getBoundingClientRect()
      : undefined;
  const top = Math.max(bounds?.top ?? header?.bottom ?? 0, 0);
  const bottom = Math.min(bounds?.bottom ?? Infinity, window.innerHeight);
  const center = area.top + area.height / 2;
  const clipped =
    area.height > 0 &&
    (area.height <= bottom - top
      ? area.top < top || area.bottom > bottom
      : center < top || center > bottom);
  if (covered || clipped) {
    target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  }
}

function scrollArea(parent: HTMLElement) {
  for (
    let node: HTMLElement | null = parent;
    node && node !== document.body;
    node = node.parentElement
  ) {
    if (/^(auto|scroll|hidden)$/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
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
      if (!parent.matches(':active')) keepEditorVisible(bar, area);
    };
    const viewport = window.visualViewport;
    const area = scrollArea(parent);
    const fit = () => {
      // Keep the middle third free for the field brought into view on focus.
      const height = Math.min(
        window.innerHeight,
        viewport?.height || Infinity,
        area?.clientHeight || Infinity,
      );
      const inline = bar.getBoundingClientRect().height > height / 3;
      const moving = inline !== bar.hasAttribute('data-inline');
      bar.toggleAttribute('data-inline', inline);
      // Reserve the actual sticky area when centering a field below the header.
      // offsetHeight and CSS scroll margins use the same units under page zoom.
      if (inline) parent.style.removeProperty('--nb-savebar-height');
      else parent.style.setProperty('--nb-savebar-height', `${bar.offsetHeight}px`);
      if (moving && inline && bar.contains(document.activeElement) && !parent.matches(':active')) {
        document.activeElement?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      }
      if (!parent.matches(':active')) keepEditorVisible(bar, area);
    };
    fit();
    window.addEventListener('resize', fit);
    viewport?.addEventListener('resize', fit);
    parent.addEventListener('focusin', check);
    parent.addEventListener('click', check);
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    sizes?.observe(bar);
    if (area) sizes?.observe(area);
    return () => {
      window.removeEventListener('resize', fit);
      viewport?.removeEventListener('resize', fit);
      parent.removeEventListener('focusin', check);
      parent.removeEventListener('click', check);
      sizes?.disconnect();
      parent.style.removeProperty('--nb-savebar-height');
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
        <Button type="button" disabled={busy} onClick={onDiscard}>
          {discardLabel}
        </Button>
        <Button type="button" variant="primary" disabled={busy || saveDisabled} onClick={onSave}>
          {saveLabel}
        </Button>
      </span>
    </div>
  );
}
