import { useEffect } from 'react';

// A rotation can leave the pointer outside the new viewport. Its pointerup
// may never arrive, so a stale capture could swallow the next click.
export function releaseCapture(element: Element | null, id: number) {
  if (element?.hasPointerCapture?.(id)) element.releasePointerCapture(id);
}

export function usePointerInterruption(cancel: () => void) {
  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === 'hidden') cancel();
    };
    window.addEventListener('resize', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('pagehide', cancel);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('resize', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pagehide', cancel);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [cancel]);
}
