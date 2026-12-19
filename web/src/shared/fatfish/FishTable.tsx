import { useState, type ReactNode } from 'react';
import { Icon } from '@shared/components/Icon';
import { ModalSurface } from '@shared/components/OverlaySurface';
import { useActivityText } from '@shared/limitedactivities/copy';
import type { Level, EngineState } from './engine/types';
import { FishBoard, type FishControls } from './FishBoard';
import { FishGoals } from './FishGoals';
import type { MealProgress } from './progress';
import type { SceneOptions } from './scene';
import { useFatFishMusic } from './useFatFishMusic';
import { useFishSounds } from './useFishSounds';
import './player.css';

type TableMode = 'user' | 'playtest' | 'preview';
interface TableProps {
  session: object;
  mode: TableMode;
  controls: FishControls;
  level?: Level;
  state: EngineState | null;
  progress?: MealProgress;
  title?: string;
  hint?: string;
  active: boolean;
  audible: boolean;
  playing: boolean;
  onError(error: unknown): void;
  onMinimize?(): void;
  onHelp?(): void;
  notice?: ReactNode;
  actions: ReactNode;
  overlay?: ReactNode;
  error?: ReactNode;
  trails?: SceneOptions['trails'];
}

export function FishWindow({
  open,
  label,
  onClose,
  children,
}: {
  open: boolean;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <ModalSurface
      className="ff-window"
      backdropClassName="ff-backdrop"
      aria-label={label}
      open={open}
      onClose={onClose}
      dismissable={false}
    >
      {children}
    </ModalSurface>
  );
}

export function FishTable({
  session,
  mode,
  controls,
  level,
  state,
  progress,
  title,
  hint,
  active,
  audible,
  playing,
  onError,
  onMinimize,
  onHelp,
  notice,
  actions,
  overlay,
  error,
  trails,
}: TableProps) {
  const text = useActivityText();
  const [dragging, setDragging] = useState(false);
  const [help, setHelp] = useState(false);
  const {
    enabled: musicEnabled,
    unavailable,
    toggle: toggleMusic,
    host: musicHost,
  } = useFatFishMusic(session, audible);
  const sound = useFishSounds(session, audible, state, progress?.fed ?? 0, progress?.lost ?? 0);
  const label = text(
    mode === 'playtest' ? 'fish.official' : mode === 'preview' ? 'fish.local' : 'fish.formal',
  );
  const musicName = text(musicEnabled ? 'common.muteMusic' : 'common.playMusic');
  const sfxName = text(sound.enabled ? 'fish.audioOff' : 'fish.audioOn');
  const fieldTitle = title?.trim() || text('common.fatFishDinnerIsReady');
  return (
    <section
      className="fatfish-player"
      data-mode={mode}
      data-can-play={active}
      data-dragging={dragging}
      aria-label={text('common.fatFishPlay')}
      onPointerDownCapture={sound.gesture}
      onKeyDownCapture={sound.gesture}
    >
      <header className="ff-head">
        <img className="ff-head-art" src="/assets/fatfish/svg/rice-goal.svg" alt="" />
        <div className="ff-caption">
          <small>{label}</small>
          <strong title={fieldTitle}>{fieldTitle}</strong>
        </div>
        <div className="ff-actions">
          <button
            type="button"
            title={text('fish.instructions')}
            aria-label={text('fish.instructions')}
            onClick={() => {
              onHelp?.();
              setHelp(true);
            }}
          >
            <Icon name="help" />
            <span>{text('fish.instructions')}</span>
          </button>
          <button
            type="button"
            title={musicName}
            aria-label={musicName}
            data-fatfish-music-toggle=""
            aria-pressed={musicEnabled}
            disabled={!audible}
            onClick={toggleMusic}
          >
            <Icon name="music" />
          </button>
          <button
            type="button"
            title={sfxName}
            aria-label={sfxName}
            aria-pressed={sound.enabled}
            disabled={!audible}
            onClick={sound.toggle}
          >
            <Icon name={sound.enabled ? 'sound-on' : 'sound-off'} />
          </button>
          {onMinimize ? (
            <button
              type="button"
              title={playing ? text('fish.showClock') : text('fish.close')}
              aria-label={text(playing ? 'fish.fold' : 'fish.close')}
              onClick={onMinimize}
            >
              <Icon name={playing ? 'panel-bottom' : 'close'} />
            </button>
          ) : null}
        </div>
      </header>
      {level && progress ? (
        <FishGoals level={level} progress={progress} tick={state?.tick} />
      ) : null}
      {level ? (
        <FishBoard
          level={level}
          controls={controls}
          active={active}
          state={state}
          onError={onError}
          onDragging={setDragging}
          trails={trails}
        >
          {overlay}
        </FishBoard>
      ) : (
        <div className="ff-empty-field">
          <img alt="" src="/assets/fatfish/svg/rice-goal.svg" />
          {overlay}
        </div>
      )}
      <div className="ff-message">
        {notice}
        {hint ? (
          <p title={hint} className="ff-hint">
            {hint}
          </p>
        ) : null}
        {error}
        {unavailable ? <p role="alert">{text('common.musicCouldNotPlayTryTurningIt')}</p> : null}
      </div>
      <div className="fatfish-player__controls">{actions}</div>
      <div className="fatfish-player__music-credit">
        Monkeys Spinning Monkeys · Kevin MacLeod (
        <a href="https://incompetech.com/" target="_blank" rel="noreferrer">
          incompetech.com
        </a>
        ) ·{' '}
        <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">
          CC BY 4.0
        </a>
        <span ref={musicHost} hidden aria-hidden="true" />
      </div>
      {help ? (
        <ModalSurface
          open
          onClose={() => setHelp(false)}
          aria-label={text('fish.instructions')}
          className="ff-play-help"
        >
          <div className="ff-help-heading">
            <h2>{text('fish.instructions')}</h2>
            <button type="button" aria-label={text('fish.close')} onClick={() => setHelp(false)}>
              <Icon name="close" />
            </button>
          </div>
          {playing && mode !== 'preview' ? <strong>{text('fish.clockActive')}</strong> : null}
          {hint ? <p>{hint}</p> : null}
          {(
            [
              ['rice-goal', 'fish.foodHint'],
              ['memory-module', 'fish.toolHint'],
              ['rice-arrow', 'fish.flowHint'],
              ['switch-on', 'fish.gateHint'],
            ] as const
          ).map(([icon, key]) => (
            <div className="ff-help-row" key={key}>
              <img alt="" src={'/assets/fatfish/svg/' + icon + '.svg'} />
              <span>{text(key)}</span>
            </div>
          ))}
          <p>
            {text('fish.zoomHelp')} {text('common.keyboardFocusTheFieldPressNTo')}
          </p>
        </ModalSurface>
      ) : null}
    </section>
  );
}
