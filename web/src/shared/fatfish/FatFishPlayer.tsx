import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useActivityText } from '@shared/limitedactivities/copy';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { formatScoreUnits, type FatFishChallenge } from './api';
import { terminalState, type FatFishSessionController } from './session';
import { clockLabel, mealProgress, fishFailure } from './progress';
import { FishTable, FishWindow } from './FishTable';
import type { Level } from './engine/types';
export { FatFishCanvas } from './FatFishCanvas';

interface PlayWindow {
  title?: string;
  hint?: string;
  level?: Level;
  startLabel: string;
  busy: boolean;
  onStart(): void;
  onLeave?(): void;
  onReplay?(): void;
  money?(value: string): ReactNode;
}
interface PlayerProps {
  controller: FatFishSessionController;
  onTerminal?: (view: FatFishChallenge) => void;
  mode?: 'user' | 'playtest';
  panel?: PlayWindow;
}

// Poll a reservation or an accepted verification, never gate live controls
// on connectivity. A stale response cannot take over a replacement session.
function useLiveSession(
  controller: FatFishSessionController,
  onTerminal: PlayerProps['onTerminal'],
) {
  const subscribe = useCallback((notify: () => void) => controller.subscribe(notify), [controller]);
  const read = useCallback(() => controller.snapshot(), [controller]);
  const snapshot = useSyncExternalStore(subscribe, read);
  const [failure, setFailure] = useState<unknown>(null);
  const lastResult = useRef<FatFishSessionController | null>(null);
  const report = useCallback(
    (view: FatFishChallenge | null) => {
      if (view && terminalState(view.state) && lastResult.current !== controller) {
        lastResult.current = controller;
        onTerminal?.(view);
      }
    },
    [controller, onTerminal],
  );
  const terminal = useEffectEvent((view: FatFishChallenge | null) => report(view));
  useEffect(() => {
    terminal(snapshot.challenge);
  }, [snapshot.challenge]);
  const advancing = snapshot.phase === 'waiting' || snapshot.phase === 'running';
  const complete = !!snapshot.provisional;
  useEffect(() => {
    if (!advancing) return;
    let frame = 0;
    const run = () => {
      controller.advance();
      frame = requestAnimationFrame(run);
    };
    if (!complete) frame = requestAnimationFrame(run);
    const save = () => {
      if (complete) controller.advance();
      else if (controller.canPlay) void controller.flush().catch(setFailure);
    };
    const timer = window.setInterval(save, 1000);
    const visibility = () => {
      if (document.hidden) save();
      else controller.advance();
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', save);
    return () => {
      cancelAnimationFrame(frame);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', save);
    };
  }, [advancing, complete, controller]);
  const polling = snapshot.phase === 'prepared' || snapshot.phase === 'verifying';
  useEffect(() => {
    if (!polling) return;
    let pending = false;
    const lifetime = new AbortController();
    const poll = async () => {
      if (pending || document.visibilityState !== 'visible') return;
      pending = true;
      try {
        const view = await controller.poll(lifetime.signal);
        if (!lifetime.signal.aborted) {
          setFailure(null);
          terminal(view);
        }
      } catch (error) {
        if (!lifetime.signal.aborted) setFailure(error);
      } finally {
        pending = false;
      }
    };
    const timer = window.setInterval(() => void poll(), 2000);
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('online', poll);
    return () => {
      lifetime.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('online', poll);
    };
  }, [controller, polling]);
  return { snapshot, failure, setFailure, report };
}

function Deadline({
  controller,
  until,
  kind,
}: {
  controller: FatFishSessionController;
  until: number;
  kind: 'reserve' | 'wait' | 'submit';
}) {
  const text = useActivityText();
  const seconds = () => Math.max(0, Math.ceil((until - controller.serverTimeMS()) / 1000));
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const update = () =>
      setLeft(Math.max(0, Math.ceil((until - controller.serverTimeMS()) / 1000)));
    update();
    const handle = window.setInterval(update, 150);
    return () => window.clearInterval(handle);
  }, [controller, until]);
  if (kind === 'wait')
    return (
      <div className="ff-countdown" role="timer" aria-label={text('fish.countdown', { n: left })}>
        <b key={left}>{left || text('common.startingShortly')}</b>
      </div>
    );
  return (
    <span>
      {text(kind === 'reserve' ? 'fish.readyTime' : 'fish.submitHint', { time: clockLabel(left) })}
    </span>
  );
}

