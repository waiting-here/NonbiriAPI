import {
  createElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  Dialog,
  PopoverContext,
  useContextProps,
  useSlottedContext,
  type DialogProps,
} from 'react-aria-components';
import {
  FocusScope,
  mergeProps,
  useFocusManager,
  useModalOverlay,
  useOverlay,
  useOverlayPosition,
  usePopover,
} from 'react-aria';
import { OverlayPortal } from './OverlayPortal';
import { focusPanelStart, focusReturnTarget, overlayState } from './overlayBehavior';

// React Aria marks siblings of the open surface inert. Moving its portal into
// or out of fullscreen changes those siblings while preserving the form DOM.
function useFullscreenIsolationRef(ref: RefObject<HTMLElement | null>, open: boolean) {
  const [isolationRef, setIsolationRef] = useState(ref);
  useEffect(() => {
    if (!open) return;
    const rebind = () =>
      setIsolationRef({
        get current() {
          return ref.current;
        },
      });
    document.addEventListener('fullscreenchange', rebind);
    return () => document.removeEventListener('fullscreenchange', rebind);
  }, [open, ref]);
  return isolationRef;
}

export function ModalSurface({
  open,
  onClose,
  busy = false,
  dismissable = true,
  backdropClassName = 'dialog-backdrop nb-dialog-backdrop',
  initialFocusRef,
  returnFocusRef,
  triggerRef,
  children,
  ...props
}: Omit<DialogProps, 'children'> & {
  open: boolean;
  onClose: () => void;
  busy?: boolean;
  dismissable?: boolean;
  backdropClassName?: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** A dismissed sheet can return to its row without moving it to the top. */
  triggerRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const isolationRef = useFullscreenIsolationRef(ref, open);
  const focusRestore = useRef<{ target: HTMLElement | null; version: number }>({
    target: null,
    version: 0,
  });
  const state = overlayState(open, onClose);
  const { modalProps, underlayProps } = useModalOverlay(
    {
      isDismissable: dismissable && !busy,
      isKeyboardDismissDisabled: busy,
    },
    state,
    isolationRef,
  );
  useLayoutEffect(() => {
    if (!open) return;
    const focused = document.activeElement;
    if (!focusRestore.current.target && focused instanceof HTMLElement)
      focusRestore.current.target = focused;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const restore = focusRestore.current;
    const version = ++restore.version;
    return () => {
      queueMicrotask(() => {
        // The modal has released inertness. A replay or a later opening supersedes restoration.
        if (restore.version !== version) return;
        const target = restore.target;
        restore.target = null;
        if (triggerRef) focusReturnTarget(triggerRef, 'nearest');
        else if (!focusPanelStart(returnFocusRef) && target?.isConnected)
          target.focus({ preventScroll: true });
      });
    };
  }, [open, returnFocusRef, triggerRef]);
  useEffect(() => {
    if (open) (initialFocusRef?.current ?? ref.current)?.focus({ preventScroll: true });
  }, [open, initialFocusRef]);
  useEffect(() => {
    if (
      open &&
      busy &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement.matches(':disabled')
    ) {
      ref.current?.focus({ preventScroll: true });
    }
  }, [open, busy]);
  return (
    <OverlayPortal>
      <div
        {...underlayProps}
        className={backdropClassName}
        hidden={!open}
        style={open ? undefined : { display: 'none' }}
      >
        <FocusScope contain={open}>
          <ModalKeyboard>
            <Dialog
              {...props}
              ref={ref}
              render={(dialogProps) => {
                const overlayProps = mergeProps(dialogProps, modalProps);
                return (
                  <section
                    {...overlayProps}
                    aria-modal={open || undefined}
                    aria-busy={busy}
                    onKeyDown={(event) => {
                      // A pending child must also block the browser's native parent-dialog cancel.
                      if (busy && event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        return;
                      }
                      overlayProps.onKeyDown?.(event);
                    }}
                  />
                );
              }}
            >
              {children}
            </Dialog>
          </ModalKeyboard>
        </FocusScope>
      </div>
    </OverlayPortal>
  );
}

type AnchoredProps = {
  open: boolean;
  onClose: () => void;
  triggerRef: RefObject<Element | null>;
  children: ReactNode;
  className?: string;
};

function usePopoverContent(triggerRef: AnchoredProps['triggerRef'], children: ReactNode) {
  const context = useSlottedContext(PopoverContext);
  const localRef = useRef<HTMLElement>(null);
  const [, ref] = useContextProps({ triggerRef }, localRef, PopoverContext);
  const content = [PopoverContext, ...(context?.clearContexts ?? [])].reduce<ReactNode>(
    (node, Context) => createElement(Context.Provider, { value: null }, node),
    children,
  );
  return { ref, localRef, content };
}

/** Stable positioning and dismissal for RAC menus and mixed dialog content. */
export function AnchoredSurface({ open, onClose, triggerRef, children, className }: AnchoredProps) {
  const { ref, localRef, content } = usePopoverContent(triggerRef, children);
  const isolationRef = useFullscreenIsolationRef(localRef, open);
  const { popoverProps, underlayProps } = usePopover(
    {
      triggerRef,
      popoverRef: isolationRef,
      placement: 'bottom end',
      offset: 4,
      shouldCloseOnInteractOutside: (target) => !triggerRef.current?.contains(target),
    },
    overlayState(open, onClose),
  );
  useLayoutEffect(() => {
    const surface = localRef.current;
    if (!open || !surface) return;
    // A CSS-scaled portal would scale the measured trigger coordinates a second time.
    const root = surface.ownerDocument.documentElement;
    const updatePlacement = () => {
      const zoom = surface.currentCSSZoom || parseFloat(getComputedStyle(root).zoom) || 1;
      surface.toggleAttribute('data-scaled', zoom !== 1);
    };
    updatePlacement();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePlacement);
    observer?.observe(root);
    return () => observer?.disconnect();
  }, [open, localRef]);
  if (!open) return null;
  return (
    <OverlayPortal>
      <div {...underlayProps} className="nb-popover-underlay" />
      <FocusScope restoreFocus contain autoFocus>
        <section {...popoverProps} ref={ref} className={className}>
          {content}
        </section>
      </FocusScope>
    </OverlayPortal>
  );
}

