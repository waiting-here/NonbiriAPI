import { watchGameMedia } from '../common/media';
import { useRankingDestination } from '../common/rankingNavigation';
import { Tabs } from '@shared/components/ui/Tabs';
import { CreditNumber } from '@shared/components/CreditNumber';
import { CreditText } from '@shared/components/CreditText';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { ApiError } from '@shared/query/http';
import { Fold } from '@shared/components/ui/Fold';
import { GameActionBar } from '../common/GameActionBar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useOptionalToast } from '@shared/components/Toast';
import { spendableGameCredits } from '../common/spendable';
import { Card, ErrorState, LoadingState } from '@shared/components/States';
import { useUserSession } from '../../data';
import { useGameCopy } from '../copy';
import { useGameSound } from '../common/useGameSound';
import { GameHeader } from '../common/GameHeader';
import { GameWallets } from '../common/GameWallets';
import { useGameSettlement } from '../common/useGameSettlement';
import { GameMoney } from '../common/GameMoney';
import { PublicGameIdentity } from '../common/PublicGameIdentity';
import { GamePayment } from '../common/GamePayment';
import { RandomnessProof } from '../common/RandomnessProof';
import { GameRulesDialog, type GameRulesSection } from '../common/GameRulesDialog';
import {
  createIdempotencyKey,
  isConflict,
  isMaintenance,
  isResponseUnknown,
  isServiceStopped,
} from '../common/request';
import { creditsToMilli, formatCredits, multiplyCredits } from '../common/strict';
import { BAITS, type Bait } from '../common/types';
import { gameKeys, useGamesSnapshot } from '../common/snapshot';
import { FishingArtwork } from './FishingArtwork';
import { junkArtwork } from './artRegistry';
import blueFatFish from '@shared/assets/game-fishing/blue-fat-fish.png';
import milkCrab from '@shared/assets/game-fishing/milk-crab.png';
import fishingScene from '@shared/assets/game-heroes/fishing.webp';
import { GamePrivacyLink } from '../common/GamePrivacyControl';
import { Leaderboard as NetProfitLeaderboard } from '../ranking/Leaderboard';
import { LeaderboardTabs } from '../ranking/LeaderboardTabs';
import {
  acknowledgeFishing,
  fishingKeys,
  isFishingResult,
  recoverFishing,
  startFishing,
  useFishingLeaderboard,
  useFishingState,
} from './api';
import { FISHING_REVEAL_MS, fishingPresentationPhase, nextRevealCount } from './stateMachine';
import { fishingRevealCue } from './feedback';
import type {
  FishingBatchResult,
  FishingRake,
  FishingLeaderboard,
  FishingLeaderboard as Leaderboard,
  FishingLeaderboardBoard,
  FishingSingleRow,
  FishingStartIntent,
  FishingStartResult,
  FishingState,
  FishingTotalRow,
  FishingPondReceipt,
} from './types';
import { fishingItemName } from './text';
import {
  FishingGiftSource,
  FishingPondBoard,
  FishingPondDisclosure,
  FishingPondBatchReturn,
  FishingPondReturn,
} from './PondInteraction';
import './fishing.css';

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(media.matches);
    update();
    return watchGameMedia(media, update);
  }, []);
  return reduced;
}

type LeaderboardQuery = {
  readonly data?: FishingLeaderboard;
  readonly error: unknown;
  readonly isPending: boolean;
  readonly isFetching: boolean;
  readonly refetch: () => unknown;
};

function BlueFatFishImage({
  label,
  className,
  milk = false,
}: {
  readonly label: string;
  readonly className?: string;
  readonly milk?: boolean;
}) {
  return (
    <img
      className={className ?? 'fishing-blue-fat-fish'}
      src={milk ? milkCrab : blueFatFish}
      alt={label}
      decoding="async"
    />
  );
}

type Presentation = {
  readonly blueFatFishLengthCM: string | null;
  readonly milkCrabLengthCM: string | null;
};
function presentation(value: Presentation) {
  return value.milkCrabLengthCM !== null
    ? ('fishing.milkCrab' as const)
    : value.blueFatFishLengthCM !== null
      ? ('fishing.blueFatFish' as const)
      : null;
}

function outcomeDisplayLength(outcome: FishingBatchResult['outcomes'][number]): string | null {
  if (outcome.milkCrabLengthCM !== null) return outcome.milkCrabLengthCM;
  if (outcome.blueFatFishLengthCM !== null) return outcome.blueFatFishLengthCM;
  return outcome.sizeCM > 0 ? String(outcome.sizeCM) : null;
}

function OutcomeName({
  outcome,
  language,
}: {
  readonly outcome: FishingBatchResult['outcomes'][number];
  readonly language: string;
}) {
  const { text } = useGameCopy();
  const species = fishingItemName(outcome.speciesKey, language);
  const special = presentation(outcome);
  if (special === null) return <strong>{species}</strong>;
  return (
    <>
      <strong>{text(special)}</strong>
      <span>
        {' · '}
        {text('fishing.blueFatFish.original', { species })}
      </span>
    </>
  );
}

function FishingRules({
  open,
  onClose,
  chanceBPS,
  milkChanceBPS,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly chanceBPS?: number;
  readonly milkChanceBPS?: number;
}) {
  const { text } = useGameCopy();
  const sections: readonly GameRulesSection[] = (
    ['choose', 'batch', 'result', 'pond', 'recovery', 'scores', 'start'] as const
  ).map((section) => ({
    title: text(`fishing.rules.${section}Title`),
    paragraphs: [
      text(`fishing.rules.${section}Body`, {
        chance: chanceBPS === undefined ? '—' : `${chanceBPS / 100}%`,
        milkChance: milkChanceBPS === undefined ? '—' : `${milkChanceBPS / 100}%`,
      }),
    ],
  }));
  return (
    <GameRulesDialog
      open={open}
      title={text('fishing.rules.title')}
      closeLabel={text('common.closeRules')}
      sections={sections}
      onClose={onClose}
    />
  );
}

