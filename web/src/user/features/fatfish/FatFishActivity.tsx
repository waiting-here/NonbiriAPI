import { useTranslation } from 'react-i18next';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { CopyValue } from '@shared/components/CopyValue';
import { GameMoney } from '../../games/common/GameMoney';
import { SimplePager } from '@shared/operations/SimplePager';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { Card, EmptyState, ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { Fold, Note, Panel, PanelBody, PanelHead } from '@shared/components/ui';
import { statusLabel, useActivityText } from '@shared/limitedactivities/copy';
import { StageRoute } from './StageRoute';
import { StageDetails } from './StageDetails';
import { boundaryDelay, routeSummary } from './routeMap';
import { FatFishPlayer } from '@shared/fatfish/FatFishPlayer';
import {
  fatFishApi,
  formatScoreUnits,
  userChallengeTransport,
  type FatFishChallenge,
  type FatFishPeriod,
} from '@shared/fatfish/api';
import {
  createFatFishSessionController,
  type FatFishSessionController,
} from '@shared/fatfish/session';
import { cleanupLocalFishSessions, freshKey, localPlaySupportError } from '@shared/fatfish/storage';
import { PublicGameIdentity } from '../../games/common/PublicGameIdentity';
import { UserPageGate } from '../../components/UserPageGate';
import { useUserSession } from '../../data';
import { creditHistoryKeys } from '../credits/queries';
import './fatfish.css';
const root = ['user', 'fat-fish'] as const;
const challengeStateKeys: Record<FatFishChallenge['state'], string> = {
  prepared: 'user.fatFish.states.prepared',
  active: 'user.fatFish.states.active',
  verifying: 'user.fatFish.states.verifying',
  settled_pass: 'user.fatFish.states.settled_pass',
  settled_fail: 'user.fatFish.states.settled_fail',
  abandoned: 'user.fatFish.states.abandoned',
  expired: 'user.fatFish.states.expired',
  cancelled_refunded: 'user.fatFish.states.cancelled_refunded',
};
const terminal = (state: string) =>
  ['settled_pass', 'settled_fail', 'abandoned', 'expired', 'cancelled_refunded'].includes(state);
function canEnter(period: FatFishPeriod): boolean {
  return period.state === 'open' && !period.paused && period.entry?.state === 'open';
}
function focusSection(selector: string) {
  const element = document.querySelector<HTMLElement>(selector);
  element?.focus({ preventScroll: true });
  element?.scrollIntoView?.({ block: 'start' });
}
function Content({ account }: { account: string }) {
  const text = useActivityText(),
    client = useQueryClient();
  const [confirmation, setConfirmation] = useState<{
    body: string;
    label: string;
    danger: boolean;
  } | null>(null);
  const confirmationResult = useRef<((accepted: boolean) => void) | null>(null);
  useEffect(
    () => () => {
      confirmationResult.current?.(false);
      confirmationResult.current = null;
    },
    [],
  );
  const confirm = (body: string, label: string, danger = false) =>
    new Promise<boolean>((resolve) => {
      confirmationResult.current?.(false);
      confirmationResult.current = resolve;
      setConfirmation({ body, label, danger });
    });
  const finishConfirmation = (accepted: boolean) => {
    confirmationResult.current?.(accepted);
    confirmationResult.current = null;
    setConfirmation(null);
  };
  const textRef = useRef(text);
  useEffect(() => {
    textRef.current = text;
  }, [text]);
  const keys = [...root, account] as const;
  const playSupportError = localPlaySupportError();
  const { t } = useTranslation();
  const formatTime = useDateTimeFormatter();
  const [params, setParams] = useSearchParams();
  const periodID = params.get('period') ?? '',
    nodeID = params.get('node') ?? '';
  const [page, setPage] = useState(1),
    [historyPage, setHistoryPage] = useState(1);
  const [boardPage, setBoardPage] = useState(1),
    [boardNode, setBoardNode] = useState('');
  const [boardPeriod, setBoardPeriod] = useState(periodID);
  if (boardPeriod !== periodID) {
    setBoardPeriod(periodID);
    setBoardPage(1);
    setBoardNode('');
  }
  const [retryRecovery, setRetryRecovery] = useState(0);
  const [failedRecovery, setFailedRecovery] = useState('');
  const abandonKey = useRef<{ id: string; key: string } | null>(null);
  const [controller, setController] = useState<FatFishSessionController | null>(null);
  const [receipt, setReceipt] = useState<FatFishChallenge | null>(null);
  const mounted = useRef(true);
  const controllerRef = useRef<FatFishSessionController | null>(null);
  const unlockKey = useRef<{
    periodID: string;
    nodeID: string;
    revision: string;
    key: string;
  } | null>(null);
  const [working, setWorking] = useState(false),
    [notice, setNotice] = useState('');
  const [error, setError] = useState<unknown>(null);
  const periods = useQuery({
    queryKey: [...keys, 'periods', page],
    queryFn: () => fatFishApi.periods(page),
    refetchInterval: (query) => boundaryDelay(query.state.data?.items ?? []),
    enabled: !!account,
  });
  const period = useQuery({
    queryKey: [...keys, 'period', periodID],
    queryFn: () => fatFishApi.period(periodID),
    refetchInterval: (query) => boundaryDelay(query.state.data ? [query.state.data] : []),
    enabled: !!account && !!periodID,
  });
  const node = useQuery({
    queryKey: [...keys, 'node', periodID, nodeID],
    queryFn: () => fatFishApi.node(periodID, nodeID),
    enabled: !!account && !!periodID && !!nodeID,
  });
  const current = useQuery({
    queryKey: [...keys, 'current'],
    queryFn: () => fatFishApi.current(),
    // The owner polls its own session. A directory refresh cannot replace the active run.
    enabled: !!account && (!controller || !!receipt),
    refetchInterval: (query) => (query.state.data && !controller ? 5000 : false),
  });
  const history = useQuery({
    queryKey: [...keys, 'history', historyPage],
    queryFn: () => fatFishApi.history(historyPage),
    enabled: !!account,
  });
  const board = useQuery({
    queryKey: [...keys, 'board', periodID, boardNode, boardPage],
    queryFn: () => fatFishApi.leaderboard(periodID, boardNode, boardPage),
    enabled: !!account && !!periodID,
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controllerRef.current?.dispose();
      controllerRef.current = null;
    };
  }, []);
  useEffect(() => {
    if (playSupportError) return;
    void cleanupLocalFishSessions().catch((failure: unknown) => setError(failure));
  }, [playSupportError]);
  const recoveryDescriptor =
    current.data && !terminal(current.data.state)
      ? [
          current.data.id,
          current.data.period_id ?? '',
          current.data.node_id ?? '',
          current.data.node_revision ?? '',
        ].join('|')
      : '';
  useEffect(() => {
    if (!recoveryDescriptor || controllerRef.current || receipt) return;
    const [id, period, nodeID, revision] = recoveryDescriptor.split('|');
    let live = true;
    const session = createFatFishSessionController(
      userChallengeTransport(period, nodeID, revision),
    );
    void session
      .recover(id)
      .then(() => {
        if (!live) {
          session.dispose();
          return;
        }
        controllerRef.current = session;
        setController(session);
        setNotice(textRef.current('common.challengeResumedInThisTab'));
      })
      .catch(() => {
        session.dispose();
        if (live) setFailedRecovery(id);
      });
    return () => {
      live = false;
      // A terminal receipt remains open until its owner dismisses it.
      if (controllerRef.current !== session || session.snapshot().phase !== 'terminal') {
        session.dispose();
        if (controllerRef.current === session) controllerRef.current = null;
      }
    };
  }, [recoveryDescriptor, account, receipt, retryRecovery]);
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: keys }),
      client.invalidateQueries({ queryKey: creditHistoryKeys.account(account) }),
    ]);
  };
  const doUnlock = async () => {
    const target = node.data;
    if (!target?.revision || !target.amounts || working) return;
    if (
      target.amounts.unlock_cost !== '0' &&
      !(await confirm(
        text(
          target.amounts.unlock_cost === '1' ? 'fish.oneUnlock' : 'common.unlockForGeneralCredits',
          { unlock_cost: target.amounts.unlock_cost },
        ),
        text('common.unlockNode'),
      ))
    )
      return;
    setWorking(true);
    setError(null);
    try {
      const retained = unlockKey.current;
      const key =
        retained?.periodID === periodID &&
        retained.nodeID === target.id &&
        retained.revision === target.revision
          ? retained.key
          : freshKey();
      unlockKey.current = { periodID, nodeID: target.id, revision: target.revision, key };
      await fatFishApi.unlock(periodID, target.id, target.revision, key);
      unlockKey.current = null;
      await refresh();
      setNotice(text('common.nodeUnlocked'));
    } catch (failure) {
      await refresh().catch(() => undefined);
      const latest = await fatFishApi.node(periodID, target.id).catch(() => null);
      if (latest?.progress.unlocked && mounted.current) {
        unlockKey.current = null;
        client.setQueryData([...keys, 'node', periodID, target.id], latest);
        setNotice(text('common.nodeUnlocked'));
      } else setError(failure);
    } finally {
      setWorking(false);
    }
  };
  const doPrepare = async () => {
    if (!node.data?.revision || !node.data.amounts || working) return;
    setWorking(true);
    setError(null);
    let session: FatFishSessionController | null = null;
    try {
      session = createFatFishSessionController(
        userChallengeTransport(periodID, nodeID, node.data.revision),
      );
      const prepared = await session.prepare();
      if (!mounted.current) {
        session.dispose();
        return;
      }
      controllerRef.current?.dispose();
      controllerRef.current = session;
      setController(session);
      client.setQueryData([...keys, 'current'], prepared);
      setNotice(
        text(
          prepared.ticket_price === '0'
            ? 'fish.freeReady'
            : 'common.readyConfirmTheTicketChargeToStart',
        ),
      );
    } catch (failure) {
      session?.dispose();
      if (mounted.current) {
        setError(failure);
        void refresh();
      }
    } finally {
      setWorking(false);
    }
  };
  const doStart = async () => {
    const challenge = controller?.snapshot().challenge;
    if (!challenge || working || challenge.state !== 'prepared') return;
    if (
      challenge.ticket_price !== '0' &&
      !(await confirm(
        text(
          challenge.ticket_price === '1'
            ? 'fish.oneStart'
            : 'common.startingChargesGeneralCreditsPreparationIsFree',
          {
            ticket_price: challenge.ticket_price,
          },
        ),
        text('common.confirmTicketAndStart'),
      ))
    )
      return;
    if (
      controller !== controllerRef.current ||
      !mounted.current ||
      controller.snapshot().challenge?.state !== 'prepared'
    )
      return;
    setWorking(true);
    setError(null);
    try {
      const started = await controller.start();
      if (controller !== controllerRef.current || !mounted.current) return;
      client.setQueryData([...keys, 'current'], started);
      setNotice('');
      void refresh();
    } catch (failure) {
      setError(failure);
    } finally {
      setWorking(false);
    }
  };
  const finishSession = (view: FatFishChallenge) => {
    if (!controller || controllerRef.current !== controller || !mounted.current) return;
    setNotice('');
    setError(null);
    setReceipt(view);
    client.setQueryData<FatFishChallenge | null>([...keys, 'current'], (old) =>
      old?.id === view.id ? null : old,
    );
    void refresh();
  };
  const dismissReceipt = () => {
    controllerRef.current?.dispose();
    controllerRef.current = null;
    setController(null);
    setReceipt(null);
    if (!receipt) void refresh();
  };
  const abandonReadOnly = async (challenge: FatFishChallenge) => {
    if (
      !(await confirm(
        text(
          challenge.state === 'prepared'
            ? 'fish.cancelPrep'
            : 'common.abandonThisChallengeAChargedTicketIs',
        ),
        text('common.abandonChallenge'),
        true,
      ))
    )
      return;
    setWorking(true);
    setError(null);
    try {
      if (abandonKey.current?.id !== challenge.id)
        abandonKey.current = { id: challenge.id, key: freshKey() };
      await userChallengeTransport('', '', '').abandon?.(challenge.id, '', abandonKey.current.key);
      abandonKey.current = null;
      await refresh();
    } catch (failure) {
      await refresh().catch(() => undefined);
      if (client.getQueryData<FatFishChallenge | null>([...keys, 'current'])?.id === challenge.id)
        setError(failure);
    } finally {
      setWorking(false);
    }
  };
  const nodes = period.data?.nodes ?? [];
  const waitingForStage = useRef('');
  const openStage = (id: string) => {
    if (node.data?.id === id) {
      focusSection('.fatfish-node-detail');
      return;
    }
    waitingForStage.current = id;
    setParams({ period: periodID, node: id });
    setNotice('');
    setError(null);
  };
  useEffect(() => {
    if (!node.data || waitingForStage.current !== node.data.id || !period.data) return;
    waitingForStage.current = '';
    focusSection('.fatfish-node-detail');
  }, [node.data, period.data]);
  const activePeriodNames = new Map(periods.data?.items.map((entry) => [entry.id, entry.title]));
  if (period.data) activePeriodNames.set(period.data.id, period.data.title);
  const { visible: visibleStages, title: stageTitle } = routeSummary(nodes);
  const active = receipt ?? (current.data && !terminal(current.data.state) ? current.data : null);
  const activeController =
    active && controller?.snapshot().challenge?.id === active.id ? controller : null;
  const target =
    active &&
    node.data &&
    active.period_id === periodID &&
    node.data.period_id === periodID &&
    node.data.id === active.node_id &&
    node.data.version_id === active.version_id &&
    node.data.content_hash === active.content_hash
      ? node.data
      : null;
  const replay =
    !!receipt &&
    target?.progress.unlocked &&
    target.revision === active?.node_revision &&
    period.data &&
    canEnter(period.data) &&
    !current.data;
  return (
    <div className="page fatfish-page">
      <ConfirmDialog
        open={confirmation !== null}
        title={confirmation?.label ?? ''}
        description={confirmation?.body}
        confirmLabel={confirmation?.label ?? ''}
        danger={confirmation?.danger}
        onConfirm={() => finishConfirmation(true)}
        onCancel={() => finishConfirmation(false)}
      />
      <PageHeader
        eyebrow={text('common.limitedTimeActivity')}
        title={text('common.raiseABigFish')}
        description={text('common.placeToolsAndGuideTheFishTo')}
        back={<Link to="/activities">{text('common.backToActivities')}</Link>}
      />
      {notice ? <Note tone="info">{notice}</Note> : null}
      {error ? <ErrorState error={error} /> : null}
      {current.error && !controller ? (
        <ErrorState error={current.error} onRetry={() => void current.refetch()} />
      ) : null}
      {active ? (
        <Card>
          <h2>{text('common.currentChallenge')}</h2>
          <p>
            {t(challengeStateKeys[active.state])} · {text('common.ticket')}:{' '}
            <GameMoney value={active.ticket_price} />
          </p>
          {activeController ? (
            <FatFishPlayer
              key={active.id}
              controller={activeController}
              onTerminal={finishSession}
              panel={{
                title: target ? stageTitle(target) : undefined,
                hint: target?.description,
                level: target?.level,
                startLabel: text(
                  active.ticket_price === '0' ? 'fish.startFree' : 'common.confirmTicketAndStart',
                ),
                busy: working,
                onStart: () => void doStart(),
                onLeave: dismissReceipt,
                onReplay: replay
                  ? () => {
                      dismissReceipt();
                      void doPrepare();
                    }
                  : undefined,
                money: (amount) => <GameMoney value={amount} />,
              }}
            />
          ) : (
            <>
              {failedRecovery !== active.id ? (
                <p role="status">{text('fish.checkingRun')}</p>
              ) : (
                <>
                  <p>{text('common.thisTabCannotResumeTheChallengeYou')}</p>
                  <p>{text('common.thisTabCannotContinuePlayingWaitFor')}</p>
                  <button
                    type="button"
                    className="nb-btn nb-btn--primary"
                    disabled={working}
                    onClick={() => {
                      setFailedRecovery('');
                      setNotice('');
                      setError(null);
                      setRetryRecovery((n) => n + 1);
                    }}
                  >
                    {text('fish.recoverHere')}
                  </button>
                  <button
                    type="button"
                    className="nb-btn nb-btn--secondary"
                    disabled={working}
                    onClick={() => void abandonReadOnly(active)}
                  >
                    {text('common.abandonChallenge')}
                  </button>
                </>
              )}
            </>
          )}
        </Card>
      ) : null}
      <Panel className="fatfish-catalog">
        <PanelHead title={text('common.periods')} />
        <PanelBody>
          {periods.isPending ? (
            <LoadingState />
          ) : periods.error ? (
            <ErrorState error={periods.error} onRetry={() => void periods.refetch()} />
          ) : null}
          {periods.data && periods.data.items.length === 0 && page === 1 ? (
            <EmptyState
              title={text('common.noOpenPeriodsTitle')}
              body={text('common.noOpenPeriodsBody')}
            />
          ) : null}
          {periods.data && periods.data.items.length > 0 ? (
            <div className="fatfish-periods">
              {periods.data.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={periodID === item.id ? 'is-selected' : ''}
                  onClick={() => {
                    setParams({ period: item.id });
                    waitingForStage.current = '';
                    setNotice('');
                    setError(null);
                    setBoardNode('');
                    setBoardPage(1);
                  }}
                >
                  <strong>{item.title}</strong>
                  <span>
                    {statusLabel(item.entry?.state ?? 'unavailable', text)}
                    {item.entry?.state === 'scheduled' && item.entry.starts_at != null
                      ? ' · ' + text('fish.starts', { time: formatTime(item.entry.starts_at) })
                      : null}
                    {item.entry?.state === 'open' && item.entry.ends_at != null
                      ? ' · ' + text('fish.ends', { time: formatTime(item.entry.ends_at) })
                      : null}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
          {(page > 1 || Boolean(periods.data?.has_more)) && (
            <SimplePager
              page={page}
              hasMore={Boolean(periods.data?.has_more)}
              onPrev={() => setPage(page - 1)}
              onNext={() => setPage(page + 1)}
              labels={{ previous: text('common.previous'), next: text('common.next') }}
            />
          )}
        </PanelBody>
      </Panel>
      {periodID ? (
        <div className="nb-stack">
          {period.isPending ? (
            <LoadingState />
          ) : period.error ? (
            <ErrorState error={period.error} onRetry={() => void period.refetch()} />
          ) : null}
          {period.data ? (
            <Panel>
              <PanelHead title={period.data.title} description={period.data.description} />
              <PanelBody>
                <div className="ff-route-heading ff-entry">
                  <div>
                    <strong>{statusLabel(period.data.entry?.state ?? 'unavailable', text)}</strong>
                    {period.data.entry?.starts_at != null && period.data.entry.ends_at != null ? (
                      <span>
                        {text('fish.stepTime')} · {formatTime(period.data.entry.starts_at)} –{' '}
                        {formatTime(period.data.entry.ends_at)}
                      </span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className="nb-btn nb-btn--secondary"
                    disabled={working || period.isFetching}
                    onClick={() => void refresh()}
                  >
                    {text('fish.refresh')}
                  </button>
                </div>
                {period.data.entry?.state === 'paused' ? (
                  <Note tone="warn">{text('common.newChallengesArePaused')}</Note>
                ) : !canEnter(period.data) && period.data.entry?.state !== 'scheduled' ? (
                  <Note>{text('fish.notReady')}</Note>
                ) : null}
                <div className={nodeID ? 'fatfish-stage-grid' : 'nb-stack'}>
                  <StageRoute
                    key={periodID}
                    nodes={nodes}
                    selected={node.data}
                    onChoose={openStage}
                    canEnter={canEnter(period.data) && !active}
                  />
                  {nodeID && node.data ? (
                    <StageDetails
                      key={node.data.id}
                      node={node.data}
                      nodes={nodes}
                      onChoose={openStage}
                      onBack={() => focusSection('.ff-route')}
                    >
                      {node.error ? (
                        <ErrorState error={node.error} onRetry={() => void node.refetch()} />
                      ) : null}
                      {canEnter(period.data) && active ? <p>{text('fish.waitActive')}</p> : null}
                      {current.isPending && !active ? (
                        <p role="status">{text('fish.loadingEntry')}</p>
                      ) : null}
                      {canEnter(period.data) && !active && current.error ? (
                        <button
                          type="button"
                          className="nb-btn nb-btn--secondary"
                          onClick={() => void current.refetch()}
                        >
                          {text('fish.checkingResult')}
                        </button>
                      ) : null}
                      {!active &&
                      canEnter(period.data) &&
                      current.isSuccess &&
                      node.data.eligible &&
                      !node.data.progress.unlocked &&
                      node.data.revision &&
                      node.data.amounts ? (
                        <button
                          type="button"
                          className="nb-btn nb-btn--primary"
                          disabled={working || !!node.error || !!period.error}
                          onClick={() => void doUnlock()}
                        >
                          {text(
                            node.data.amounts.unlock_cost === '0'
                              ? 'fish.readyFree'
                              : 'common.unlockNode',
                          )}
                        </button>
                      ) : null}
                      {!active &&
                      canEnter(period.data) &&
                      current.isSuccess &&
                      node.data.progress.unlocked &&
                      node.data.revision &&
                      node.data.amounts ? (
                        <button
                          type="button"
                          className="nb-btn nb-btn--primary"
                          disabled={working || !!playSupportError || !!node.error || !!period.error}
                          onClick={() => void doPrepare()}
                        >
                          {text('common.prepareChallengeFree')}
                        </button>
                      ) : null}
                      {playSupportError && canEnter(period.data) ? (
                        <p role="status">
                          {text('common.thisBrowserCannotSafelySaveAndExclusively')}
                        </p>
                      ) : null}
                    </StageDetails>
                  ) : nodeID && node.isPending ? (
                    <LoadingState />
                  ) : nodeID && node.error ? (
                    <ErrorState error={node.error} onRetry={() => void node.refetch()} />
                  ) : null}
                </div>
              </PanelBody>
            </Panel>
          ) : null}
          <Panel>
            <PanelHead
              title={text('common.leaderboard')}
              actions={
                <label className="fatfish-scope-filter">
                  <span>{text('common.scope')}</span>
                  <select
                    value={boardNode}
                    onChange={(event) => {
                      setBoardNode(event.target.value);
                      setBoardPage(1);
                    }}
                  >
                    <option value="">{text('common.periodTotal')}</option>
                    {nodes
                      .filter((item) => item.title)
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          {stageTitle(item)}
                        </option>
                      ))}
                  </select>
                </label>
              }
            />
            <PanelBody>
              {board.isPending ? (
                <LoadingState />
              ) : board.error ? (
                <ErrorState error={board.error} onRetry={() => void board.refetch()} />
              ) : null}
              {board.data?.final ? <strong>{text('fish.rankFinal')}</strong> : null}
              {board.data && !board.data.rows.length ? <p>{text('fish.noRanking')}</p> : null}
              <ol className="fatfish-board">
                {board.data?.rows.map((row) => (
                  <li key={`${row.rank}-${row.achieved_at_ms}-${row.score_units}`}>
                    <span>#{row.rank}</span>
                    <PublicGameIdentity
                      identity={{
                        kind: row.identity.kind === 'public' ? 'public' : 'anonymous',
                        displayName: row.identity.display_name ?? '',
                        avatarURL: row.identity.avatar_url ?? null,
                      }}
                      anonymousLabel={text('common.anonymousPlayer')}
                      isMe={row.is_me}
                      meLabel={text('common.me')}
                    />
                    <strong>{formatScoreUnits(row.score_units)}</strong>
                  </li>
                ))}
              </ol>
              {(boardPage > 1 ||
                Boolean(board.data && boardPage * board.data.page_size < board.data.total)) && (
                <SimplePager
                  page={boardPage}
                  hasMore={Boolean(
                    board.data && boardPage * board.data.page_size < board.data.total,
                  )}
                  onPrev={() => setBoardPage(boardPage - 1)}
                  onNext={() => setBoardPage(boardPage + 1)}
                  labels={{ previous: text('common.previous'), next: text('common.next') }}
                />
              )}
            </PanelBody>
          </Panel>
        </div>
      ) : null}
      <Panel>
        <PanelHead title={text('common.challengeHistory')} />
        <PanelBody>
          {history.isPending ? (
            <LoadingState />
          ) : history.error ? (
            <ErrorState error={history.error} onRetry={() => void history.refetch()} />
          ) : null}
          {history.data && history.data.items.length === 0 && historyPage === 1 ? (
            <EmptyState
              title={text('common.noChallengeHistoryTitle')}
              body={text('common.noChallengeHistoryBody')}
            />
          ) : null}
          {history.data && history.data.items.length > 0 ? (
            <ol className="fatfish-history">
              {history.data.items.map((item) => {
                const timestamp = item.end_at_ms ?? item.start_at_ms ?? item.prepared_at_ms;
                const namedPeriod = item.period_id
                  ? activePeriodNames.get(item.period_id)
                  : undefined;
                const stage =
                  item.period_id === periodID && item.node_id
                    ? visibleStages.get(item.node_id)
                    : undefined;
                return (
                  <li key={item.id}>
                    <div className="fatfish-history__heading">
                      <strong>{t(challengeStateKeys[item.state])}</strong>
                      {typeof timestamp === 'number' ? (
                        <time dateTime={new Date(timestamp).toISOString()}>
                          {formatTime(timestamp / 1000)}
                        </time>
                      ) : null}
                    </div>
                    {stage ? (
                      <button
                        type="button"
                        className="nb-btn nb-btn--secondary"
                        onClick={() => openStage(stage.id)}
                      >
                        {text('fish.challengeStage', { name: stageTitle(stage) ?? '' })}
                      </button>
                    ) : namedPeriod && item.period_id ? (
                      <Link to={'?period=' + encodeURIComponent(item.period_id)}>
                        {namedPeriod}
                      </Link>
                    ) : null}
                    {item.result &&
                    (item.state === 'settled_pass' || item.state === 'settled_fail') ? (
                      <span>
                        {item.result.stars}★ · {formatScoreUnits(item.result.score_units)}
                      </span>
                    ) : null}
                    <span>
                      {item.start_at_ms == null && !item.result ? (
                        text('fish.notPaid')
                      ) : (
                        <>
                          {text(item.result ? 'common.ticket' : 'fish.listedTicket')}:{' '}
                          <GameMoney value={item.result?.ticket_charge ?? item.ticket_price} />
                        </>
                      )}
                      {item.result ? (
                        <>
                          {' · '}
                          {text('common.refund')}: <GameMoney value={item.result.ticket_refund} />
                          {' · '}
                          {text('common.rewards')}: <GameMoney value={item.result.rewards} />
                        </>
                      ) : null}
                    </span>
                    <Fold
                      plain
                      className="fatfish-history__reference"
                      title={t('user.fatFish.recordReference')}
                    >
                      <CopyValue value={item.id} label={t('user.fatFish.recordReference')} />
                    </Fold>
                  </li>
                );
              })}
            </ol>
          ) : null}
          {(historyPage > 1 || Boolean(history.data?.has_more)) && (
            <SimplePager
              page={historyPage}
              hasMore={Boolean(history.data?.has_more)}
              onPrev={() => setHistoryPage(historyPage - 1)}
              onNext={() => setHistoryPage(historyPage + 1)}
              labels={{ previous: text('common.previous'), next: text('common.next') }}
            />
          )}
        </PanelBody>
      </Panel>
    </div>
  );
}
export function FatFishActivityPage() {
  const account = useUserSession().data?.user.id ?? '';
  return (
    <UserPageGate>
      <Content key={account} account={account} />
    </UserPageGate>
  );
}
