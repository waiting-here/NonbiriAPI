import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type RefObject,
} from 'react';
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

// Do not scroll the page behind a modal drawer. Some engines also scroll
// the station's size container when scrollIntoView is used on a link.
export function revealDrawerControl(drawer: HTMLElement, control: Element) {
  const bounds = drawer.getBoundingClientRect();
  const clipped = control.getBoundingClientRect().bottom - bounds.bottom;
  if (bounds.height && clipped > 0.5)
    drawer.scrollTop += Math.ceil((clipped * drawer.offsetHeight) / bounds.height) + 4;
}

function useDrawerOverlay(
  open: boolean,
  onClose: () => void,
  ref: RefObject<HTMLElement | null>,
  searchRef: RefObject<HTMLInputElement | null>,
) {
  const { modalProps } = useModalOverlay({ isDismissable: true }, overlayState(open, onClose), ref);
  useLayoutEffect(() => {
    const drawer = ref.current;
    const view = drawer?.ownerDocument.defaultView;
    if (!open || !drawer || !view) return;
    const viewport = view.visualViewport;
    const fit = () => {
      // In older WebKit the station's size container contains fixed descendants.
      // Its top moves with the page and its height can span the entire list.
      drawer.style.removeProperty('top');
      const zoom =
        drawer.currentCSSZoom ||
        parseFloat(view.getComputedStyle(drawer.ownerDocument.documentElement).zoom) ||
        1;
      const top = (viewport?.offsetTop ?? 0) - drawer.getBoundingClientRect().top;
      const height = Math.min(view.innerHeight, viewport?.height || Infinity);
      if (Math.abs(top) > 1) drawer.style.top = `${top / zoom}px`;
      if (Math.abs(drawer.offsetHeight * zoom - height) > 1)
        drawer.style.height = `${height / zoom}px`;
    };
    const showFocus = () => {
      const active = drawer.ownerDocument.activeElement;
      if (active && drawer.contains(active) && active.matches(':focus-visible'))
        revealDrawerControl(drawer, active);
    };
    const resize = () => {
      fit();
      showFocus();
    };
    fit();
    drawer.addEventListener('focusin', showFocus);
    view.addEventListener('resize', resize);
    view.addEventListener('scroll', fit);
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', fit);
    return () => {
      drawer.removeEventListener('focusin', showFocus);
      view.removeEventListener('resize', resize);
      view.removeEventListener('scroll', fit);
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', fit);
      drawer.style.removeProperty('top');
      drawer.style.removeProperty('height');
    };
  }, [open, ref]);
  useEffect(() => {
    if (!open) return;
    const node = ref.current;
    if (node) node.scrollTop = 0;
    const field = searchRef.current;
    searchRef.current = null;
    if (field && node?.contains(field)) {
      field.focus({ preventScroll: true });
      field.select();
      return;
    }
    node
      ?.querySelector<HTMLElement>('a[href], button:not(:disabled), select:not(:disabled)')
      ?.focus({ preventScroll: true });
  }, [open, ref, searchRef]);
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
  const searchRef = useRef<HTMLInputElement>(null);
  const openForSearch = useCallback((field: HTMLInputElement) => {
    searchRef.current = field;
    setMenuOpen(true);
  }, []);
  const drawerProps = useDrawerOverlay(menuOpen, closeMenu, navRef, searchRef);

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

  // Hiding a focused navigation control on a layout change sends focus to the body.
  // Leave normal focus changes (including moving into a dialog) alone.
  const followNavigation = (event: FocusEvent<HTMLElement>) => {
    if (menuOpen || event.relatedTarget) return;
    const button = menuButtonRef.current;
    const nav = navRef.current;
    if (!button || !nav) return;
    const folding = event.currentTarget === nav;
    if (
      folding
        ? getComputedStyle(nav).visibility !== 'hidden'
        : getComputedStyle(button).display !== 'none'
    )
      return;
    requestAnimationFrame(() => {
      if (
        document.activeElement !== document.body ||
        !nav.isConnected ||
        !button.isConnected ||
        nav.closest('[inert]')
      )
        return;
      if (folding) {
        if (getComputedStyle(button).display !== 'none') button.focus();
        return;
      }
      if (getComputedStyle(nav).visibility === 'hidden') return;
      const current = nav.querySelector<HTMLElement>('a[aria-current="page"]');
      const fallback = nav.querySelector<HTMLElement>(
        'input:not(:disabled),a[href],button:not(:disabled)',
      );
      (current?.getClientRects().length ? current : fallback)?.focus();
    });
  };
  return {
    menuOpen,
    setMenuOpen,
    followNavigation,
    menuButtonRef,
    navRef,
    closeMenu,
    openForSearch,
    drawerProps,
  };
}

// A switch can replace the editor in the same commit that closes a dialog.
// Resolve the current destination only after the overlay releases the page.
export function focusPanelStart(ref?: RefObject<HTMLElement | null>) {
  return focusReturnTarget(ref, 'start');
}

export function focusReturnTarget(
  ref: RefObject<HTMLElement | null> | undefined,
  block: 'start' | 'nearest',
) {
  const target = ref?.current;
  if (!target?.isConnected) return false;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block, behavior: 'instant' });
  return true;
}