function BaitEmblem({ bait }: { readonly bait: Bait }) {
  if (bait === 'worm') {
    return (
      <svg className="fishing-bait-icon" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
        <circle cx="16" cy="16" r="14" className="fishing-bait-icon__plate" />
        <path
          className="fishing-bait-icon__stroke"
          d="M9 21c0-5 5-5 6-9s5-5 8-2c2 2 1 6-2 7-4 1-5 5-9 5-2 0-3-0.5-3-1Z"
        />
        <circle cx="22" cy="10" r="2" className="fishing-bait-icon__spark" />
      </svg>
    );
  }
  if (bait === 'lure') {
    return (
      <svg className="fishing-bait-icon" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
        <circle cx="16" cy="16" r="14" className="fishing-bait-icon__plate" />
        <path className="fishing-bait-icon__body" d="M8 17c4-5 11-6 16-2-4 5-11 6-16 2Z" />
        <path
          className="fishing-bait-icon__stroke"
          d="m8 17-3-3v6l3-3Zm16-2c2 0 3 2 2 4-1 1.5-2.8 1.5-3.5 0"
        />
        <circle cx="20" cy="15.5" r="1.4" className="fishing-bait-icon__spark" />
      </svg>
    );
  }
  return (
    <svg className="fishing-bait-icon" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <circle cx="16" cy="16" r="14" className="fishing-bait-icon__plate" />
      <path
        className="fishing-bait-icon__body"
        d="m16 6 3.2 6.6L26 14l-5 4.6 1.3 6.8L16 22l-6.3 3.4L11 18.6 6 14l6.8-1.4L16 6Z"
      />
      <circle cx="16" cy="16" r="2.4" className="fishing-bait-icon__spark" />
    </svg>
  );
}

function StagePhaseGlyph({ phase }: { readonly phase: string }) {
  return (
    <svg className="fishing-stage__phase-icon" viewBox="0 0 16 16" aria-hidden="true">
      {phase === 'bite' ? (
        <path
          d="M8 2.2 9.6 6l4.1.4-3.1 2.7.9 4-3.5-2.1-3.5 2.1.9-4L2.3 6.4 6.4 6 8 2.2Z"
          fill="currentColor"
        />
      ) : phase === 'result' ? (
        <path
          d="M8 1.5 9.8 6.2 14.5 8 9.8 9.8 8 14.5 6.2 9.8 1.5 8l4.7-1.8L8 1.5Z"
          fill="currentColor"
        />
      ) : (
        <>
          <circle cx="8" cy="8" r="3" fill="currentColor" />
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </>
      )}
    </svg>
  );
}

function FishingStage({
  phase,
  level4,
  catchResult,
}: {
  readonly phase: string;
  readonly level4: boolean;
  readonly catchResult: FishingBatchResult | null;
}) {
  const { text, language } = useGameCopy();
  const rarity = ['junk', 'small', 'regular', 'big', 'giant', 'treasure', 'legend'];
  const priority = (outcome: FishingBatchResult['outcomes'][number]) =>
    rarity.indexOf(outcome.tier) + (presentation(outcome) === null ? 0 : 1);
  const highlight = catchResult?.outcomes.reduce((best, outcome) =>
    priority(outcome) > priority(best) ? outcome : best,
  );
  return (
    <div
      className={`fishing-stage${level4 ? ' fishing-stage--l4' : ''}${highlight ? ` fishing-stage--tier-${highlight.tier}` : ''}`}
      data-phase={phase}
    >
      <svg
        className="fishing-stage__scene"
        viewBox="0 0 960 480"
        role="img"
        aria-label={text(`fishing.stage.${phase}` as Parameters<typeof text>[0])}
      >
        <image href={fishingScene} width="960" height="480" />
        <g className="fishing-stage__fx" aria-hidden="true">
          <g className="fishing-stage__sunbeams">
            <polygon points="140,0 290,0 470,480 280,480" />
            <polygon points="360,0 470,0 660,480 510,480" />
            <polygon points="620,0 710,0 880,480 760,480" />
          </g>
          <g className="fishing-stage__caustics">
            <path d="M500 346q26-6 52 0t52 0" />
            <path d="M410 412q72-14 144 0t144 0" />
            <path d="M420 442q48-10 96 0t96 0 96 0" />
          </g>
          <g className="fishing-stage__shadows">
            <g className="fishing-stage__shadow fishing-stage__shadow--a">
              <ellipse cx="472" cy="404" rx="22" ry="6.5" />
              <polygon points="448,404 436,397 438,411" />
            </g>
            <g className="fishing-stage__shadow fishing-stage__shadow--b">
              <ellipse cx="678" cy="428" rx="17" ry="5" />
              <polygon points="696,428 706,422 704,434" />
            </g>
          </g>
          <g className="fishing-stage__ripples">
            <ellipse
              className="fishing-stage__ripple fishing-stage__ripple--1"
              cx="598"
              cy="395"
              rx="26"
              ry="6.5"
            />
            <ellipse
              className="fishing-stage__ripple fishing-stage__ripple--2"
              cx="598"
              cy="395"
              rx="52"
              ry="12"
            />
            <ellipse
              className="fishing-stage__ripple fishing-stage__ripple--3"
              cx="598"
              cy="395"
              rx="82"
              ry="18"
            />
          </g>
          <g className="fishing-stage__tension" transform="translate(598 395) scale(1 0.28)">
            <circle className="fishing-stage__tension-track" r="44" />
            <circle className="fishing-stage__tension-ring" r="44" />
          </g>
          <g className="fishing-stage__splash" transform="translate(598 395)">
            <path d="M-14 -4q-8-16-18-20" />
            <path d="M14 -4q8-16 18-20" />
            <path d="M-5 -8q-3-20-7-28" />
            <path d="M5 -8q3-20 7-28" />
            <circle cx="-22" cy="-28" r="2.5" />
            <circle cx="22" cy="-28" r="2.5" />
          </g>
        </g>
      </svg>
      {highlight ? (
        <div
          className={`fishing-catch-celebration fishing-rarity--${highlight.tier}`}
          key={`${catchResult?.batchID}:${highlight.ordinal}`}
        >
          <div className="fishing-catch-halo" aria-hidden="true" />
          <div className="fishing-catch-ring" aria-hidden="true" />
          <div className="fishing-catch-sparks" aria-hidden="true">
            {Array.from({ length: 8 }, (_, index) => (
              <i
                key={index}
                style={{ '--spark-angle': `${index * 45}deg` } as React.CSSProperties}
              />
            ))}
          </div>
          {presentation(highlight) !== null ? (
            <BlueFatFishImage
              label={text(presentation(highlight)!)}
              milk={highlight.milkCrabLengthCM !== null}
              className="fishing-blue-fat-fish"
            />
          ) : (
            <FishingArtwork
              itemKey={highlight.speciesKey}
              label={fishingItemName(highlight.speciesKey, language)}
            />
          )}
        </div>
      ) : null}
      <strong className="fishing-stage__label" role="status">
        <StagePhaseGlyph phase={phase} />
        <span>{text(`fishing.stage.${phase}` as Parameters<typeof text>[0])}</span>
      </strong>
    </div>
  );
}

