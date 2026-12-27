import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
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

function useDrawerOverlay(open: boolean, onClose: () => void, ref: RefObject<HTMLElement | null>) {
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

export function useStationDrawer() {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    requestAnimationFrame(() => {
      // The trigger also hides when a larger type size is reset without a viewport resize.
      const trigger = menuButtonRef.current;
      if (trigger && getComputedStyle(trigger).display !== 'none')
        trigger.focus({ preventScroll: true });
    });
  }, []);
  const drawerProps = useDrawerOverlay(menuOpen, closeMenu, navRef);

  useEffect(() => {
    const trigger = menuButtonRef.current;
    if (!menuOpen || !trigger) return;
    const closeForDesktop = () => {
      if (getComputedStyle(trigger).display === 'none') setMenuOpen(false);
    };
    closeForDesktop();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(closeForDesktop);
      observer.observe(trigger);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', closeForDesktop);
    return () => window.removeEventListener('resize', closeForDesktop);
  }, [menuOpen]);

  return {
    menuOpen,
    setMenuOpen,
    menuButtonRef,
    navRef,
    closeMenu,
    drawerProps,
  };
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
