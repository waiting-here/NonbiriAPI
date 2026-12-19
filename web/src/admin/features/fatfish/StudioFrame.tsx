import { useRef, type ReactNode, useLayoutEffect } from 'react';
import { FocusScope, useModalOverlay } from 'react-aria';
import { overlayState } from '@shared/components/overlayBehavior';
import { useFatFishText } from './copy';

export function StudioFrame({
  children,
  expanded,
  onExpanded,
}: {
  children: ReactNode;
  expanded: boolean;
  onExpanded(next: boolean): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const text = useFatFishText();
  const { modalProps } = useModalOverlay(
    { isDismissable: false },
    overlayState(expanded, () => onExpanded(false)),
    ref,
  );
  const previous = useRef(false);
  useLayoutEffect(() => {
    if (previous.current === expanded) return;
    previous.current = expanded;
    const surface = ref.current;
    if (!surface) return;
    surface.scrollTop = 0;
    const toggle = surface.querySelector<HTMLElement>('.ff-expand');
    toggle?.focus({ preventScroll: true });
    if (!expanded) toggle?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [expanded]);
  // Use the same subtree so expanding keeps the canvas, focusable controls and undo history.
  return (
    <FocusScope contain={expanded}>
      <div
        {...(expanded ? modalProps : {})}
        ref={ref}
        className={'fatfish-editor' + (expanded ? ' is-immersive' : '')}
        role={expanded ? 'dialog' : undefined}
        aria-modal={expanded || undefined}
        aria-label={expanded ? text('edit_level_draft') : undefined}
      >
        {children}
      </div>
    </FocusScope>
  );
}
