import { useLayoutEffect, useRef } from 'react';

type Feedback = {
  message: HTMLElement | null | undefined;
  group?: HTMLElement | null;
  center?: boolean;
};

function showResult({ message, group, center }: Feedback, trigger: Element | null) {
  if (!message?.isConnected) return;
  group ??= message;
  const active = document.activeElement;
  const pageHasFocus = active === document.body || active === group.closest('main');
  if (!pageHasFocus && active !== trigger && active !== message && !group.contains(active)) return;
  const rect = group.getBoundingClientRect();
  const height = window.visualViewport?.height ?? window.innerHeight;
  const top = window.visualViewport?.offsetTop ?? 0;
  // Resume at the result, never on a control that could spend more credits.
  if (active !== message) message.focus({ preventScroll: true });
  if (document.activeElement !== message) return;
  if (!center && rect.top >= top && rect.bottom <= top + height) return;
  const target = rect.height <= height ? group : message;
  target.scrollIntoView?.({
    block: target.getBoundingClientRect().height > height ? 'start' : 'center',
    inline: 'nearest',
    behavior: 'instant',
  });
}

// Call begin only for an explicit action. Resolve its target after layout,
// as a retry or an entire offer may disappear while the request is pending.
export function useActionFeedback(pending: boolean, find: () => Feedback) {
  const reveal = useRef<'result' | 'resize' | null>(null);
  const focusedResult = useRef<HTMLElement | null>(null);
  const trigger = useRef<Element | null>(null);

  useLayoutEffect(() => {
    if (
      reveal.current !== 'result' &&
      (!focusedResult.current || focusedResult.current !== document.activeElement)
    ) {
      reveal.current = null;
      focusedResult.current = null;
      return;
    }
    let frame = 0;
    const events = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
    const leave = (event: Event) => {
      // Keep the reading position during browser zoom and key activation.
      // Space on the message itself, however, scrolls the document.
      if (event instanceof WheelEvent && event.ctrlKey) return;
      if (event instanceof KeyboardEvent) {
        if (event.key === ' ' && event.target instanceof HTMLButtonElement) return;
        if (
          ![' ', 'PageUp', 'PageDown', 'Home', 'End', 'Tab', 'Escape'].includes(event.key) &&
          !event.key.startsWith('Arrow')
        )
          return;
      }
      reveal.current = null;
      focusedResult.current = null;
      trigger.current = null;
      stop();
    };
    const schedule = () => {
      // A live update can re-render this card between resize and paint.
      reveal.current ??= 'resize';
      cancelAnimationFrame(frame);
      // Updated totals can arrive a frame after a receipt. On resize
      // follow only the result that still has focus.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          const feedback = find();
          const { message } = feedback;
          const first = reveal.current === 'result';
          reveal.current = null;
          const source = trigger.current;
          trigger.current = null;
          if (!message || (!first && message !== document.activeElement)) return;
          showResult(feedback, source);
          focusedResult.current = message === document.activeElement ? message : null;
        });
      });
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      for (const event of events) window.removeEventListener(event, leave);
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
    };
    for (const event of events) window.addEventListener(event, leave, { passive: true });
    if (!pending) {
      if (reveal.current) schedule();
      window.addEventListener('resize', schedule);
      window.visualViewport?.addEventListener('resize', schedule);
    }
    return stop;
  });

  return function begin() {
    trigger.current = document.activeElement;
    reveal.current = 'result';
    focusedResult.current = null;
  };
}
