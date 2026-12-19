import { useCallback, useEffect, useState } from 'react';
import { useActivityText } from '@shared/limitedactivities/copy';
import { formatScoreUnits } from '@shared/fatfish/api';
import { TICKS_PER_SECOND } from '@shared/fatfish/engine/types';
import { FishTable, FishWindow } from '@shared/fatfish/FishTable';
import { mealProgress, fishFailure } from '@shared/fatfish/progress';
import type { DraftRun } from './draftRun';
import './levelTrial.css';

function ControlIcon({
  name,
}: {
  name: 'step' | 'reset' | 'trail' | 'pattern' | 'play' | 'pause';
}) {
  const strokes = {
    step: 'M5 5L15 12 5 19Z M19 5V19',
    reset: 'M4 5V11H10 M4 11A8 8 0 1 1 6.5 18',
    trail: 'M5 20C0 11 27 14 17 4 M4 20h2 M16 4h2',
    pattern:
      'M3 6H6C11 6 13 18 18 18H21 M17 14L21 18 17 22 M3 18H6Q8 18 10 15 M14 9Q16 6 18 6H21 M17 2L21 6 17 10',
    play: 'M6 4L20 12 6 20Z',
    pause: 'M8 4V20 M16 4V20',
  };
  return (
    <svg
      width="20"
      height="20"
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'pause' ? 3 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={strokes[name]} strokeDasharray={name === 'trail' ? '3 3' : undefined} />
    </svg>
  );
}

export function LevelTrial({
  initial,
  title,
  description,
  onClose,
}: {
  initial: DraftRun;
  title: string;
  description: string;
  onClose(): void;
}) {
  const text = useActivityText();
  const [run, setRun] = useState(initial);
  const [generation, setGeneration] = useState(0);
  const [frame, setFrame] = useState(() => initial.state());
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [trails, setTrails] = useState(false);
  const [error, setError] = useState<unknown>();
  const progress = mealProgress(run.level, frame);
  const report = useCallback((error: unknown) => {
    setError(error);
    setPlaying(false);
  }, []);
  const playFrames = useCallback(
    (steps: number) => {
      try {
        const next = run.advance(steps);
        setFrame(next);
        if (next.terminal) setPlaying(false);
      } catch (cause) {
        report(cause);
      }
    },
    [report, run],
  );
  useEffect(() => {
    if (!playing || frame.terminal) return;
    let raf = 0,
      previous = performance.now(),
      debt = 0;
    const advance = (now: number) => {
      debt += (Math.min(120, Math.max(0, now - previous)) * speed * TICKS_PER_SECOND) / 1000;
      previous = now;
      const due = Math.floor(debt);
      if (due > 0) {
        playFrames(due);
        debt -= due;
      }
      if (run.canPlay) raf = requestAnimationFrame(advance);
    };
    const suspend = () => {
      if (document.hidden) setPlaying(false);
    };
    document.addEventListener('visibilitychange', suspend);
    raf = requestAnimationFrame(advance);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', suspend);
    };
  }, [run, speed, playing, frame.terminal, playFrames]);

  const restart = (change = false) => {
    const next = run.restart(change);
    setPlaying(false);
    setRun(next);
    setGeneration((index) => index + 1);
    setFrame(next.state());
    setError(null);
  };
  const label = text(playing ? 'fish.pause' : frame.tick ? 'fish.continue' : 'fish.startPreview');
  const result = frame.terminal ? run.result() : null;
  return (
    <FishWindow open label={text('fish.local')} onClose={onClose}>
      <FishTable
        key={generation}
        session={run}
        mode="preview"
        title={title}
        level={run.level}
        state={frame}
        progress={progress}
        active={!frame.terminal}
        playing={false}
        audible={playing || !frame.terminal}
        onMinimize={onClose}
        onHelp={() => setPlaying(false)}
        onError={report}
        trails={trails ? run.trails : undefined}
        controls={{
          canPlay: !frame.terminal,
          async place(id, x, y) {
            run.place(id, x, y);
            if (!playing) setFrame(run.state());
          },
          async returnTool(id) {
            run.returnTool(id);
            if (!playing) setFrame(run.state());
          },
        }}
        error={error ? <p role="alert">{fishFailure(error, text)}</p> : undefined}
        hint={result ? undefined : description}
        notice={
          <>
            {result ? (
              <div className="ff-result" role="status" data-passed={result.passed}>
                <strong>
                  {text(
                    result.passed
                      ? result.fed === result.total
                        ? 'fish.perfect'
                        : 'fish.verifiedPass'
                      : 'fish.verifiedFail',
                  )}
                </strong>
                <span>
                  {result.fed}/{result.total} · {result.stars}★ · {text('fish.score')}{' '}
                  {formatScoreUnits(result.score_units)}
                </span>
                {result.reason === 'unreachable' ? <span>{text('fish.unreachable')}</span> : null}
                {result.reason === 'timeout' ? <span>{text('fish.timeUp')}</span> : null}
              </div>
            ) : null}
            <p>{text('fish.localOnly')}</p>
          </>
        }
        actions={
          <div className="ff-transport" data-finished={frame.terminal}>
            {!frame.terminal && (
              <>
                <button
                  className="ff-primary"
                  type="button"
                  title={label}
                  aria-label={label}
                  onClick={() => setPlaying(!playing)}
                >
                  <ControlIcon name={playing ? 'pause' : 'play'} />
                  <span>{label}</span>
                </button>
                <button
                  type="button"
                  title={text('fish.nextFrame')}
                  aria-label={text('fish.nextFrame')}
                  disabled={playing}
                  onClick={() => playFrames(1)}
                >
                  <ControlIcon name="step" />
                </button>
                <select
                  aria-label={text('fish.speed')}
                  value={speed}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                >
                  {[0.25, 0.5, 1, 2, 4].map((value) => (
                    <option key={value} value={value}>
                      {value}×
                    </option>
                  ))}
                </select>
              </>
            )}
            <button
              type="button"
              title={text('fish.path')}
              aria-label={text('fish.path')}
              aria-pressed={trails}
              onClick={() => setTrails(!trails)}
            >
              <ControlIcon name="trail" />
            </button>
            <button
              type="button"
              aria-label={text('fish.replay')}
              title={text('fish.replay')}
              onClick={() => restart()}
            >
              <ControlIcon name="reset" />
              {frame.terminal && <span>{text('fish.replay')}</span>}
            </button>
            <button
              type="button"
              aria-label={text('fish.resample')}
              title={text('fish.resample')}
              onClick={() => restart(true)}
            >
              <ControlIcon name="pattern" />
              {frame.terminal && <span>{text('fish.resample')}</span>}
            </button>
            <button type="button" className="ff-transport-exit" onClick={onClose}>
              {text('fish.backEdit')}
            </button>
          </div>
        }
      />
    </FishWindow>
  );
}