export function FatFishPlayer({ controller, mode = 'user', onTerminal, panel }: PlayerProps) {
  const text = useActivityText();
  const { snapshot, failure, setFailure, report } = useLiveSession(controller, onTerminal);
  const { state, phase, challenge, provisional } = snapshot;
  const [folded, setFolded] = useState<FatFishSessionController | null>(null);
  const [confirm, setConfirm] = useState<'abandon' | 'finish' | null>(null);
  const [working, setWorking] = useState(false);
  const minimized = folded === controller;
  const level = challenge?.level ?? controller.playableLevel ?? panel?.level;
  const progress = level ? mealProgress(level, state) : undefined;
  const busy = working || !!panel?.busy;
  const result = challenge?.result;
  const active = snapshot.canPlay && !state?.terminal;
  const ended = phase === 'terminal';
  const closed = ended || controller.recoveryClosed;
  const reopen = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!minimized) return;
    const frame = requestAnimationFrame(() => {
      reopen.current?.scrollIntoView?.({ block: 'nearest' });
      reopen.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [minimized]);
  const pending = phase === 'verifying';
  const playing = !closed && challenge?.state === 'active' && !provisional;
  const prepared = phase === 'prepared';
  const freePlaytest = mode === 'playtest';
  const isFree = challenge?.ticket_price === '0';
  const error = failure ?? snapshot.error;
  const total = result ?? (closed ? null : provisional);
  const exitLabel = text(freePlaytest ? 'fish.backEdit' : 'fish.backMap');
  const money = panel?.money ?? ((v: string) => v);
  const leave = () => {
    if (closed && panel?.onLeave) panel.onLeave();
    else setFolded(controller);
  };
  const doAction = async (action: 'submit' | 'finish' | 'abandon' | 'save') => {
    if (working) return;
    setConfirm(null);
    setFailure(null);
    setWorking(true);
    try {
      if (action === 'finish') await controller.finish();
      else if (action === 'save') await controller.retrySave();
      else report(await (action === 'submit' ? controller.submit() : controller.abandon()));
    } catch (cause) {
      setFailure(cause);
    } finally {
      setWorking(false);
    }
  };
  const notice = (
    <>
      {prepared ? (
        <p>
          {text('common.previewTheLayoutToolsCanMoveAfter')}{' '}
          {challenge?.prepare_until_ms ? (
            <Deadline controller={controller} until={challenge.prepare_until_ms} kind="reserve" />
          ) : null}
        </p>
      ) : null}
      {prepared && challenge && !freePlaytest ? (
        <strong>
          {text('common.ticket')} · {money(challenge.ticket_price)}
        </strong>
      ) : null}
      {pending ? <p role="status">{text('common.theServerIsVerifyingTheResult')}</p> : null}
      {phase === 'read_only' ? <p>{text('common.thisChallengeIsActiveInAnotherTab')}</p> : null}
      {ended && !result ? <p>{text('common.thisChallengeHasEnded')}</p> : null}
      {active && progress?.passed ? <p>{text('fish.keepPlaying')}</p> : null}
      {total ? (
        <div className="ff-result" data-passed={total.passed}>
          <strong>
            {text(
              total.passed
                ? total.fed === total.total
                  ? 'fish.perfect'
                  : 'fish.verifiedPass'
                : 'fish.verifiedFail',
            )}
          </strong>
          <span>
            {text(result ? 'common.verified' : 'common.localEstimateOnly')} · {total.fed}/
            {total.total} · {total.stars}★ · {formatScoreUnits(total.score_units)}
          </span>
          {!total.passed && total.reason === 'unreachable' ? (
            <span>{text('fish.unreachable')}</span>
          ) : null}
          {total.reason === 'timeout' ? <span>{text('fish.timeUp')}</span> : null}
          {!result && !pending && !freePlaytest && challenge?.submit_until_ms ? (
            <Deadline controller={controller} until={challenge.submit_until_ms} kind="submit" />
          ) : null}
          {result && !freePlaytest ? (
            <div className="ff-receipt">
              <span>
                {text('fish.ticketPaid')} <b>{money(result.ticket_charge)}</b>
              </span>
              {result.ticket_refund !== '0' ? (
                <span>
                  {text('fish.refund')} <b>{money(result.ticket_refund)}</b>
                </span>
              ) : null}
              <span>
                {text('fish.earnings')} <b>{money(result.rewards)}</b>
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
  const actions = (
    <>
      {prepared && panel ? (
        <button type="button" className="ff-primary" disabled={busy} onClick={panel.onStart}>
          {panel.startLabel}
        </button>
      ) : null}
      {controller.canRetrySave ? (
        <button type="button" disabled={busy} onClick={() => void doAction('save')}>
          {text('fish.retryStore')}
        </button>
      ) : null}
      {playing && !prepared ? (
        <button
          type="button"
          className="fatfish-player__finish ff-primary"
          disabled={busy || !active || !progress?.passed}
          onClick={() => (freePlaytest ? void doAction('finish') : setConfirm('finish'))}
        >
          {text('common.finish')}
        </button>
      ) : null}
      {!closed && provisional && challenge?.state === 'active' && (!freePlaytest || !!error) ? (
        <button
          type="button"
          className="fatfish-player__submit ff-primary"
          disabled={busy}
          onClick={() => void doAction('submit')}
        >
          {text('common.submitForVerification')}
        </button>
      ) : null}
      {challenge && !closed && !pending && (!freePlaytest || panel) ? (
        <button type="button" disabled={busy} onClick={() => setConfirm('abandon')}>
          {text('common.abandon')}
        </button>
      ) : null}
      {closed && panel ? (
        <>
          <button type="button" className="ff-primary" disabled={busy} onClick={leave}>
            {exitLabel}
          </button>
          {ended && panel.onReplay ? (
            <button type="button" disabled={busy} onClick={panel.onReplay}>
              {text('fish.tryAgain')}
            </button>
          ) : null}
        </>
      ) : null}
    </>
  );
  const game = (
    <FishTable
      session={controller}
      mode={mode}
      title={panel?.title}
      hint={total ? undefined : panel?.hint}
      level={level}
      controls={controller}
      state={state}
      progress={progress}
      active={active && !minimized && !working}
      audible={!minimized && !!level && phase !== 'read_only' && !closed}
      playing={playing}
      onMinimize={panel ? leave : undefined}
      onError={setFailure}
      notice={notice}
      overlay={
        phase === 'waiting' && challenge?.start_at_ms ? (
          <Deadline controller={controller} until={challenge.start_at_ms} kind="wait" />
        ) : null
      }
      actions={actions}
      error={error && !ended ? <p role="alert">{fishFailure(error, text)}</p> : null}
    />
  );
  const abandon = confirm === 'abandon';
  return (
    <>
      {panel ? (
        <>
          {minimized ? (
            <div className="ff-folded">
              <b>
                {text(
                  playing
                    ? 'fish.showClock'
                    : ended
                      ? 'common.thisChallengeHasEnded'
                      : 'common.fatFishPlay',
                )}
              </b>
              {playing && progress ? <span>{clockLabel(progress.seconds)}</span> : null}
              <button ref={reopen} type="button" onClick={() => setFolded(null)}>
                {text('fish.resume')}
              </button>
            </div>
          ) : null}
          <FishWindow open={!minimized} label={text('common.dinnerWorkshop')} onClose={leave}>
            {game}
          </FishWindow>
        </>
      ) : (
        game
      )}
      <ConfirmDialog
        open={confirm !== null && !closed && !pending && (abandon || playing)}
        title={text(abandon ? 'common.abandon' : 'common.finish')}
        description={
          abandon
            ? freePlaytest
              ? text('fish.endTrial')
              : isFree || prepared
                ? text('common.abandonChallenge')
                : text('common.abandonThisChallengeAStartedTicketIs')
            : text('common.finishWithTheCurrentRescuedCountRemaining', {
                remaining: state?.fish.filter((f) => f.status === 'walking').length ?? 0,
              })
        }
        confirmLabel={text(abandon ? 'common.abandon' : 'common.finish')}
        danger={abandon}
        busy={working}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm) void doAction(confirm);
        }}
      />
    </>
  );
}
