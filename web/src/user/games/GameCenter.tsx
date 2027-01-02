import { Component, createRef, type ReactNode } from 'react';
import { useWhaleHavenAvailability } from './common/useWhaleHavenOpen';
import { useRankingDestination } from './common/rankingNavigation';
import { useDirectoryRestoration } from '../components/directoryNavigation';
import { routePath } from '@shared/routing/routeRegistry';
import { CreditText } from '@shared/components/CreditText';
import { withWordBreaks } from '@shared/components/messageText';
import { Panel, PanelHead, PanelBody, StatusBadge } from '@shared/components/ui';
import { GameWallets } from './common/GameWallets';
import { Link } from 'react-router';
import { GamePrivacyControl } from './common/GamePrivacyControl';
import { Leaderboard } from './ranking/Leaderboard';
import { overallRankGames } from './ranking/api';
import { ErrorState, PageHeader, Skeleton } from '@shared/components/States';
import { GameHero, type GameHeroKind } from './assets/GameHero';
import { useGameCopy, type GameCopyKey } from './copy';
import { isMaintenance } from './common/request';
import { creditsToMilli, formatCredits } from './common/strict';
import { useGamesSnapshot } from './common/snapshot';
import type { GamesSnapshot } from './common/types';
import './games.css';

type Availability = 'loading' | 'open' | 'closed' | 'maintenance';

interface CenterCard {
  readonly id: GameHeroKind;
  readonly path: string;
  readonly title: GameCopyKey;
  readonly body: GameCopyKey;
  readonly state: Availability;
  readonly price?: string;
  readonly rewardAvailable?: boolean;
}

function minimumPrice(prices: readonly string[]): string | undefined {
  return prices.reduce<string | undefined>(
    (lowest, price) =>
      lowest === undefined || creditsToMilli(price) < creditsToMilli(lowest) ? price : lowest,
    undefined,
  );
}

function cardState(
  snapshot: GamesSnapshot,
  kind: Exclude<GameHeroKind, 'whalehaven'>,
): Pick<CenterCard, 'state' | 'price' | 'rewardAvailable'> {
  if (kind === 'lakenotes')
    return {
      state: snapshot.gamesEnabled && snapshot.lakenotes.enabled ? 'open' : 'closed',
      price: '0',
      rewardAvailable:
        snapshot.lakenotes.exchanges.coins_to_general.enabled ||
        snapshot.lakenotes.exchanges.coins_to_game.enabled,
    };
  if (kind === 'bluewhale' || kind === 'steadycatch')
    return {
      state:
        snapshot.gamesEnabled && snapshot[kind].enabled && snapshot[kind].available
          ? 'open'
          : 'closed',
      price: snapshot[kind].price,
      rewardAvailable:
        kind === 'bluewhale' ||
        (!snapshot.steadycatch.firstCleared && snapshot.steadycatch.firstClearReward !== '0'),
    };
  if (kind === 'blackjack')
    return {
      state:
        snapshot.gamesEnabled && snapshot.blackjack.enabled && snapshot.blackjack.available
          ? 'open'
          : 'closed',
      price: snapshot.blackjack.min_stake,
    };
  if (kind === 'fishing')
    return {
      state:
        snapshot.gamesEnabled && snapshot.fishing.enabled && snapshot.fishing.available
          ? 'open'
          : 'closed',
      price: minimumPrice(Object.values(snapshot.fishing.baitPrices)),
    };
  if (kind === 'linklink') {
    const allSpecs = Object.values(snapshot.linklink.specs);
    const specs = allSpecs.filter((spec) => spec.enabled);
    return {
      state:
        snapshot.gamesEnabled && snapshot.linklink.enabled && specs.length > 0 ? 'open' : 'closed',
      rewardAvailable: snapshot.onboarding.linklink.items.some(
        (item) =>
          !item.completed &&
          item.reward !== '0' &&
          Object.entries(snapshot.linklink.specs).some(
            ([key, spec]) => key === item.key && spec.enabled,
          ),
      ),
      price: minimumPrice((specs.length > 0 ? specs : allSpecs).map((spec) => spec.price)),
    };
  }
  if (kind === 'rps')
    return {
      state:
        snapshot.gamesEnabled &&
        snapshot.rps.enabled &&
        Object.values(snapshot.rps.modes).some((mode) => mode.enabled)
          ? 'open'
          : 'closed',
    };
  const game = snapshot[kind];
  const allModes = Object.values(game.modes);
  const modes = allModes.filter((mode) => mode.enabled && mode.available);
  return {
    state:
      snapshot.gamesEnabled && game.enabled && game.available && modes.length > 0
        ? 'open'
        : 'closed',
    price: minimumPrice((modes.length > 0 ? modes : allModes).map((mode) => mode.ticket)),
  };
}

