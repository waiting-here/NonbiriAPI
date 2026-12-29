import { useLayoutEffect, useRef } from 'react';

/** Follow explicit edits only. Initial loads and draft restores must not take focus. */
export function useRewardRowFocus(count: number) {
  const listRef = useRef<HTMLDivElement>(null);
  const pending = useRef<{ index: number; edit: boolean } | null>(null);
  useLayoutEffect(() => {
    const action = pending.current;
    pending.current = null;
    if (!action || count === 0) return;
    const row = listRef.current?.children.item(Math.min(action.index, count - 1));
    if (!(row instanceof HTMLElement)) return;
    // The first input holds the day count or the reward quantity.
    // After removal keep Enter away from another removal or form submission.
    const field = row.querySelector<HTMLInputElement>('input:not([type="hidden"])');
    const target = action.edit && field ? field : row;
    target.focus({ preventScroll: true });
    (field ?? row).scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
  }, [count]);

  return {
    listRef,
    focusAdded() {
      pending.current = { index: count, edit: true };
    },
    focusAfterRemoval(index: number) {
      pending.current = { index, edit: false };
    },
  };
}
