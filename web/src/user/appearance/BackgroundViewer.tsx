import { NativeDialog } from '@shared/components/NativeDialog';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Button, type ButtonProps } from '@shared/components/ui/Button';
import { Icon, type IconName } from '@shared/components/Icon';
import { useBackgroundPlayback } from './playback-context';
import { useArtworkPolicy } from '@shared/artwork/context';
import { momentByKey } from './moments';
import { lunarMoment } from '../activities/gacha/special-scenes';
import { isRare } from '../activities/gacha/catalog';
import { appearances, useOptionalAppearance } from './context';

function ViewerButton({
  icon,
  children,
  ...props
}: Omit<ButtonProps, 'children'> & { icon: IconName; children: string }) {
  return (
    <Button {...props} aria-label={children} title={children}>
      <Icon name={icon} />
      <span>{children}</span>
    </Button>
  );
}

// The dialog contains Tab navigation. Include text only when it needs a scroll stop.
function ViewerText({ title, children }: { title?: string; children: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState(false);
  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box) return;
    const measure = () => setScrollable(box.scrollHeight > box.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, [children, title]);
  return (
    <div
      ref={viewport}
      className={title ? 'nb-background-view__caption' : undefined}
      role={title ? (scrollable ? 'region' : undefined) : 'status'}
      aria-label={scrollable ? title : undefined}
      tabIndex={scrollable ? 0 : undefined}
    >
      <div>
        {title && <strong>{title}</strong>}
        {children}
      </div>
    </div>
  );
}

function FramingButton() {
  const { t } = useTranslation();
  const [closeUp, setCloseUp] = useState(false);
  return (
    <ViewerButton
      icon={closeUp ? 'image' : 'viewfinder'}
      className="nb-background-view__framing"
      data-close-up={closeUp}
      onClick={() => setCloseUp((previous) => !previous)}
    >
      {t(closeUp ? 'user.appearance.fullScene' : 'user.appearance.closeUp')}
    </ViewerButton>
  );
}

export function BackgroundViewButton({
  cover,
  requestedScene,
  onReturn,
}: { cover?: boolean; requestedScene?: string; onReturn?: () => void } = {}) {
  const { t, i18n } = useTranslation();
  const controls = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const appearance = useOptionalAppearance();
  const [openedScene, setOpenedScene] = useState<string>();
  const { playback, animated, retry } = useBackgroundPlayback();
  const policy = useArtworkPolicy();
  const id = appearance?.state.selected ?? 'default';
  const moment = momentByKey.get(appearance?.state.moment ?? '');
  const moving =
    id !== 'heart-moment' ||
    (!!moment &&
      policy.allowed(policy.momentKeys(moment.key)) &&
      (!!lunarMoment(moment.key) || (!!moment.card && isRare(moment.card.rarity))));
  const available =
    id !== 'default' &&
    appearance?.state.unlocked.includes(id) &&
    policy.allowed('appearance:' + id);
  const status = useSyncExternalStore(playback.subscribe, playback.getStatus);
  const scene = id + '/' + (appearance?.state.moment ?? '');
  const label = t(cover ? 'user.appearance.openCover' : 'user.appearance.viewBackground');
  const requested = onReturn ? requestedScene : openedScene;
  const active = requested === scene && available;
  // If a different scene became current in another tab, end this preview once.
  if (openedScene && !active) setOpenedScene(undefined);
  useEffect(() => {
    if (requestedScene && !active) onReturn?.();
  }, [requestedScene, active, onReturn]);
  const close = () => {
    setOpenedScene(undefined);
    onReturn?.();
  };
  useLayoutEffect(() => {
    if (!active) return;
    const trigger = opener.current;
    const header = trigger?.closest('.nb-user-shell')?.querySelector('.nb-user-header__actions');
    const overflow = document.body.style.overflow;
    const position = { left: window.scrollX, top: window.scrollY };
    const root = document.documentElement;
    root.dataset.backgroundView = 'true';
    document.body.style.overflow = 'hidden';
    // A translated label, large type or a playback notice can add a row.
    const bar = controls.current;
    const measure = () => {
      if (bar) root.style.setProperty('--nb-viewer-controls', bar.offsetHeight + 'px');
    };
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    if (bar) observer?.observe(bar);
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--nb-viewer-controls');
      delete root.dataset.backgroundView;
      document.body.style.overflow = overflow;
      window.scrollTo({ ...position, behavior: 'instant' });
      // A rotated screen may have hidden the button NativeDialog would restore.
      if (trigger)
        queueMicrotask(() => {
          if (trigger.getClientRects().length || document.activeElement !== document.body) return;
          const choices = header?.querySelectorAll<HTMLButtonElement>(
            '.nb-background-view-trigger, .nb-appearance-control > button',
          );
          Array.from(choices ?? [])
            .find((button) => button.getClientRects().length)
            ?.focus({ preventScroll: true });
        });
    };
  }, [active]);
  if (!available) return null;
  const painting = active && id !== 'heart-moment' && appearances.find((item) => item.id === id);
  const english = i18n.language.startsWith('en');
  return (
    <>
      {!onReturn && (
        <Button
          variant="ghost"
          ref={opener}
          className={cover ? 'nb-art-open' : 'nb-background-view-trigger'}
          aria-label={label}
          title={label}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            setOpenedScene(id + '/' + (appearance?.state.moment ?? ''));
          }}
        >
          <Icon name="image" />
          {!cover && <span>{t('user.appearance.viewBackground')}</span>}
        </Button>
      )}
      {active &&
        createPortal(
          <NativeDialog
            onDismiss={close}
            className="nb-background-view"
            aria-label={t('user.appearance.viewBackground')}
          >
            <div ref={controls} className="nb-background-view__actions">
              <ViewerButton autoFocus icon="arrow-left" onClick={close}>
                {t('user.appearance.restorePage')}
              </ViewerButton>
              {painting && <FramingButton />}
              {animated && moving && status === 'auto-paused' && (
                <ViewerText>{t('user.appearance.pausedForPerformance')}</ViewerText>
              )}
              {animated &&
                moving &&
                (status === 'failed' ? (
                  <>
                    <ViewerText>{t('user.appearance.staticFallback')}</ViewerText>
                    <ViewerButton icon="play" onClick={retry}>
                      {t('user.appearance.retryMotion')}
                    </ViewerButton>
                  </>
                ) : (
                  <ViewerButton
                    icon={playback.paused ? 'play' : 'pause'}
                    onClick={() => playback.setPaused(!playback.paused)}
                  >
                    {t(playback.paused ? 'user.appearance.resume' : 'user.appearance.pause')}
                  </ViewerButton>
                ))}
            </div>
            {painting && (
              <ViewerText title={english ? painting.name_en : painting.name}>
                {english ? painting.description_en : painting.description}
              </ViewerText>
            )}
          </NativeDialog>,
          document.body,
        )}
    </>
  );
}