function GameCard({ card }: { card: CenterCard }) {
  const { text } = useGameCopy();
  const stateLabel =
    card.state === 'open'
      ? card.id === 'likes'
        ? text('presentation.test')
        : text('common.open')
      : text('presentation.unavailable');
  const detail =
    card.id === 'lakenotes' ? (
      text('center.free')
    ) : card.price === undefined ? (
      card.state === 'open' ? (
        text('center.reviewCosts')
      ) : (
        ''
      )
    ) : creditsToMilli(card.price) === 0n ? (
      text('center.free')
    ) : (
      <CreditText
        i18nKey="user.games.copy.center.from"
        wrapThousands
        amounts={{ amount: formatCredits(card.price) }}
      />
    );
  const rewardKey =
    card.rewardAvailable === false
      ? 'center.noGameReward'
      : card.id === 'lakenotes' || card.id === 'whalehaven'
        ? 'center.rewardExchange'
        : card.id === 'linklink' || card.id === 'steadycatch' || card.id === 'bluewhale'
          ? 'center.firstClearReward'
          : 'center.winCredits';
  const rewardTone =
    card.rewardAvailable === false
      ? 'none'
      : rewardKey === 'center.rewardExchange'
        ? 'exchange'
        : rewardKey === 'center.firstClearReward'
          ? 'first-clear'
          : 'win';
  const reward = text(rewardKey);
  const bodyText = text(card.body);
  return (
    <Link
      className={`card game-center-card game-center-card--${card.id}${card.state === 'closed' || card.state === 'maintenance' ? ' is-closed' : ''}`}
      data-state={card.state}
      to={card.path}
    >
      <div className="game-center-card__hero">
        <GameHero kind={card.id} />
      </div>
      <div className="game-center-card__body">
        <div className="game-card-heading">
          <h2>{text(card.title)}</h2>
          {card.state === 'loading' ? (
            <Skeleton className="game-center-loading-badge" />
          ) : (
            <StatusBadge tone={card.state === 'open' ? 'ok' : 'neutral'}>{stateLabel}</StatusBadge>
          )}
        </div>
        <p className="game-card-desc" title={bodyText}>
          {withWordBreaks(bodyText, ['单竿', '签名靴', '三线', '下一局', '图鉴'])}
        </p>
        <div className="game-card-foot">
          <span className="game-card-meta">
            {card.state !== 'maintenance' && detail ? (
              <span className="game-card-detail">{detail}</span>
            ) : null}
            {card.state !== 'loading' && card.state !== 'maintenance' && (
              <span
                className={`nb-badge nb-badge--plain game-card-reward game-card-reward--${rewardTone}`}
              >
                {reward}
              </span>
            )}
          </span>
          <span className="game-card-cta" aria-hidden="true">
            {text(card.state === 'open' ? 'presentation.enter' : 'presentation.learn')} →
          </span>
        </div>
      </div>
    </Link>
  );
}

interface CenterRankingsProps {
  readonly havenOpen: boolean;
  readonly pendingReturn?: () => boolean;
  readonly children: ReactNode;
}