export function SuggestionSurface({
  open,
  onClose,
  triggerRef,
  children,
  className,
}: AnchoredProps) {
  const { ref, content } = usePopoverContent(triggerRef, children);
  const { overlayProps } = useOverlay({ isOpen: open, onClose, shouldCloseOnBlur: true }, ref);
  const { overlayProps: positionProps, updatePosition } = useOverlayPosition({
    targetRef: triggerRef,
    overlayRef: ref,
    placement: 'bottom start',
    offset: 4,
    isOpen: open,
    // The browser may deliver focus scrolling after typing or ArrowDown has opened the list.
    onClose: () => updatePosition(),
  });
  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const surface = ref.current;
    if (!open || !trigger || !surface) return;
    const root = surface.ownerDocument.documentElement;
    const resize = () => {
      // React Aria measures in viewport pixels. Only the list content should inherit page zoom.
      const zoom = root.currentCSSZoom || parseFloat(getComputedStyle(root).zoom) || 1;
      surface.style.setProperty('--nb-suggestion-zoom', String(zoom));
      surface.style.width = String(trigger.getBoundingClientRect().width) + 'px';
    };
    resize();
    const sizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize);
    sizeObserver?.observe(trigger);
    sizeObserver?.observe(root);
    const visibilityObserver =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(([entry]) => {
            if (entry && !entry.isIntersecting) onClose();
          });
    visibilityObserver?.observe(trigger);
    return () => {
      sizeObserver?.disconnect();
      visibilityObserver?.disconnect();
    };
  }, [open, onClose, ref, triggerRef]);
  if (!open) return null;
  return (
    <OverlayPortal>
      <FocusScope restoreFocus>
        <div className="nb-suggestions-viewport">
          <section {...mergeProps(overlayProps, positionProps)} ref={ref} className={className}>
            {content}
          </section>
        </div>
      </FocusScope>
    </OverlayPortal>
  );
}

function ModalKeyboard({ children }: { children: ReactNode }) {
  const manager = useFocusManager();
  return (
    <div
      data-nb-focus-boundary=""
      style={{ display: 'contents' }}
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.key !== 'Tab' ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.nativeEvent.isComposing
        )
          return;
        if (
          !(event.target instanceof Element) ||
          event.target.closest('[data-nb-focus-boundary]') !== event.currentTarget
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        // Native fieldset disabling is inherited and not reflected by the control's disabled attribute.
        const options = {
          tabbable: true,
          wrap: true,
          accept: (node: Element) => !node.matches(':disabled'),
        };
        if (event.shiftKey) manager?.focusPrevious(options);
        else manager?.focusNext(options);
      }}
    >
      {children}
    </div>
  );
}

// Dialog semantics initially focus the container. After the portal connects and native
// showModal runs, retain these small action dialogs' first-control keyboard contract.
export function FirstActionFocus({ enabled = true }: { enabled?: boolean }) {
  const manager = useFocusManager();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    queueMicrotask(() => {
      if (active)
        manager?.focusFirst({
          tabbable: true,
          accept: (node) => !node.matches(':disabled'),
        });
    });
    return () => {
      active = false;
    };
  }, [enabled, manager]);
  return null;
}
