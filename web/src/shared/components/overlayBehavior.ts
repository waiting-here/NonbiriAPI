import { useEffect, type RefObject } from 'react';
import { useModalOverlay } from 'react-aria';

export function overlayState(open: boolean, onClose: () => void) {
  return {
    point: null,
    setPoint: () => undefined,
    isOpen: open,
    setOpen: (next: boolean) => {
      if (!next) onClose();
    },
    open: () => undefined,
    close: onClose,
    toggle: () => {
      if (open) onClose();
    },
  };
}

export function useDrawerOverlay(
  open: boolean,
  onClose: () => void,
  ref: RefObject<HTMLElement | null>,
) {
  const { modalProps } = useModalOverlay({ isDismissable: true }, overlayState(open, onClose), ref);
  useEffect(() => {
    if (!open) return;
    const node = ref.current;
    if (node) node.scrollTop = 0;
    node
      ?.querySelector<HTMLElement>('a[href], button:not(:disabled), select:not(:disabled)')
      ?.focus({ preventScroll: true });
  }, [open, ref]);
  return open ? modalProps : {};
}

// A switch can replace the editor in the same commit that closes a dialog.
// Resolve the current destination only after the overlay releases the page.
export function focusPanelStart(ref?: RefObject<HTMLElement | null>) {
  const target = ref?.current;
  if (!target?.isConnected) return false;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: 'start', behavior: 'instant' });
  return true;
}
