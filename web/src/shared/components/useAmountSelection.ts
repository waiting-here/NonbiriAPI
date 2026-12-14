import { useLayoutEffect, useRef } from 'react';

// React moves the caret to the end when a focused control switches from
// formatted to plain digits. A paste can then append to the old amount.
export function useAmountSelection(editing: boolean) {
  const pending = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => {
    const input = pending.current;
    pending.current = null;
    if (editing && input && input === document.activeElement) input.select();
  }, [editing]);
  return (input: HTMLInputElement, raw: string) => {
    if (input.value !== raw) pending.current = input;
  };
}
