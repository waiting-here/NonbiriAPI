import { useContext, useLayoutEffect, useRef, type ComponentProps } from 'react';
import { Link, useLocation } from 'react-router';
import { focusRanking, GameNavigation } from './rankingNavigation';

type Props = Omit<ComponentProps<typeof Link>, 'to' | 'state' | 'ref'> & {
  to: string;
  restorePending?: boolean;
};

export function GameSectionLink({ to, onClick, restorePending, ...props }: Props) {
  const visit = useContext(GameNavigation);
  const { key, pathname, search, hash } = useLocation();
  const ref = useRef<HTMLAnchorElement>(null);
  const disabled = props['aria-disabled'] === true || props['aria-disabled'] === 'true';
  useLayoutEffect(() => {
    if (!visit || visit.finished() || visit.returning() !== to || disabled || restorePending)
      return;
    const frame = requestAnimationFrame(() => {
      if (!ref.current || visit.finished()) return;
      visit.finish();
      ref.current.focus({ preventScroll: true });
      ref.current.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, [visit, to, disabled, restorePending]);
  return (
    <Link
      {...props}
      ref={ref}
      to={to.startsWith('#') ? { pathname, search, hash: to } : to}
      state={{ gameReturn: { key, pathname, section: to } }}
      onClick={(event) => {
        if (disabled) {
          event.preventDefault();
          return;
        }
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
          return;
        onClick?.(event);
        if (event.defaultPrevented || to !== hash) return;
        // Re-entering the current fragment must not add a duplicate history entry.
        event.preventDefault();
        const target = document.getElementById(hash.slice(1));
        if (target)
          requestAnimationFrame(() => {
            if (target.isConnected) focusRanking(target);
          });
      }}
    />
  );
}