// Measure immediately before React inserts or removes the optional card.
// A layout effect alone would only see the new position of the rankings.
class CenterRankings extends Component<CenterRankingsProps, unknown, number | null> {
  private readonly board = createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate(previous: CenterRankingsProps) {
    const board = this.board.current;
    if (
      !board ||
      previous.havenOpen === this.props.havenOpen ||
      document.querySelector('dialog[open]')
    )
      return null;
    const rect = board.getBoundingClientRect();
    if (rect.bottom <= 0 || rect.top >= window.innerHeight) return null;
    const focus = document.activeElement;
    if (!board.contains(focus)) {
      // Follow a reader in the rankings, never a card still in view or a
      // Back navigation waiting for the selected game.
      const card = focus?.closest('.game-center-card');
      if (
        this.props.pendingReturn?.() ||
        !window.scrollY ||
        rect.top > window.innerHeight / 2 ||
        (card && card.getBoundingClientRect().bottom > 0)
      )
        return null;
    }
    return rect.top;
  }

  componentDidUpdate(_previous: CenterRankingsProps, _state: unknown, top?: number | null) {
    const board = this.board.current;
    if (!board || top == null) return;
    const shift = board.getBoundingClientRect().top - top;
    if (Math.abs(shift) > 1) window.scrollBy({ top: shift, behavior: 'instant' });
  }

  render() {
    return (
      <div id="game-rankings" tabIndex={-1} ref={this.board}>
        {this.props.children}
      </div>
    );
  }
}

export function GameCenter() {
  const { text } = useGameCopy();
  const snapshot = useGamesSnapshot();
  const whale = useWhaleHavenAvailability(snapshot.data?.gamesEnabled === true);
  useRankingDestination(snapshot.isPending, { layoutPending: whale.pending });
  const havenPath = routePath('user', 'game-whale-haven');
  const { restoring, page, pendingReturn } = useDirectoryRestoration({
    pending: snapshot.isPending,
    pendingLink: whale.pending ? havenPath : undefined,
  });
  const maintenance = isMaintenance(snapshot.error);
  if (snapshot.error && !maintenance)
    return <ErrorState error={snapshot.error} onRetry={() => void snapshot.refetch()} />;
  const games = [...overallRankGames, 'lakenotes'] as const;
  const cards: CenterCard[] = games.map((id) => {
    const availability = snapshot.isPending
      ? { state: 'loading' as const }
      : maintenance || !snapshot.data
        ? { state: 'maintenance' as const }
        : cardState(snapshot.data, id);
    return {
      id,
      path:
        id === 'lakenotes'
          ? '/games/lake-notes'
          : id === 'steadycatch'
            ? '/games/steady-catch'
            : `/games/${id}`,
      title: `center.${id}.title`,
      body: `center.${id}.body`,
      ...availability,
    };
  });
  if (whale.open)
    cards.push({
      id: 'whalehaven',
      rewardAvailable: whale.exchangeEnabled,
      path: havenPath,
      title: 'center.whalehaven.title',
      body: 'center.whalehaven.body',
      state: 'open',
      price: '0',
    });
  return (
    <div className="game-page game-center" data-restoring={restoring || undefined}>
      <PageHeader
        icon="games"
        title={text('center.title')}
        actions={
          snapshot.data ? (
            <div className="game-center-wallet">
              <GameWallets wallets={snapshot.data} />
              <Link to="/activities">{withWordBreaks(text('presentation.activityWallet'))}</Link>
            </div>
          ) : undefined
        }
      />
      {snapshot.isPending && (
        <span className="sr-only" role="status">
          {text('common.loading')}
        </span>
      )}
      <div className="game-center-grid" ref={page} aria-busy={snapshot.isPending}>
        {cards.map((card) => (
          <GameCard key={card.id} card={card} />
        ))}
      </div>
      {!snapshot.isPending && (
        <CenterRankings havenOpen={whale.open} pendingReturn={pendingReturn}>
          <Panel className="game-center-rankings">
            <PanelHead
              title={text('presentation.rankings')}
              actions={<GamePrivacyControl layoutPending={whale.pending} />}
            />
            <PanelBody>
              <div className="game-leaderboards">
                <Leaderboard board="game_charity" foldHelp />
                <Leaderboard board="game_net_profit" foldHelp />
              </div>
            </PanelBody>
          </Panel>
        </CenterRankings>
      )}
    </div>
  );
}
