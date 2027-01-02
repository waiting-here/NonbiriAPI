import type { MouseEvent } from 'react';

// The clear button can disappear or become disabled as the filters reset.
// Keep keyboard users in the form without opening the keyboard on a tap.
export function focusAfterClear(
  event: MouseEvent<HTMLButtonElement>,
  input: HTMLInputElement | null,
) {
  if (!input || event.detail !== 0 || event.currentTarget !== document.activeElement) return;
  input.focus({ preventScroll: true });
  // WebKit can leave a newly focused input above the viewport as results reappear.
  input.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
}
