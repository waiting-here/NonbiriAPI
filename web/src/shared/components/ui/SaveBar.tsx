import { Button } from '@shared/components/ui/Button';
import { type ReactNode, useLayoutEffect, useRef } from 'react';

// Sticky actions appear on the first edit and can wrap onto additional lines.
// Browsers scroll a focused input into the viewport, including the area behind
// a sticky bar. Resizing a dialog or changing text size can also leave
// the same focused control completely outside its scroll area, including a
// save or discard button when the bar stays in document flow.
function keepFocusVisible(bar: HTMLElement, scroller: HTMLElement | null) {
  const field = document.activeElement;
  if (
    !(field instanceof HTMLElement) ||
    !bar.parentElement?.contains(field) ||
    field.closest('dialog') !== bar.closest('dialog') ||
    !field.matches('input,textarea,select,[contenteditable="true"],button,a[href],summary')
  )
    return;
  const actions = bar.getBoundingClientRect();
  const bounds = scroller?.getBoundingClientRect();
  const header =
    !scroller && !field.closest('dialog')
      ? field.ownerDocument.querySelector('.site-header')?.getBoundingClientRect()
      : undefined;
  const viewport = window.visualViewport;
  const start = viewport?.offsetTop ?? 0;
  const top = Math.max(bounds?.top ?? header?.bottom ?? 0, start);
  const bottom = Math.min(
    bounds?.bottom ?? Infinity,
    window.innerHeight,
    start + (viewport?.height || Infinity),
  );
  // A switch's input can fit while its visible indicator is on another line.
  // For a disclosure taller than the available space, center the title instead
  // of scrolling it away again on activation or resize.
  let target = field.closest<HTMLElement>('.nb-toggle,.nb-seg') ?? field;
  let area = target.getBoundingClientRect();
  if (field.matches('summary:focus-visible') && area.height > bottom - top) {
    const title = field.querySelector<HTMLElement>('.nb-fold__title > strong');
    if (title) {
      target = title;
      area = title.getBoundingClientRect();
    }
  }
  const covered =
    !bar.contains(field) &&
    area.bottom > actions.top &&
    area.top < actions.bottom &&
    area.left < actions.right &&
    area.right > actions.left;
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
      if (!parent.matches(':active')) keepFocusVisible(bar, area);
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
      bar.toggleAttribute('data-inline', inline);
      // Reserve the actual sticky area when centering a field below the header.
      // offsetHeight and CSS scroll margins use the same units under page zoom.
      if (inline) parent.style.removeProperty('--nb-savebar-height');
      else parent.style.setProperty('--nb-savebar-height', `${bar.offsetHeight}px`);
      check();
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
