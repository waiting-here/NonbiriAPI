import { keepFocusVisible, spansViewportBottom } from '@shared/components/ui/observeStickyActions';
import { watchGameMedia } from './media';
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

const mobileQuery = '(width < 40rem)';
function subscribeSize(changed: () => void) {
  const media = window.matchMedia?.(mobileQuery);
  return watchGameMedia(media, changed);
}

export function GameActionBar({ cost, children }: { cost: ReactNode; children: ReactNode }) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLSpanElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const mobile = useSyncExternalStore(
    subscribeSize,
    () => window.matchMedia?.(mobileQuery).matches ?? false,
    () => false,
  );
  const [host, setHost] = useState<Element | null>(null);
  const [floatingHeight, setFloatingHeight] = useState(0);
  const [captured, setCaptured] = useState(false);
  const inline = floatingHeight > 0 || (mobile && captured);
  const restoreAction = useRef(false);
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    const doc = bar.ownerDocument;
    const root = doc.documentElement;
    // Fixed controls escape the frosted card. Keep a tall bar beside its
    // choices instead of moving it below unrelated panels.
    const target =
      mobile && !inline
        ? (anchor.current?.closest('.game-page, .likes-game, .bidding-game') ?? null)
        : null;
    if (target !== host) {
      restoreAction.current = bar.contains(doc.activeElement);
      setHost(target);
      return;
    }
    if (restoreAction.current) {
      restoreAction.current = false;
      if (doc.activeElement === doc.body) {
        bar.querySelector<HTMLButtonElement>('button:enabled')?.focus();
      }
    }
    const viewport = window.visualViewport;
    // The card can give the same bar less padding than the viewport. Keep
    // the height that made it leave the bottom edge until its size changes.
    const inCard = inline ? bar.getBoundingClientRect() : null;
    const measure = () => {
      const height = Math.min(window.innerHeight, viewport?.height || Infinity);
      // Compare in viewport pixels, but reserve layout pixels under page zoom.
      const rect = bar.getBoundingClientRect();
      // Keep a captured mobile bar with its choices for the rest of this
      // mount. Moving it out again would make it jump back below the rankings.
      if (
        mobile &&
        !inline &&
        getComputedStyle(bar).position === 'fixed' &&
        !spansViewportBottom(bar, rect)
      ) {
        setCaptured(true);
        return;
      }
      const required =
        inCard && rect.width === inCard.width && rect.height === inCard.height
          ? floatingHeight
          : rect.height;
      const tooTall = required > height / 3;
      setFloatingHeight(tooTall ? required : 0);
      if (tooTall || (mobile && captured)) root.style.removeProperty('--game-actionbar-h');
      else root.style.setProperty('--game-actionbar-h', `${bar.offsetHeight}px`);
      if (bar.contains(doc.activeElement) && !bar.matches(':active')) {
        keepFocusVisible(bar, null);
      }
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    measure();
    observer?.observe(bar, { box: 'border-box' });
    window.addEventListener('resize', measure);
    viewport?.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      viewport?.removeEventListener('resize', measure);
      observer?.disconnect();
      root.style.removeProperty('--game-actionbar-h');
    };
  }, [captured, floatingHeight, host, inline, mobile]);
  const bar = (
    <div ref={ref} className="game-actionbar nb-actionbar" data-inline={inline || undefined}>
      <span className="game-actionbar__cost">
        {t('user.games.presentation.cost')} <strong>{cost}</strong>
      </span>
      {children}
    </div>
  );
  return (
    <>
      <span ref={anchor} hidden />
      {host ? createPortal(bar, host) : bar}
    </>
  );
}
