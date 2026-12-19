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
import { useActivityText } from '@shared/limitedactivities/copy';
import { FatFishCanvas, FatFishPlayer } from '@shared/fatfish/FatFishPlayer';
import {
  fatFishApi,
  formatScoreUnits,
  userChallengeTransport,
  type FatFishChallenge,
  type FatFishConditionHint,
  type FatFishNode,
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
function Condition({ hint }: { hint?: FatFishConditionHint }) {
  const text = useActivityText();
  if (!hint) return null;
  if (hint.kind === 'hidden') return <span>{text('common.completeAHiddenPrerequisite')}</span>;
  const conditionText =
    hint.kind === 'none'
      ? text('common.noPrerequisite')
      : hint.kind === 'passed'
        ? text('common.passNode')
        : hint.kind === 'stars'
          ? text('common.reachStars')
          : hint.kind === 'all'
            ? text('common.meetAll')
            : text('common.meetAny');
  return (
    <div className={hint.met ? 'fatfish-condition--met' : ''}>
      {conditionText}
      {hint.node_id ? ` ${hint.node_id}` : ''}
      {hint.min ? ` ${hint.min}★` : ''}
      {hint.children?.length ? (
        <ul>
          {hint.children.map((child, index) => (
            <li key={index}>
              <Condition hint={child} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
function nodeLabel(node: FatFishNode, text: ReturnType<typeof useActivityText>): string {
  return node.hidden && !node.title
    ? text('common.hiddenNode')
    : (node.title ?? text('common.node'));
}
function canEnter(period: FatFishPeriod): boolean {
  const now = Date.now();
  return (
    period.state === 'open' &&
    !period.paused &&
    now >= period.starts_at * 1000 &&
    now < period.ends_at * 1000
  );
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
  const [mapZoom, setMapZoom] = useState(1);
  const [controller, setController] = useState<FatFishSessionController | null>(null);
  const [receipt, setReceipt] = useState<FatFishChallenge | null>(null);
  const mounted = useRef(true);
  const controllerRef = useRef<FatFishSessionController | null>(null);
  const attemptedRecovery = useRef('');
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
    enabled: !!account,
  });
  const period = useQuery({
    queryKey: [...keys, 'period', periodID],
    queryFn: () => fatFishApi.period(periodID),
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
    enabled: !!account,
    refetchInterval: (query) =>
      controller?.snapshot().challenge?.id ===
      (query.state.data as FatFishChallenge | null | undefined)?.id
        ? false
        : 5000,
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
    if (!recoveryDescriptor || controllerRef.current) return;
    const [id, period, nodeID, revision] = recoveryDescriptor.split('|');
    if (attemptedRecovery.current === id) return;
    attemptedRecovery.current = id;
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
        if (live) setNotice(textRef.current('common.thisTabCannotResumeTheChallengeYou'));
      });
    return () => {
      live = false;
      // A terminal receipt remains open until its owner dismisses it.
      if (controllerRef.current !== session || session.snapshot().phase !== 'terminal') {
        session.dispose();
        if (controllerRef.current === session) controllerRef.current = null;
      }
      attemptedRecovery.current = '';
    };
  }, [recoveryDescriptor, account, receipt]);
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: root }),
      client.invalidateQueries({ queryKey: creditHistoryKeys.account(account) }),
    ]);
  };
  const doUnlock = async () => {
    const target = node.data;
    if (!target?.revision || !target.amounts || working) return;
    if (
      !(await confirm(
        text('common.unlockForGeneralCredits', { unlock_cost: target.amounts.unlock_cost }),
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
      if ((await fatFishApi.node(periodID, target.id).catch(() => null))?.progress.unlocked)
        unlockKey.current = null;
      else setError(failure);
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
      setNotice(text('common.readyConfirmTheTicketChargeToStart'));
    } catch (failure) {
      session?.dispose();
      setError(failure);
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
        text('common.startingChargesGeneralCreditsPreparationIsFree', {
          ticket_price: challenge.ticket_price,
        }),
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
        text('common.abandonThisChallengeAChargedTicketIs'),
        text('common.abandonChallenge'),
        true,
      ))
    )
      return;
    setWorking(true);
    setError(null);
    try {
      await userChallengeTransport('', '', '').abandon?.(challenge.id, '', freshKey());
      await refresh();
    } catch (failure) {
      setError(failure);
    } finally {
      setWorking(false);
    }
  };
  const nodes = period.data?.nodes ?? [];
  const minX = Math.min(0, ...nodes.map((item) => item.map_x)),
    maxX = Math.max(1, ...nodes.map((item) => item.map_x));
  const minY = Math.min(0, ...nodes.map((item) => item.map_y)),
    maxY = Math.max(1, ...nodes.map((item) => item.map_y));
  const position = (item: FatFishNode) => ({
    x: 8 + ((item.map_x - minX) / (maxX - minX)) * 84,
    y: 10 + ((item.map_y - minY) / (maxY - minY)) * 78,
  });
  const visibleByID = new Map(nodes.filter((item) => !!item.title).map((item) => [item.id, item]));
  const edges: {
    from: FatFishNode;
    to: FatFishNode;
  }[] = [];
  for (const item of nodes) {
    if (!item.title) continue;
    const hint =
      item.id === nodeID ? (node.data?.condition_hint ?? item.condition_hint) : item.condition_hint;
    const visit = (condition?: FatFishConditionHint) => {
      if (!condition) return;
      if (condition.node_id) {
        const from = visibleByID.get(condition.node_id);
        if (from && !edges.some((edge) => edge.from.id === from.id && edge.to.id === item.id))
          edges.push({ from, to: item });
      }
      condition.children?.forEach(visit);
    };
    visit(hint);
  }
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
                title: target?.title,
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
              <p>{text('common.thisTabCannotContinuePlayingWaitFor')}</p>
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
                    setBoardNode('');
                    setBoardPage(1);
                  }}
                >
                  <strong>{item.title}</strong>
                  <span>
                    {item.state === 'open' && !item.paused
                      ? text('common.open2')
                      : text('common.endedOrPaused')}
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
                {period.data.paused ? (
                  <Note tone="warn">{text('common.newChallengesArePaused')}</Note>
                ) : null}
                <div className={nodeID ? 'fatfish-stage-grid' : 'nb-stack'}>
                  <div className="nb-stack">
                    <div className="fatfish-map-controls">
                      <span>
                        {text('common.mapZoom')}: {Math.round(mapZoom * 100)}%
                      </span>
                      <button
                        type="button"
                        disabled={mapZoom <= 1}
                        onClick={() => setMapZoom(Math.max(1, mapZoom - 0.5))}
                      >
                        {text('common.zoomOut')}
                      </button>
                      <button
                        type="button"
                        disabled={mapZoom >= 3}
                        onClick={() => setMapZoom(Math.min(3, mapZoom + 0.5))}
                      >
                        {text('common.zoomIn')}
                      </button>
                    </div>
                    <div className="fatfish-map-viewport">
                      <div
                        className="fatfish-map"
                        aria-label={text('common.nodeMap')}
                        style={{ width: `${40 * mapZoom}rem`, height: `${17 * mapZoom}rem` }}
                      >
                        <svg
                          className="fatfish-map__edges"
                          viewBox="0 0 100 100"
                          preserveAspectRatio="none"
                          aria-hidden="true"
                        >
                          {edges.map((edge) => {
                            const from = position(edge.from),
                              to = position(edge.to);
                            return (
                              <line
                                key={`${edge.from.id}:${edge.to.id}`}
                                x1={from.x}
                                y1={from.y}
                                x2={to.x}
                                y2={to.y}
                              />
                            );
                          })}
                        </svg>
                        {nodes.map((item) => {
                          const point = position(item);
                          return (
                            <button
                              key={item.id}
                              type="button"
                              className={item.id === nodeID ? 'is-selected' : ''}
                              style={{ left: `${point.x}%`, top: `${point.y}%` }}
                              title={nodeLabel(item, text)}
                              onClick={() => setParams({ period: periodID, node: item.id })}
                              aria-label={nodeLabel(item, text)}
                            >
                              {item.progress.best_stars
                                ? `${item.progress.best_stars}★`
                                : item.order + 1}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <ol className="fatfish-node-list">
                      {nodes.map((item) => (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => setParams({ period: periodID, node: item.id })}
                          >
                            {nodeLabel(item, text)}
                          </button>
                          <span>
                            {item.progress.unlocked
                              ? text('common.unlocked')
                              : item.eligible
                                ? text('common.eligible')
                                : text('common.locked')}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                  {nodeID && node.data ? (
                    <div className="fatfish-node-detail">
                      <h3>{nodeLabel(node.data, text)}</h3>
                      {node.data.description ? <p>{node.data.description}</p> : null}
                      {node.data.condition_hint ? (
                        <div className="fatfish-condition">
                          <Condition hint={node.data.condition_hint} />
                        </div>
                      ) : null}
                      {node.data.amounts ? (
                        <dl className="fatfish-facts">
                          <dt>{text('common.unlockCost')}</dt>
                          <dd>{node.data.amounts.unlock_cost}</dd>
                          <dt>{text('common.ticketPerChallenge')}</dt>
                          <dd>{node.data.amounts.ticket_price}</dd>
                          <dt>{text('common.firstClearReward')}</dt>
                          <dd>{node.data.amounts.first_clear_reward}</dd>
                          <dt>{text('common.starRewards')}</dt>
                          <dd>{node.data.amounts.star_rewards.join(' / ')}</dd>
                        </dl>
                      ) : null}
                      {node.data.level ? (
                        <>
                          <h4>{text('common.initialLayout')}</h4>
                          <FatFishCanvas level={node.data.level} />
                        </>
                      ) : null}
                      <p>
                        {text('common.personalBest')}:{' '}
                        {formatScoreUnits(node.data.progress.best_score_units)} ·{' '}
                        {node.data.progress.best_stars}★
                      </p>
                      {!active &&
                      period.data &&
                      canEnter(period.data) &&
                      node.data.eligible &&
                      !node.data.progress.unlocked &&
                      node.data.revision ? (
                        <button
                          type="button"
                          className="nb-btn nb-btn--primary"
                          disabled={working}
                          onClick={() => void doUnlock()}
                        >
                          {text('common.unlockNode')}
                        </button>
                      ) : null}
                      {!active &&
                      period.data &&
                      canEnter(period.data) &&
                      node.data.progress.unlocked ? (
                        <button
                          type="button"
                          className="nb-btn nb-btn--primary"
                          disabled={working || !!playSupportError}
                          onClick={() => void doPrepare()}
                        >
                          {text('common.prepareChallengeFree')}
                        </button>
                      ) : null}
                      {playSupportError ? (
                        <p role="status">
                          {text('common.thisBrowserCannotSafelySaveAndExclusively')}
                        </p>
                      ) : null}
                    </div>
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
                          {item.title}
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
                    {item.result ? (
                      <span>
                        {item.result.stars}★ · {formatScoreUnits(item.result.score_units)}
                      </span>
                    ) : null}
                    <span>
                      {text('common.ticket')}:{' '}
                      <GameMoney value={item.result?.ticket_charge ?? item.ticket_price} />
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
