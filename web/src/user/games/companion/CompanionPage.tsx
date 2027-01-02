import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useCompanionCopy, type CompanionCopyKey } from '@shared/companionCopy';
import { ErrorState, LoadingState } from '@shared/components/States';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { Field, Fields, Fold, Toggle, WrappingSelect } from '@shared/components/ui';
import { usePageResults } from '@shared/operations/usePageResults';
import { PagePagination } from '@shared/operations/PagePagination';
import type { PageSize } from '@shared/operations/pageNumbers';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import {
  companionUploadsAvailable,
  type CompanionGame,
  type CompanionPrograms,
} from '@shared/companion';
import { ApiError } from '@shared/query/http';
import { isResponseUnknown } from '../common/request';
import { GameBackLink } from '../common/GameBackLink';
import { DuelDialog } from '../common/duel/Dialog';
import type { DuelLobbyContext } from '../common/duel/types';
import { FACTIONS } from '../gwent/types';
import { factionName } from '../gwent/copy';
import {
  useCompanionRead,
  useCompanionWrite,
  type CompanionHome,
  type Preferences,
  type Match,
  type MatchSummary,
  type PlayChange,
  type StartOptions,
} from './api';
import { ProgramLibrary } from './ProgramLibrary';
import '../common/duel/duel.css';
import './companion.css';

const Bidding = lazy(async () => ({ default: (await import('./BiddingBoard')).BiddingBoard }));
const Likes = lazy(async () => ({ default: (await import('./LikesBoard')).LikesBoard }));
const Gwent = lazy(async () => ({ default: (await import('../gwent/GwentGame')).GwentGame }));