function RakeDetails({ gross, rake }: { readonly gross: string; readonly rake: FishingRake }) {
  const { text } = useGameCopy();
  return (
    <Fold className="fishing-rake-details" title={text('fishing.rake.details')}>
      <dl>
        <div>
          <dt>{text('fishing.rake.gross')}</dt>
          <dd>
            <GameMoney value={gross} wrapThousands />
          </dd>
        </div>
        {(['platform', 'welfare', 'thursday'] as const).map((kind) => (
          <div key={kind}>
            <dt>{text(`fishing.rake.${kind}`)}</dt>
            <dd>
              <GameMoney value={rake[kind]} wrapThousands />
            </dd>
          </div>
        ))}
      </dl>
    </Fold>
  );
}

function ResultPanel({
  result,
  revealed,
  hasMore,
  ackState,
  onRetryACK,
  resultRef,
  isPublic,
  onPondReceipts,
  pondBusy,
  onPondSending,
}: {
  readonly isPublic: boolean;
  readonly onPondReceipts: (receipts: readonly FishingPondReceipt[]) => void;
  readonly pondBusy: boolean;
  readonly onPondSending: (sending: boolean) => void;
  readonly result: FishingBatchResult;
  readonly revealed: number;
  readonly hasMore: boolean;
  readonly ackState: 'idle' | 'sending' | 'failed' | 'viewed';
  readonly onRetryACK: () => void;
  readonly resultRef: React.RefObject<HTMLElement | null>;
}) {
  const { language, text } = useGameCopy();
  return (
    <Card className="fishing-result">
      <section ref={resultRef} aria-live="polite" data-batch-id={result.batchID}>
        <div className="fishing-section-heading">
          <div>
            <p className="eyebrow">{text('fishing.result.title')}</p>
            <h2>{text('fishing.result.total')}</h2>
          </div>
          <span className="fishing-reveal-counter">
            {revealed} / {result.outcomes.length}
          </span>
        </div>
        <FishingPondDisclosure outcomes={result.outcomes.slice(0, revealed)} isPublic={isPublic} />
        {revealed === result.outcomes.length ? (
          <FishingPondBatchReturn
            key={result.batchID}
            batchID={result.batchID}
            outcomes={result.outcomes}
            isPublic={isPublic}
            busy={pondBusy}
            onSending={onPondSending}
            onReceipts={onPondReceipts}
          />
        ) : null}
        <div className="fishing-outcomes" role="list" aria-label={text('fishing.result.title')}>
          {result.outcomes.slice(0, revealed).map((outcome) => (
            <article
              className={`fishing-outcome fishing-outcome--${outcome.tier} fishing-rarity--${outcome.tier}`}
              data-blue-fat-fish={outcome.blueFatFishLengthCM !== null ? 'true' : undefined}
              data-milk-crab={outcome.milkCrabLengthCM !== null ? 'true' : undefined}
              key={`${result.batchID}:${outcome.ordinal}`}
              role="listitem"
              data-ordinal={outcome.ordinal}
            >
              {presentation(outcome) !== null ? (
                <div className="fishing-outcome__media">
                  <BlueFatFishImage
                    label={text(presentation(outcome)!)}
                    milk={outcome.milkCrabLengthCM !== null}
                  />
                </div>
              ) : (
                <div className="fishing-outcome__media">
                  <FishingArtwork
                    itemKey={outcome.speciesKey}
                    label={fishingItemName(outcome.speciesKey, language)}
                    showLabel={false}
                  />
                </div>
              )}
              <div className="fishing-outcome__meta">
                <span className="fishing-rarity-label">
                  {text(`fishing.tier.${outcome.tier}` as Parameters<typeof text>[0])}
                </span>
                <OutcomeName outcome={outcome} language={language} />
                <span className="fishing-outcome__size">
                  {outcomeDisplayLength(outcome) !== null
                    ? text('fishing.size', { size: outcomeDisplayLength(outcome)! })
                    : text(`fishing.tier.${outcome.tier}`)}
                </span>
              </div>
              <FishingGiftSource outcome={outcome} />
              <div className="fishing-outcome__payout">
                <span>
                  <CreditText
                    wrapThousands
                    i18nKey="user.games.copy.fishing.reward"
                    amounts={{ amount: formatCredits(outcome.netReward) }}
                  />
                </span>
                {outcome.pond?.returnState !== 'gift' ? (
                  <RakeDetails gross={outcome.reward} rake={outcome.rake} />
                ) : null}
              </div>
              <FishingPondReturn
                batchID={result.batchID}
                outcome={outcome}
                isPublic={isPublic}
                busy={pondBusy}
                onSending={onPondSending}
                onReceipt={(receipt) => onPondReceipts([receipt])}
              />
            </article>
          ))}
        </div>
        {revealed === result.outcomes.length ? (
          <dl className="fishing-totals">
            {(
              [
                ['entry', result.entryTotal],
                ['payout', result.netPayoutTotal],
                ['balance', result.balance],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt>{text(`fishing.result.${label}`)}</dt>
                <dd>
                  {label === 'entry' ? (
                    <GamePayment payment={result.payment} />
                  ) : label === 'balance' ? (
                    <GameWallets wallets={result} />
                  ) : (
                    <GameMoney value={value} wrapThousands />
                  )}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        {revealed === result.outcomes.length ? (
          <RakeDetails gross={result.payoutTotal} rake={result.rake} />
        ) : null}
        {hasMore && revealed === result.outcomes.length ? (
          <p className="game-inline-notice">{text('fishing.result.more')}</p>
        ) : null}
        {ackState === 'sending' ? <p role="status">{text('fishing.result.ackWaiting')}</p> : null}
        {ackState === 'failed' ? (
          <div className="game-inline-notice game-inline-notice--warning" role="alert">
            <p>{text('fishing.result.ackFailed')}</p>
            <button type="button" className="nb-btn nb-btn--secondary" onClick={onRetryACK}>
              {text('fishing.result.ackRetry')}
            </button>
          </div>
        ) : null}
      </section>
    </Card>
  );
}

function LeaderboardCard({
  board,
  query,
}: {
  readonly board: FishingLeaderboardBoard;
  readonly query: LeaderboardQuery;
}) {
  const { language, text } = useGameCopy();
  const isSingleBoard = board !== 'total';
  const titleKey =
    board === 'recent_single'
      ? 'fishing.leaderboard.recentSingle'
      : board === 'single'
        ? 'fishing.leaderboard.single'
        : 'fishing.leaderboard.total';
  const helpKey =
    board === 'recent_single'
      ? 'fishing.leaderboard.helpRecentSingle'
      : board === 'single'
        ? 'fishing.leaderboard.helpSingle'
        : 'fishing.leaderboard.helpTotal';
  if (query.isPending)
    return (
      <Card className="fishing-board">
        <LoadingState label={text('common.loading')} />
      </Card>
    );
  if (query.error) {
    return (
      <Card className="fishing-board">
        {isServiceStopped(query.error) ? (
          <p className="game-inline-notice game-inline-notice--warning">
            {text('common.serviceStopped')}
          </p>
        ) : (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        )}
      </Card>
    );
  }
  const data = query.data as Leaderboard | undefined;
  const rows = data?.entries ?? [];
  const missingMe = data?.me && !rows.some((row) => row.isMe) ? [data.me] : [];
  return (
    <Card className="fishing-board">
      <div className="fishing-board__heading">
        <h2>{text(titleKey)}</h2>
        <button
          type="button"
          className="nb-btn nb-btn--secondary nb-btn--sm fishing-board__refresh"
          aria-label={text('fishing.leaderboard.refresh')}
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          {text(
            query.isFetching ? 'fishing.leaderboard.refreshing' : 'fishing.leaderboard.refresh',
          )}
        </button>
      </div>
      <p>{text(helpKey)}</p>
      {rows.length === 0 && missingMe.length === 0 ? (
        <p className="nb-small nb-muted">{text('fishing.leaderboard.empty')}</p>
      ) : (
        <div className="fishing-table-wrap nb-table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>{text('fishing.leaderboard.angler')}</th>
                <th>
                  {text(isSingleBoard ? 'fishing.leaderboard.catch' : 'fishing.leaderboard.score')}
                </th>
              </tr>
            </thead>
            <tbody>
              {[...rows, ...missingMe].map((row) => {
                const zeroJunk =
                  isSingleBoard &&
                  (row as FishingSingleRow).sizeCM === 0 &&
                  junkArtwork.some((art) => art.key === (row as FishingSingleRow).speciesKey);
                const score = zeroJunk ? (
                  text('fishing.pond.zeroCatch')
                ) : isSingleBoard ? (
                  <span className="fishing-board__catch">
                    {presentation(row as FishingSingleRow) !== null ? (
                      <BlueFatFishImage
                        label={text(presentation(row as FishingSingleRow)!)}
                        milk={(row as FishingSingleRow).milkCrabLengthCM !== null}
                        className="fishing-blue-fat-fish fishing-blue-fat-fish--board"
                      />
                    ) : null}
                    <span>
                      {presentation(row as FishingSingleRow) !== null
                        ? text(presentation(row as FishingSingleRow)!)
                        : fishingItemName((row as FishingSingleRow).speciesKey, language)}
                      {presentation(row as FishingSingleRow) !== null ? (
                        <>
                          {' · '}
                          {fishingItemName((row as FishingSingleRow).speciesKey, language)}
                        </>
                      ) : null}
                      {' · '}
                      {text('fishing.size', {
                        size:
                          (row as FishingSingleRow).milkCrabLengthCM ??
                          (row as FishingSingleRow).blueFatFishLengthCM ??
                          String((row as FishingSingleRow).sizeCM),
                      })}
                    </span>
                  </span>
                ) : (
                  <>
                    <CreditNumber
                      value={formatCredits((row as FishingTotalRow).totalCredits)}
                      wrapThousands
                    />{' '}
                    {text('common.credits')}
                  </>
                );
                return (
                  <tr
                    key={`${row.rank}-${row.isMe ? 'me' : 'row'}`}
                    className={row.isMe ? 'is-me' : undefined}
                  >
                    <td>{row.rank}</td>
                    <td>
                      <PublicGameIdentity
                        identity={row.identity}
                        anonymousLabel={text('fishing.leaderboard.anonymous')}
                        isMe={row.isMe}
                        meLabel={text('fishing.leaderboard.me')}
                      />
                    </td>
                    <td>{score}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function FishingSingleBoards() {
  const { text } = useGameCopy();
  const [board, setBoard] = useState<'single' | 'recent_single'>('recent_single');
  const historical = useFishingLeaderboard('single', board === 'single');
  const recent = useFishingLeaderboard('recent_single', board === 'recent_single');
  const selected = board === 'single' ? historical : recent;
  return (
    <div className="fishing-board-switch">
      <Tabs
        className="nb-tabs nb-tabs--wrap"
        label={text('fishing.leaderboard.single')}
        value={board}
        onChange={setBoard}
        tabs={(['recent_single', 'single'] as const).map((value) => ({
          value,
          id: 'fishing-tab-' + value,
          panelId: 'fishing-length-board',
          label: text(
            value === 'single'
              ? 'fishing.leaderboard.windowHistorical'
              : 'fishing.leaderboard.windowRecent',
          ),
        }))}
      />
      <div role="tabpanel" id="fishing-length-board" aria-labelledby={`fishing-tab-${board}`}>
        <LeaderboardCard board={board} query={selected} />
      </div>
    </div>
  );
}

function FishingTotalBoard() {
  const query = useFishingLeaderboard('total', true);
  return <LeaderboardCard board="total" query={query} />;
}

type PriceReview =
  | { state: 'checking' | 'failed'; previous: string }
  | { state: 'ready'; previous: string; total: string };

export function FishingGame() {
  const { text, language } = useGameCopy();
  const sound = useGameSound('fishing');
  const playSound = sound.play;
  const queryClient = useQueryClient();
  const [casting, setCasting] = useState(false);
  const [priceReview, setPriceReview] = useState<PriceReview | null>(null);
  const snapshot = useGamesSnapshot({ paused: casting || priceReview?.state === 'ready' });
  const refetchPrices = snapshot.refetch;
  const maintenance = isMaintenance(snapshot.error);
  const state = useFishingState(Boolean(snapshot.data) && !maintenance);
  useRankingDestination(
    snapshot.isPending || (Boolean(snapshot.data) && !maintenance && state.isPending),
  );
  const runtimeMaintenance = maintenance || isMaintenance(state.error);
  const session = useUserSession(false);
  const reducedMotion = useReducedMotion();
  const [selectedBait, setSelectedBait] = useState<Bait>('worm');
  const [count, setCount] = useState<1 | 10>(1);
  const [seenPrice, setSeenPrice] = useState<{ bait: Bait; unit: string } | null>(null);
  const [operation, setOperation] = useState<
    FishingStartIntent | { readonly batchID: string; readonly idempotencyKey: string } | null
  >(null);
  const [actionState, setActionState] = useState<'idle' | 'sending' | 'unknown'>('idle');
  const [actionError, setActionError] = useState<unknown>(null);
  const [revealClock, setRevealClock] = useState<{
    readonly batchID: string;
    readonly count: number;
  } | null>(null);
  const [ackStatus, setAckStatus] = useState<{
    readonly batchID: string;
    readonly state: 'sending' | 'failed';
  } | null>(null);
  const [pondBusy, setPondBusy] = useState(false);
  const [viewedResult, setViewedResult] = useState<FishingBatchResult | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const pushToast = useOptionalToast()?.push;
  const notifyBatch = useRef<string | null>(null);
  const soundBatch = useRef<{ readonly id: string; through: number } | null>(null);
  const audibleBatch = useRef<string | null>(null);
  const resultRef = useRef<HTMLElement | null>(null);
  const ackAttempted = useRef<string | null>(null);
  const ackInFlight = useRef<string | null>(null);
  const requestInFlight = useRef(false);
  const startButton = useRef<HTMLButtonElement>(null);
  const authoritative = state.data;
  const refetchState = state.refetch;
  const result = authoritative?.unrevealed ?? null;
  useGameSettlement(result?.batchID);
  const cleanupBatchID = result?.outcomes.some(
    (outcome) => outcome.pond && outcome.tier === 'junk' && outcome.speciesKey !== 'fry',
  )
    ? result.batchID
    : undefined;
  useEffect(() => {
    if (cleanupBatchID)
      void queryClient.invalidateQueries(
        {
          queryKey: ['user', 'games', 'fishing', 'pond', 'leaderboard', 'cleanup'],
        },
        { cancelRefetch: false },
      );
  }, [cleanupBatchID, queryClient]);
  useEffect(() => {
    if (result && notifyBatch.current === result.batchID) {
      notifyBatch.current = null;
      pushToast?.({
        tone: 'success',
        title: text('fishing.result.title'),
        message: (
          <CreditText
            wrapThousands
            i18nKey="user.games.copy.fishing.netReceived"
            amounts={{ amount: formatCredits(result.netPayoutTotal) }}
          />
        ),
      });
    }
  }, [result, pushToast, text]);
  const pending = authoritative?.settlementPending ?? null;
  const recovery = operation && 'batchID' in operation ? operation : null;
  const replayOperation = operation && 'bait' in operation ? operation : null;
  // Only the same batch can confirm a lost recovery response. Other batches may be queued.
  if (
    actionState === 'unknown' &&
    recovery &&
    (result?.batchID === recovery.batchID ||
      (pending?.batchID === recovery.batchID && pending.state === 'settlement_pending'))
  ) {
    setActionState('idle');
    setOperation(null);
    setActionError(null);
  }
  const resultID = result?.batchID ?? null;
  const outcomeCount = result?.outcomes.length ?? 0;
  const revealed = result
    ? reducedMotion
      ? result.outcomes.length
      : revealClock?.batchID === result.batchID
        ? revealClock.count
        : 0
    : 0;
  const ackState =
    result && ackStatus?.batchID === result.batchID ? ackStatus.state : ('idle' as const);
  const shownResult = result ?? (!pending && actionState === 'idle' ? viewedResult : null);
  const shownRevealed = result ? revealed : (shownResult?.outcomes.length ?? 0);

  useEffect(() => {
    if (pending && soundBatch.current?.id !== pending.batchID)
      audibleBatch.current = pending.batchID;
  }, [pending]);
  useEffect(() => {
    if (!resultID || reducedMotion) return undefined;
    const timer = window.setInterval(() => {
      setRevealClock((current) => {
        const count = current?.batchID === resultID ? current.count : 0;
        const next = nextRevealCount(count, outcomeCount);
        return next === count && current?.batchID === resultID
          ? current
          : { batchID: resultID, count: next };
      });
    }, FISHING_REVEAL_MS);
    return () => window.clearInterval(timer);
  }, [reducedMotion, resultID, outcomeCount]);

  useEffect(() => {
    if (!result) return;
    if (soundBatch.current?.id !== result.batchID) {
      soundBatch.current = {
        id: result.batchID,
        through: audibleBatch.current === result.batchID ? 0 : result.outcomes.length,
      };
    }
    if (audibleBatch.current === result.batchID) audibleBatch.current = null;
    const previous = soundBatch.current.through;
    if (revealed <= previous) return;
    soundBatch.current.through = revealed;
    const cue = fishingRevealCue(result.outcomes, previous, revealed);
    if (cue) playSound(cue);
  }, [playSound, result, revealed]);

  const refreshAfterMutation = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: fishingKeys.state });
    await queryClient.invalidateQueries({ queryKey: gameKeys.snapshot });
  }, [queryClient]);

  const sendACK = useCallback(
    async (batchID: string) => {
      if (ackInFlight.current) return;
      const displayed = queryClient.getQueryData<FishingState>(fishingKeys.state)?.unrevealed;
      if (displayed?.batchID !== batchID) return;
      ackInFlight.current = batchID;
      ackAttempted.current = batchID;
      // Keep exactly what was shown, including subsequent pond receipts, even if the ACK is lost.
      setViewedResult(displayed);
      setAckStatus({ batchID, state: 'sending' });
      try {
        await acknowledgeFishing(batchID);
        await queryClient.cancelQueries({ queryKey: fishingKeys.state });
        queryClient.setQueryData<FishingState>(fishingKeys.state, (current) =>
          current?.unrevealed?.batchID === batchID ? { ...current, unrevealed: null } : current,
        );
        ackInFlight.current = null;
        setAckStatus(null);
        await refreshAfterMutation();
        await queryClient.invalidateQueries({
          queryKey: ['user', 'games', 'fishing', 'leaderboard'],
        });
      } catch {
        setAckStatus({ batchID, state: 'failed' });
        await refetchState();
      } finally {
        if (ackInFlight.current === batchID) ackInFlight.current = null;
      }
    },
    [queryClient, refetchState, refreshAfterMutation],
  );

  useEffect(() => {
    if (
      !resultID ||
      revealed !== outcomeCount ||
      ackAttempted.current === resultID ||
      ackStatus?.state === 'sending'
    )
      return;
    if (resultRef.current?.querySelectorAll('[data-ordinal]').length !== outcomeCount) return;
    const timer = window.setTimeout(() => {
      void sendACK(resultID);
    }, 650);
    return () => {
      window.clearTimeout(timer);
    };
  }, [resultID, outcomeCount, revealed, sendACK, ackStatus?.state]);

  const adoptResponse = useCallback(
    async (response: FishingStartResult) => {
      notifyBatch.current = response.batchID;
      await queryClient.cancelQueries({ queryKey: fishingKeys.state });
      queryClient.setQueryData<FishingState>(fishingKeys.state, (current) => {
        // Finish presenting the oldest unacknowledged batch before a newer response.
        if (current?.unrevealed && current.unrevealed.batchID !== response.batchID) return current;
        return isFishingResult(response)
          ? { settlementPending: null, unrevealed: response, hasMoreUnrevealed: false }
          : { settlementPending: response, unrevealed: null, hasMoreUnrevealed: false };
      });
    },
    [queryClient],
  );

  const checkPrice = useCallback(
    async (previous: string) => {
      setPriceReview({ state: 'checking', previous });
      const fresh = await refetchPrices();
      if (fresh.error || !fresh.data) {
        setPriceReview({ state: 'failed', previous });
        return;
      }
      const total = multiplyCredits(fresh.data.fishing.baitPrices[selectedBait], count);
      setPriceReview({ state: 'ready', previous, total });
    },
    [count, refetchPrices, selectedBait],
  );

  const adoptStart = useCallback(
    async (intent: FishingStartIntent) => {
      if (requestInFlight.current) return;
      requestInFlight.current = true;
      setActionState('sending');
      setActionError(null);
      try {
        const response = await startFishing(intent);
        audibleBatch.current = response.batchID;
        await adoptResponse(response);
        await refreshAfterMutation();
        setOperation(null);
        setActionState('idle');
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.status === 409 &&
          error.code === 'refresh_required'
        ) {
          // This purchase was declined. Refresh the quote, never retry the charge.
          setOperation(null);
          setActionState('idle');
          await checkPrice(intent.expectedPrice);
          return;
        }
        setActionError(error);
        if (isResponseUnknown(error)) setActionState('unknown');
        else {
          setOperation(null);
          setActionState('idle');
          if (isConflict(error)) await refetchState();
        }
      } finally {
        requestInFlight.current = false;
      }
    },
    [adoptResponse, checkPrice, refetchState, refreshAfterMutation],
  );

  const start = (confirmedTotal?: string) => {
    if (requestInFlight.current || locked || !startsOpen) return;
    if (confirmedTotal === undefined && priceIncreased) {
      setPriceReview({
        state: 'ready',
        previous: multiplyCredits(previousUnit, count),
        total: frozenTotal,
      });
      return;
    }
    if (!affordable) return;
    setPriceReview(null);
    setSeenPrice({ bait: selectedBait, unit });
    const intent = {
      bait: selectedBait,
      count,
      expectedPrice: confirmedTotal ?? frozenTotal,
      idempotencyKey: createIdempotencyKey(),
    };
    playSound('select');
    setOperation(intent);
    void adoptStart(intent);
  };

  const recover = async (batchID: string, idempotencyKey: string) => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setOperation({ batchID, idempotencyKey });
    setActionState('sending');
    setActionError(null);
    try {
      const response = await recoverFishing(batchID, idempotencyKey);
      audibleBatch.current = response.batchID;
      await adoptResponse(response);
      setOperation(null);
      setActionState('idle');
      await refreshAfterMutation();
    } catch (error) {
      setActionError(error);
      const unknown = isResponseUnknown(error);
      setActionState(unknown ? 'unknown' : 'idle');
      if (!unknown) setOperation(null);
      if (isConflict(error)) await refetchState();
    } finally {
      requestInFlight.current = false;
    }
  };

  const prices = snapshot.data?.fishing.baitPrices;
  const unit = prices?.[selectedBait] ?? '0';
  // A focus refresh or the ten-second poll can change the selected price
  // just as the player taps Start. Ask before accepting that increase too.
  const previousUnit = seenPrice?.bait === selectedBait ? seenPrice.unit : unit;
  const priceChange = creditsToMilli(unit) - creditsToMilli(previousUnit);
  const priceIncreased = priceChange > 0n;
  if (prices && (seenPrice?.bait !== selectedBait || priceChange < 0n)) {
    setSeenPrice({ bait: selectedBait, unit });
  }
  const waitingForPrice = priceReview && priceReview.state !== 'ready';
  const frozenTotal =
    replayOperation?.expectedPrice ??
    (priceReview?.state === 'ready' ? priceReview.total : multiplyCredits(unit, count));
  const affordable = snapshot.data
    ? creditsToMilli(spendableGameCredits(snapshot.data).total) >= creditsToMilli(frozenTotal)
    : false;
  const startsOpen = Boolean(
    snapshot.data?.gamesEnabled && snapshot.data.fishing.enabled && snapshot.data.fishing.available,
  );
  const closedMessage = startsOpen
    ? null
    : text(
        snapshot.data?.gamesEnabled && snapshot.data.fishing.enabled
          ? 'fishing.runtimeUnavailable'
          : 'fishing.closed',
      );
  const locked = Boolean(
    waitingForPrice ||
    pondBusy ||
    snapshot.error ||
    state.isPending ||
    state.error ||
    pending ||
    operation ||
    actionState !== 'idle' ||
    (result && (revealed < outcomeCount || ackState === 'sending')),
  );
  const phase = fishingPresentationPhase({
    submitting: actionState === 'sending' && !pending,
    pending: Boolean(pending),
    result,
    revealed,
  });
  const activeCast = Boolean(
    pondBusy ||
    pending ||
    actionState !== 'idle' ||
    (result && (revealed < outcomeCount || ackState === 'sending')),
  );
  if (activeCast !== casting) setCasting(activeCast);
  const acceptPondReceipts = useCallback(
    (receipts: readonly FishingPondReceipt[]) => {
      const update = (batch: FishingBatchResult | null): FishingBatchResult | null =>
        batch && receipts.some((receipt) => receipt.batchID === batch.batchID)
          ? {
              ...batch,
              outcomes: batch.outcomes.map((outcome) => {
                const receipt = receipts.find(
                  (receipt) =>
                    receipt.batchID === batch.batchID && receipt.ordinal === outcome.ordinal,
                );
                return receipt
                  ? { ...outcome, pond: { returnState: receipt.returnState, gift: null } }
                  : outcome;
              }),
            }
          : batch;
      setViewedResult(update);
      queryClient.setQueryData<FishingState>(fishingKeys.state, (current) =>
        current ? { ...current, unrevealed: update(current.unrevealed) } : current,
      );
      if (receipts.some((receipt) => receipt.returnState === 'returned'))
        void queryClient.invalidateQueries({
          queryKey: ['user', 'games', 'fishing', 'pond', 'leaderboard', 'gifts'],
        });
    },
    [queryClient],
  );
  const closeRules = useCallback(() => setRulesOpen(false), []);
  const header = (
    <GameHeader
      wallets={snapshot.data}
      game="fishing"
      rankingsAvailable={
        Boolean(snapshot.data) && !snapshot.isPending && !snapshot.error && !runtimeMaintenance
      }
      sound={sound}
      onRules={() => setRulesOpen(true)}
    />
  );
  const rulesDialog = (
    <FishingRules
      open={rulesOpen}
      onClose={closeRules}
      chanceBPS={snapshot.data?.fishing.blueFishChanceBPS}
      milkChanceBPS={snapshot.data?.fishing.milkCrabChanceBPS}
    />
  );

  if (snapshot.isPending)
    return (
      <main className="game-page fishing-page">
        {header}
        <LoadingState label={text('common.loading')} />
        {rulesDialog}
      </main>
    );
  if (snapshot.error && !snapshot.data && !maintenance)
    return (
      <main className="game-page fishing-page">
        {header}
        <ErrorState error={snapshot.error} onRetry={() => void snapshot.refetch()} />
        {rulesDialog}
      </main>
    );
  if (runtimeMaintenance || !snapshot.data)
    return (
      <main className="game-page fishing-page">
        {header}
        <p className="game-inline-notice game-inline-notice--warning" role="status">
          {text('common.maintenance')}
        </p>
        {rulesDialog}
      </main>
    );

  return (
    <main className="game-page fishing-page">
      {header}
      {snapshot.error && !waitingForPrice ? (
        <ErrorState error={snapshot.error} onRetry={() => void snapshot.refetch()} />
      ) : null}
      <div className="fishing-layout">
        <div className="fishing-main">
          <RandomnessProof
            game="fishing"
            id={pending?.batchID ?? shownResult?.batchID}
            terminal={!!shownResult && !pending}
          />
          <FishingStage
            phase={shownResult && shownRevealed === shownResult.outcomes.length ? 'result' : phase}
            level4={(session.data?.user.effective_level ?? 0) >= 4}
            catchResult={
              shownResult && shownRevealed > 0
                ? { ...shownResult, outcomes: shownResult.outcomes.slice(0, shownRevealed) }
                : null
            }
          />
          {state.isPending ? <LoadingState label={text('common.loading')} /> : null}
          {state.error ? (
            <ErrorState error={state.error} onRetry={() => void state.refetch()} />
          ) : null}
          {pending ? (
            <Card className="fishing-pending">
              <h2>
                {text(
                  pending.state === 'recovery_required'
                    ? 'fishing.recovery.title'
                    : 'fishing.pending.title',
                )}
              </h2>
              <p>
                {text(
                  pending.state === 'recovery_required'
                    ? 'fishing.recovery.body'
                    : 'fishing.pending.body',
                )}
              </p>
              <dl className="fishing-totals">
                <div>
                  <dt>{text('fishing.totalPrice')}</dt>
                  <dd>
                    <GamePayment payment={pending.payment} />
                  </dd>
                </div>
              </dl>
              {pending.nextAttemptAt !== null ? (
                <p>
                  {text('fishing.pending.next', {
                    time: new Date(pending.nextAttemptAt * 1000).toLocaleTimeString(),
                  })}
                </p>
              ) : null}
              {pending.state === 'recovery_required' && actionState !== 'unknown' ? (
                <button
                  type="button"
                  className="nb-btn nb-btn--primary"
                  disabled={actionState !== 'idle'}
                  onClick={() => void recover(pending.batchID, createIdempotencyKey())}
                >
                  {text(
                    actionState === 'sending'
                      ? 'fishing.recovery.running'
                      : 'fishing.recovery.action',
                  )}
                </button>
              ) : null}
            </Card>
          ) : null}
          {shownResult ? (
            <ResultPanel
              result={shownResult}
              isPublic={session.data?.user.game_profile_public ?? false}
              onPondReceipts={acceptPondReceipts}
              pondBusy={pondBusy}
              onPondSending={setPondBusy}
              revealed={shownRevealed}
              hasMore={authoritative?.hasMoreUnrevealed ?? false}
              ackState={result ? ackState : 'viewed'}
              onRetryACK={() => void sendACK(shownResult.batchID)}
              resultRef={resultRef}
            />
          ) : null}
          {actionState === 'unknown' ? (
            <div className="game-inline-notice game-inline-notice--warning" role="alert">
              <p>{text('common.responseUnknown')}</p>
              <div className="game-state-actions">
                <button
                  type="button"
                  className="nb-btn nb-btn--secondary"
                  onClick={() => void state.refetch()}
                >
                  {text('fishing.unknown.check')}
                </button>
                {replayOperation ? (
                  <button
                    type="button"
                    className="nb-btn nb-btn--primary"
                    onClick={() => void adoptStart(replayOperation)}
                  >
                    {text('fishing.unknown.replay')}
                  </button>
                ) : null}
                {recovery ? (
                  <button
                    type="button"
                    className="nb-btn nb-btn--primary"
                    onClick={() => void recover(recovery.batchID, recovery.idempotencyKey)}
                  >
                    {text('fishing.recovery.action')}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {actionError && actionState !== 'unknown' ? (
            <ErrorState error={actionError} onRetry={() => void state.refetch()} />
          ) : null}
        </div>
        <Card className="fishing-controls">
          <h2>{text('fishing.start')}</h2>
          {closedMessage ? (
            <p className="game-inline-notice game-inline-notice--warning">{closedMessage}</p>
          ) : null}
          <fieldset disabled={locked || !startsOpen}>
            <legend>{text('fishing.selected')}</legend>
            <div className="fishing-choice-grid">
              {BAITS.map((bait) => (
                <button
                  type="button"
                  data-bait={bait}
                  className={bait === selectedBait ? 'is-selected' : ''}
                  aria-pressed={bait === selectedBait}
                  key={bait}
                  onClick={() => setSelectedBait(bait)}
                >
                  <BaitEmblem bait={bait} />
                  <strong>{text(`fishing.bait.${bait}`)}</strong>
                  <GameMoney wrapThousands value={prices?.[bait] ?? '0'} />
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset disabled={locked || !startsOpen}>
            <legend>{text('fishing.castCount')}</legend>
            <div className="fishing-count">
              <button
                type="button"
                className={count === 1 ? 'is-selected' : ''}
                aria-pressed={count === 1}
                onClick={() => setCount(1)}
              >
                <svg className="fishing-count__icon" viewBox="0 0 24 24" aria-hidden="true">
                  <circle
                    cx="12"
                    cy="12"
                    r="9"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    opacity=".45"
                  />
                  <circle cx="12" cy="12" r="3.5" fill="currentColor" />
                </svg>
                <span>{text('fishing.batch.one')}</span>
              </button>
              <button
                type="button"
                className={count === 10 ? 'is-selected' : ''}
                aria-pressed={count === 10}
                onClick={() => setCount(10)}
              >
                <svg className="fishing-count__icon" viewBox="0 0 24 24" aria-hidden="true">
                  <circle
                    cx="12"
                    cy="12"
                    r="9.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeDasharray="3 2.4"
                  />
                  <path
                    d="M12 5.5 13.7 9.8 18.2 10.2 14.8 13.1 15.8 17.5 12 15.2 8.2 17.5 9.2 13.1 5.8 10.2 10.3 9.8Z"
                    fill="currentColor"
                  />
                </svg>
                <span>{text('fishing.batch.ten')}</span>
              </button>
            </div>
          </fieldset>
          <div className="fishing-entry-summary">
            <dl className="fishing-totals">
              <div>
                <dt>{text(waitingForPrice ? 'fishing.price.before' : 'fishing.totalPrice')}</dt>
                <dd>
                  <GameMoney wrapThousands value={frozenTotal} />
                </dd>
              </div>
            </dl>
            <p className="fishing-reward-note nb-small nb-muted">
              {text('fishing.winGeneralCredits')}
            </p>
          </div>
          {!affordable ? (
            <p className="game-inline-notice game-inline-notice--danger">
              {text('fishing.insufficient')}
            </p>
          ) : null}
          <GameActionBar
            cost={
              waitingForPrice ? (
                <span role="status">
                  {text(
                    priceReview.state === 'checking'
                      ? 'fishing.price.refreshing'
                      : 'fishing.price.failed',
                  )}
                </span>
              ) : (
                <GameMoney wrapThousands value={frozenTotal} />
              )
            }
          >
            {waitingForPrice ? (
              <button
                type="button"
                className="nb-btn nb-btn--secondary fishing-start"
                disabled={priceReview.state === 'checking'}
                onClick={() => void checkPrice(priceReview.previous)}
              >
                {text('fishing.price.retry')}
              </button>
            ) : (
              <button
                type="button"
                ref={startButton}
                className="nb-btn nb-btn--primary fishing-start"
                disabled={!startsOpen || locked || (!affordable && !priceIncreased)}
                onClick={() => start()}
              >
                {text(
                  actionState === 'sending'
                    ? 'fishing.starting'
                    : priceIncreased
                      ? 'fishing.price.review'
                      : 'fishing.start',
                )}
              </button>
            )}
          </GameActionBar>
        </Card>
      </div>
      {priceReview?.state === 'ready' ? (
        <ConfirmDialog
          open
          title={text('fishing.price.title')}
          description={text('fishing.price.noCharge')}
          confirmLabel={text('fishing.price.confirm')}
          confirmDisabled={!startsOpen || locked || !affordable}
          onConfirm={() => start(priceReview.total)}
          onCancel={() => {
            setPriceReview(null);
            // The original button lost focus when the request disabled it.
            window.setTimeout(() => startButton.current?.focus({ preventScroll: true }), 0);
          }}
        >
          <div className="fishing-entry-summary">
            <strong>
              {text(`fishing.bait.${selectedBait}`)} ·{' '}
              {text(count === 1 ? 'fishing.batch.one' : 'fishing.batch.ten')}
            </strong>
            <dl className="fishing-totals">
              <div>
                <dt>{text('fishing.price.before')}</dt>
                <dd>
                  <GameMoney wrapThousands value={priceReview.previous} />
                </dd>
              </div>
              <div>
                <dt>{text('fishing.price.now')}</dt>
                <dd>
                  <GameMoney wrapThousands value={priceReview.total} />
                </dd>
              </div>
            </dl>
          </div>
          {closedMessage ? (
            <p className="game-inline-notice game-inline-notice--warning">{closedMessage}</p>
          ) : !affordable ? (
            <p className="game-inline-notice game-inline-notice--danger">
              {text('fishing.insufficient')}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}
      <div id="game-rankings" tabIndex={-1}>
        <LeaderboardTabs
          items={[
            {
              id: 'catch',
              label: text('fishing.leaderboard.single'),
              content: <FishingSingleBoards />,
            },
            {
              id: 'total',
              label: text('fishing.leaderboard.total'),
              content: <FishingTotalBoard />,
            },
            {
              id: 'cleanup',
              label: text('fishing.pond.cleanup'),
              content: <FishingPondBoard board="cleanup" />,
            },
            {
              id: 'gifts',
              label: text('fishing.pond.gifts'),
              content: <FishingPondBoard board="gifts" />,
            },
            {
              id: 'profit',
              label: language === 'zh' ? '锦鲤榜' : 'Lucky catch',
              content: <NetProfitLeaderboard board="fishing_net_profit" />,
            },
          ]}
        />
        <GamePrivacyLink pending={state.isPending} />
      </div>
      {rulesDialog}
    </main>
  );
}
