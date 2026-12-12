import { NativeDialog } from '@shared/components/NativeDialog';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/Button';
import { Icon } from '@shared/components/Icon';
import { useBackgroundPlayback } from './playback-context';
import { useArtworkPolicy } from '@shared/artwork/context';
import { momentByKey } from './moments';
import { lunarMoment } from '../activities/gacha/special-scenes';
import { isRare } from '../activities/gacha/catalog';
import { appearances, useOptionalAppearance } from './context';

function FramingButton() {
  const { t } = useTranslation();
  const [closeUp, setCloseUp] = useState(false);
  return (
    <Button
      className="nb-background-view__framing"
      data-close-up={closeUp}
      onClick={() => setCloseUp((previous) => !previous)}
    >
      <Icon name={closeUp ? 'image' : 'viewfinder'} />
      {t(closeUp ? 'user.appearance.fullScene' : 'user.appearance.closeUp')}
    </Button>
  );
}

export function BackgroundViewButton({
  cover,
  requestedScene,
  onReturn,
}: { cover?: boolean; requestedScene?: string; onReturn?: () => void } = {}) {
  const { t, i18n } = useTranslation();
  const controls = useRef<HTMLDivElement>(null);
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
  const active = (onReturn ? requestedScene : openedScene) === scene && available;
  const close = () => {
    setOpenedScene(undefined);
    onReturn?.();
  };
  useLayoutEffect(() => {
    if (!active) return;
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
          className={cover ? 'nb-art-open' : 'nb-background-view-trigger'}
          aria-label={label}
          title={label}
          onClick={() => setOpenedScene(id + '/' + (appearance?.state.moment ?? ''))}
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
              <Button autoFocus variant="secondary" onClick={close}>
                <Icon name="arrow-left" />
                {t('user.appearance.restorePage')}
              </Button>
              {painting && <FramingButton />}
              {animated && moving && status === 'auto-paused' && (
                <span role="status">{t('user.appearance.pausedForPerformance')}</span>
              )}
              {animated &&
                moving &&
                (status === 'failed' ? (
                  <>
                    <span role="status">{t('user.appearance.staticFallback')}</span>
                    <Button onClick={retry}>{t('user.appearance.retryMotion')}</Button>
                  </>
                ) : (
                  <Button onClick={() => playback.setPaused(!playback.paused)}>
                    <Icon name={playback.paused ? 'play' : 'pause'} />
                    {t(playback.paused ? 'user.appearance.resume' : 'user.appearance.pause')}
                  </Button>
                ))}
            </div>
            {painting && (
              <p className="nb-background-view__caption">
                <strong>{english ? painting.name_en : painting.name}</strong>
                {english ? painting.description_en : painting.description}
              </p>
            )}
          </NativeDialog>,
          document.body,
        )}
    </>
  );
}