function outcome(m: MatchSummary): CompanionCopyKey {
  if (m.status !== 'completed')
    return m.status === 'technical'
      ? ((
          {
            timeout: 'timeout',
            invalid_action: 'invalidAction',
            program_error: 'programError',
            invalid_output: 'invalidOutput',
          } as Record<string, CompanionCopyKey>
        )[m.reason] ?? 'engineError')
      : m.status;
  return m.winner == null ? 'draw' : m.winner === m.seat ? 'win' : 'loss';
}
function Board({
  match,
  context,
  busy = false,
  onAction,
  onAbandon,
}: {
  match: Match;
  context: DuelLobbyContext;
  busy?: boolean;
  onAction?: (action: unknown) => void;
  onAbandon?: () => void;
}) {
  const text = useCompanionCopy();
  if (match.phase === 'setup' && (!match.decision_id || !onAction)) return <p>{text('setup')}</p>;
  if (match.game === 'bidding')
    return 'hand_remaining' in match.view ? (
      <Bidding match={match} busy={busy} onAction={onAction} />
    ) : null;
  if (match.game === 'likes')
    return <Likes match={match} mode={match.mode} busy={busy} onAction={onAction} />;
  if (!('self' in match.view) && !(onAction && match.decision_id)) return null;
  return (
    <Gwent
      {...context}
      companion={{
        match,
        busy,
        readOnly: !onAction,
        opponent: match.program === 'official' ? text('official') : match.program,
        onStart: onAction,
        onAction,
        onAbandon,
      }}
    />
  );
}
function History({
  game,
  context,
  close,
}: {
  game: CompanionGame;
  context: DuelLobbyContext;
  close: () => void;
}) {
  const formatDateTime = useDateTimeFormatter();
  const text = useCompanionCopy();
  const [page, setPage] = useState('1'),
    [size, setSize] = useState<PageSize>(10);
  const results = usePageResults(text('history'));
  const [record, setRecord] = useState('');
  const [{ step, total }, setPosition] = useState({ step: 0, total: 0 });
  const back = useRef<HTMLButtonElement>(null);
  const listStart = useRef<HTMLDivElement>(null);
  const previous = useRef<{ button: HTMLButtonElement | null; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!previous.current) return;
    const { button, top } = previous.current;
    const target = record ? back.current : button?.isConnected ? button : listStart.current;
    if (!target) return;
    const dialog = target.closest('dialog');
    target.focus({ preventScroll: true });
    if (dialog) dialog.scrollTop = record || !button?.isConnected ? 0 : top;
    if (!record) previous.current = null;
  }, [record]);
  const list = useCompanionRead<{ page: number; items: MatchSummary[]; total: number }>(
    game,
    '/history?page=' + page + '&page_size=' + size,
  );
  const replay = useCompanionRead<{ step: number; steps: number; match: Match }>(
    game,
    '/matches/' + encodeURIComponent(record) + '/replay?step=' + step,
    { enabled: !!record },
  );
  const steps = replay.data?.steps ?? total;
  const seek = (next: number) => setPosition({ step: next, total: steps });
  const expired = replay.error instanceof ApiError && replay.error.status === 404;
  const leave = () => {
    if (expired) {
      previous.current = { button: null, top: 0 };
      void list.refetch();
    }
    setRecord('');
  };
  return (
    <DuelDialog className="companion-history" title={text('history')} onClose={close}>
      {record && (
        <div className="nb-stack">
          <button ref={back} className="nb-btn nb-btn--secondary" type="button" onClick={leave}>
            {text('backHistory')}
          </button>
          {steps > 0 && !expired && (
            <>
              <Field label={text('replayStep', { step: step + 1, total: steps })}>
                {(field) => (
                  <input
                    {...field}
                    type="range"
                    min={0}
                    max={Math.max(0, steps - 1)}
                    value={step}
                    onChange={(e) => seek(Number(e.target.value))}
                  />
                )}
              </Field>
              <div className="duel-actions">
                <button
                  className="nb-btn nb-btn--secondary"
                  disabled={!step}
                  onClick={() => seek(step - 1)}
                >
                  {text('previous')}
                </button>
                <button
                  className="nb-btn nb-btn--secondary"
                  disabled={step >= steps - 1}
                  onClick={() => seek(step + 1)}
                >
                  {text('next')}
                </button>
              </div>
            </>
          )}
          {expired ? (
            <p role="status">{text('replayUnavailable')}</p>
          ) : replay.error ? (
            <ErrorState error={replay.error} onRetry={() => void replay.refetch()} />
          ) : !replay.data ? (
            <LoadingState />
          ) : (
            <Suspense fallback={<LoadingState />}>
              <Board match={replay.data.match} context={context} />
            </Suspense>
          )}
        </div>
      )}
      <div {...results} ref={listStart} hidden={!!record}>
        {list.error ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : !list.data ? (
          <LoadingState />
        ) : (
          <div className="nb-stack">
            {list.data.items.length === 0 && <p>{text('emptyHistory')}</p>}
            {list.data.items.map((m) => (
              <div className="companion-history-row" key={m.id}>
                <div id={results.id + '-' + m.id}>
                  <strong>{text(outcome(m))}</strong>
                  <br />
                  {m.program === 'official' ? text('official') : m.program} · v{m.version} ·{' '}
                  {formatDateTime(m.created_at * 1000)}
                </div>
                <button
                  className="nb-btn nb-btn--secondary"
                  aria-describedby={results.id + '-' + m.id}
                  onClick={(event) => {
                    const button = event.currentTarget;
                    previous.current = { button, top: button.closest('dialog')?.scrollTop ?? 0 };
                    setPosition({ step: 0, total: 0 });
                    setRecord(m.id);
                  }}
                >
                  {text('replay')}
                </button>
              </div>
            ))}
            <PagePagination
              resultsId={results.id}
              requestedPage={page}
              maxPage={1000000n}
              metadata={{
                page: String(list.data.page),
                page_size: size,
                total_items: String(list.data.total),
                total_pages: String(Math.max(1, Math.ceil(list.data.total / size))),
              }}
              onPageChange={setPage}
              onPageSizeChange={(value) => {
                setPage('1');
                setSize(value);
              }}
            />
          </div>
        )}
      </div>
    </DuelDialog>
  );
}
export function CompanionPage({
  game,
  context,
}: {
  game: CompanionGame;
  context: DuelLobbyContext;
}) {
  const text = useCompanionCopy();
  const home = useCompanionRead<CompanionHome>(game, '', { poll: (state) => !!state?.active });
  const programs = useCompanionRead<CompanionPrograms>(game, '/programs');
  const [program, setProgram] = useState('official'),
    [difficulty, setDifficulty] = useState(1);
  const [mode, setMode] = useState<Match['mode']>(game === 'likes' ? 'quick' : 'standard');
  const [faction, setFaction] = useState('');
  const [history, setHistory] = useState(false),
    [abandon, setAbandon] = useState('');
  const [dismissed, setDismissed] = useState('');
  const mutation = useCompanionWrite<Match | Preferences, PlayChange>(
    game,
    async (change, error) => {
      const { data } = await home.refetch({ throwOnError: true });
      if (!data || !isResponseUnknown(error)) return;
      if (change.path === '/preferences') {
        const saved =
          'memory' in change.body
            ? data.preferences.memory === change.body.memory
            : data.preferences.contribute === change.body.contribute;
        if (saved) return { operationConfirmed: true };
      } else if (change.path === '/matches') {
        if (data.active) return { operationSuperseded: true };
      } else if (
        !data.active ||
        !change.path.startsWith('/matches/' + encodeURIComponent(data.active.id) + '/') ||
        ('decision_id' in change.body && change.body.decision_id !== data.active.decision_id)
      ) {
        return { operationSuperseded: true };
      }
    },
  );
  const choices = home.data?.preferences;
  const active = home.data?.active;
  const latest = home.data?.latest;
  const uploadsAvailable = companionUploadsAvailable(
    game,
    programs.data?.upload_available === true,
  );
  const target =
    uploadsAvailable && programs.data?.programs.some((p) => p.name === program && p.version != null)
      ? program
      : 'official';
  const busy = mutation.isPending || mutation.isChecking || !!home.error;
  const blocked = busy || !!programs.error || !programs.data?.enabled || !context.accepting;
  const refresh = () => {
    if (mutation.outcome === 'unknown') void mutation.check();
    else void home.refetch();
  };
  const changePref = (body: Extract<PlayChange, { path: '/preferences' }>['body']) => {
    if (busy) return;
    mutation.mutate({ method: 'PATCH', path: '/preferences', body });
  };
  const start = (setup?: unknown, constraints: Record<string, unknown> = {}) => {
    if (blocked || !choices) return;
    const body: StartOptions = {
      expected_preferences: choices,
      mode,
      program: target,
      difficulty: target === 'official' ? difficulty : 1,
      constraints,
      ...(setup ? { setup } : {}),
    };
    mutation.mutate({ path: '/matches', body });
  };
  const abandonMatch = (id: string) => {
    if (!busy && id === active?.id) {
      mutation.mutate({ path: `/matches/${encodeURIComponent(id)}/abandon`, body: {} });
    }
  };
  const act = (action: unknown) => {
    if (!busy && active?.decision_id)
      mutation.mutate({
        path: `/matches/${encodeURIComponent(active.id)}/actions`,
        body: { decision_id: active.decision_id, action },
      });
  };
  const preferences = choices && (
    <Fold
      title={text('preferences')}
      summary={text(choices.memory === 'opponent' ? 'separate' : choices.memory)}
      meta={text(choices.contribute ? 'sharingOn' : 'sharingOff')}
    >
      <Fields columns={1}>
        <Field label={text('memory')} help={text('memoryHelp')}>
          {(field) => (
            <WrappingSelect
              {...field}
              disabled={busy}
              value={choices.memory}
              onChange={(e) =>
                changePref({
                  expected_memory: choices.memory,
                  memory: e.target.value as Preferences['memory'],
                })
              }
              options={(['none', 'opponent', 'shared'] as const).map((value) => ({
                value,
                label: text(value === 'opponent' ? 'separate' : value),
              }))}
            />
          )}
        </Field>
        <Toggle
          label={text('contribute')}
          description={text('contributeHelp')}
          checked={choices.contribute}
          disabled={busy}
          onChange={(contribute) =>
            changePref({ expected_contribute: choices.contribute, contribute })
          }
        />
      </Fields>
    </Fold>
  );
  return (
    <div className="companion-page nb-stack">
      <header className="companion-heading">
        <div>
          <GameBackLink />
          <h1>
            {text(game)} · {text('title')}
          </h1>
        </div>
        <div className="duel-actions">
          <Link className="nb-btn nb-btn--secondary" to={'/games/' + game}>
            {text('human')}
          </Link>
          <button className="nb-btn nb-btn--secondary" onClick={() => setHistory(true)}>
            {text('history')}
          </button>
        </div>
      </header>
      {home.error && (
        <>
          {mutation.outcome === 'refresh-failed' && <p role="status">{text('savedReload')}</p>}
          <ErrorState
            error={home.error}
            retryLabel={text('reloadMatch')}
            onRetry={mutation.isChecking || mutation.isPending ? undefined : refresh}
          />
        </>
      )}
      {programs.error && (
        <ErrorState error={programs.error} onRetry={() => void programs.refetch()} />
      )}
      {!home.data && !home.error && <LoadingState />}
      {mutation.error &&
        !home.error &&
        !mutation.isPending &&
        !mutation.isChecking &&
        (mutation.error instanceof ApiError && mutation.error.code === 'refresh_required' ? (
          <p role="alert">{text('choicesChanged')}</p>
        ) : isResponseUnknown(mutation.error) ? (
          <p role="alert">{text('reviewMatch')}</p>
        ) : (
          <ErrorState error={mutation.error} />
        ))}
      {!active && preferences}
      <Suspense fallback={<LoadingState />}>
        {active ? (
          <>
            <div className="companion-match-head">
              <div>
                <strong>
                  {active.program === 'official' ? text('official') : active.program} · v
                  {active.version}
                </strong>
                <p role="status">
                  {active.ai_state === 'idle'
                    ? text(active.decision_id ? 'yourMove' : 'waiting')
                    : text(active.ai_state)}
                  {active.decision_id &&
                  (active.ai_state === 'queued' || active.ai_state === 'thinking')
                    ? ' · ' + text('yourMove')
                    : ''}
                </p>
              </div>
              <button
                className="nb-btn nb-btn--danger-outline"
                disabled={busy}
                onClick={() => setAbandon(active.id)}
              >
                {text('abandon')}
              </button>
            </div>
            <Board
              match={active}
              context={context}
              busy={busy}
              onAction={act}
              onAbandon={() => abandonMatch(active.id)}
            />
          </>
        ) : (
          <>
            {latest && latest.id !== dismissed && (
              <div className="companion-match-head">
                <div>
                  <strong>{text(outcome(latest))}</strong>
                  <p>
                    {latest.program === 'official' ? text('official') : latest.program} · v
                    {latest.version}{' '}
                    {latest.status === 'completed' &&
                      ' · ' +
                        text('score', {
                          you: latest.scores[latest.seat],
                          other: latest.scores[1 - latest.seat],
                        })}
                  </p>
                </div>
                <button
                  className="nb-btn nb-btn--secondary"
                  onClick={() => setDismissed(latest.id)}
                >
                  {text('newMatch')}
                </button>
              </div>
            )}
            {programs.data && home.data && (
              <section className="companion-panel nb-stack">
                <h2>{text(uploadsAvailable ? 'choose' : 'official')}</h2>
                <p>{text('free')}</p>
                <Fields columns={2}>
                  {game === 'likes' && (
                    <Field label={text('mode')}>
                      {(field) => (
                        <WrappingSelect
                          {...field}
                          value={mode}
                          onChange={(e) => setMode(e.target.value as Match['mode'])}
                          options={[
                            { value: 'quick', label: text('quick') },
                            { value: 'standard', label: text('standard') },
                          ]}
                        />
                      )}
                    </Field>
                  )}
                  {target === 'official' && (
                    <Field label={text('difficulty', { level: difficulty })}>
                      {(field) => (
                        <input
                          {...field}
                          type="range"
                          min={0}
                          max={Math.max(0, programs.data!.official.difficulties.length - 1)}
                          value={Math.max(
                            0,
                            programs.data!.official.difficulties.indexOf(difficulty),
                          )}
                          disabled={programs.data!.official.difficulties.length <= 1}
                          onChange={(e) =>
                            setDifficulty(
                              programs.data!.official.difficulties[Number(e.target.value)],
                            )
                          }
                        />
                      )}
                    </Field>
                  )}
                  {uploadsAvailable && (
                    <Field label={text('opponent')}>
                      {(field) => (
                        <select
                          {...field}
                          value={target}
                          onChange={(e) => setProgram(e.target.value)}
                        >
                          <option value="official">
                            {text('official')} · v{programs.data!.official.version}
                          </option>
                          {programs
                            .data!.programs.filter((p) =>
                              p.versions.some((v) => v.status === 'ready'),
                            )
                            .map((p) => (
                              <option value={p.name} key={p.name}>
                                {p.name} · v{p.version}
                              </option>
                            ))}
                        </select>
                      )}
                    </Field>
                  )}
                  {game === 'gwent' && (
                    <Field label={text('aiFaction')}>
                      {(field) => (
                        <WrappingSelect
                          {...field}
                          value={faction}
                          onChange={(e) => setFaction(e.target.value)}
                          options={[
                            { value: '', label: text('aiChoice') },
                            ...FACTIONS.map((value) => ({ value, label: factionName[value] })),
                          ]}
                        />
                      )}
                    </Field>
                  )}
                </Fields>
                {!programs.data.enabled || !context.accepting ? (
                  <p role="status">{text('closed')}</p>
                ) : null}
                {game === 'bidding' ? (
                  <button
                    className="nb-btn nb-btn--primary"
                    type="button"
                    disabled={blocked}
                    onClick={() => start()}
                  >
                    {text('start')}
                  </button>
                ) : game === 'likes' ? (
                  <Likes mode={mode} busy={blocked} onStart={start} />
                ) : (
                  <Gwent
                    {...context}
                    companion={{
                      busy: blocked,
                      opponent: text('official'),
                      onStart: (deck) => start(deck, faction ? { faction } : {}),
                      onRefresh: () => void programs.refetch(),
                    }}
                  />
                )}
              </section>
            )}
          </>
        )}
      </Suspense>
      {active && preferences}
      {programs.data && uploadsAvailable && (
        <Fold title={text('library')} lazy>
          <ProgramLibrary game={game} programs={programs.data} refresh={programs.refetch} />
        </Fold>
      )}
      {history && (
        <Suspense fallback={<LoadingState />}>
          <History game={game} context={context} close={() => setHistory(false)} />
        </Suspense>
      )}
      <ConfirmDialog
        open={!!active && active.id === abandon}
        title={text('abandonTitle')}
        description={text('abandonHelp')}
        confirmLabel={text('abandon')}
        cancelLabel={text('continue')}
        danger
        busy={busy}
        onCancel={() => setAbandon('')}
        onConfirm={() => {
          abandonMatch(abandon);
          setAbandon('');
        }}
      />
    </div>
  );
}
