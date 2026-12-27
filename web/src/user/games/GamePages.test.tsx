import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installJsonFetchFixtures, renderWithProviders } from '../../../test/unit/support';
import * as accountStream from '@shared/query/accountStream';
import { userKeys } from '../data';
import { GameCenter } from './GameCenter';
import { gameKeys } from './common/snapshot';
import { gamesSnapshotWire } from './common/testFixtures';
import { FishingGame } from './fishing/FishingGame';
import { fishingKeys } from './fishing/api';
import { normalizeFishingState } from './fishing/normalize';
import { LinkLinkGame } from './linklink/LinkLinkGame';
import { linkLinkKeys } from './linklink/api';
import { normalizeLinkLinkCurrent } from './linklink/normalize';
import { RPSGame } from './rps/RPSGame';
import { rpsKeys } from './rps/api';
import { normalizeRPSHome } from './rps/normalize';
import { rpsStateWire, rpsTestSessionID } from './rps/testFixtures';

const audio = vi.hoisted(() => ({
  play: vi.fn(),
  unlock: vi.fn(async () => undefined),
  silence: vi.fn(),
  close: vi.fn(),
}));
vi.mock('./common/sound', () => ({ createGameSound: () => audio }));

function emptyFishingBoard(board: 'single' | 'recent_single' | 'total') {
  return { board, window_start: board === 'single' ? null : 1_700_000_000, entries: [], me: null };
}
function fishingResult() {
  return {
    rules_version: 1,
    payment: { general: '1', game: '0' },
    game_balance: '0',
    batch_id: 'fb_AAAAAAAAAAAAAAAAAAAAAA',
    bait: 'worm',
    count: 1,
    unit_price: '1',
    entry_total: '1',
    outcomes: [
      {
        ordinal: 0,
        species_key: 'whitebait',
        tier: 'small',
        size_cm: 12,
        blue_fat_fish_length_cm: undefined as string | null | undefined,
        reward: '2',
        net_reward: '2',
        rake: { platform: '0', welfare: '0', thursday: '0' },
      },
    ],
    payout_total: '2',
    net_payout_total: '2',
    rake: { platform: '0', welfare: '0', thursday: '0' },
    balance: '12345678901234567891.125',
    settled_at: 1_800_000_000,
    idempotent_replay: false,
  };
}
function linkLinkState() {
  return {
    session_id: 'll_AAAAAAAAAAAAAAAAAAAAAA',
    spec: '6x8',
    price: '3',
    state: 'active',
    revision: '1',
    board: {
      rows: 6,
      cols: 8,
      tiles: Array.from({ length: 48 }, (_, index) => ({
        row: Math.floor(index / 8),
        col: index % 8,
        tile_key: `tile_${String(Math.floor(index / 4) + 1).padStart(2, '0')}`,
        removed: false,
      })),
    },
    pairs_removed: 0,
    total_pairs: 24,
    started_at: 1_800_000_000,
    deadline: 1_800_000_150,
    server_now: 1_800_000_010,
  };
}
function emptyRPSBoard(mode: string, board: 'profit_rate' | 'net_profit') {
  return {
    mode,
    board,
    window_days: 30,
    window_start: 1_700_000_000,
    min_sessions: 10,
    rows: [],
    me: null,
  };
}
function rpsPendingResult(mode = 'standard') {
  return {
    kind: 'pending_result',
    result: {
      session_id: rpsTestSessionID,
      mode,
      terminal_reason: mode === 'quick' ? 'quick_resolved' : 'standard_round_limit',
      own_seat_no: 0,
      own_input: '1',
      own_returned: '2',
      own_wallet_net: '1',
      // Historical pending results did not expose transfer or gesture details.
      own_buy_in: null,
      own_cash_out: null,
      seats: [
        { seat_no: 0, result: 'win', gesture: null },
        { seat_no: 1, result: 'loss', gesture: null },
        { seat_no: 2, result: 'deidentified', gesture: null },
      ],
      created_at: 1_800_000_000,
    },
  };
}

function mockResultVisibility(initial = true) {
  const targets = new Map<Element, IntersectionObserverCallback>();
  let visible = initial;
  const emit = (target: Element, callback: IntersectionObserverCallback) =>
    callback(
      [
        {
          target,
          isIntersecting: visible,
          intersectionRatio: visible ? 1 : 0,
        } as IntersectionObserverEntry,
      ],
      {} as IntersectionObserver,
    );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        targets.set(target, this.callback);
        queueMicrotask(() => {
          if (targets.has(target)) emit(target, this.callback);
        });
      }
      disconnect() {
        for (const [target, callback] of targets)
          if (callback === this.callback) targets.delete(target);
      }
    },
  );
  return (next: boolean) => {
    visible = next;
    for (const [target, callback] of targets) emit(target, callback);
  };
}

describe('beta.1 game pages', () => {
  beforeEach(() => {
    mockResultVisibility();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('sounds only new LinkLink authority and never repeats an accepted revision or disabled selection', async () => {
    const initial = linkLinkState();
    installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      { method: 'GET', path: '/api/games/linklink/session', body: initial },
      {
        method: 'POST',
        path: `/api/games/linklink/sessions/${initial.session_id}/lease`,
        body: { expires_at: 1_800_000_025 },
      },
    ]);
    const view = await renderWithProviders(<LinkLinkGame />, {
      station: 'user',
      route: '/games/linklink',
    });
    await waitFor(() => expect(screen.getAllByRole('gridcell')[0]).toBeEnabled());
    await view.user.click(screen.getByRole('button', { name: 'Sound' }));
    await view.user.click(screen.getByRole('menuitemcheckbox', { name: 'Sound off' }));
    expect(audio.play).not.toHaveBeenCalled();
    const next = {
      ...initial,
      revision: '2',
      pairs_removed: 1,
      board: {
        ...initial.board,
        tiles: initial.board.tiles.map((tile, index) => ({ ...tile, removed: index < 2 })),
      },
    };
    act(() => view.queryClient.setQueryData(linkLinkKeys.current, normalizeLinkLinkCurrent(next)));
    await waitFor(() => expect(audio.play.mock.calls).toEqual([['link_match', { chain: 1 }]]));
    await view.user.click(screen.getAllByRole('gridcell')[0]);
    act(() =>
      view.queryClient.setQueryData(linkLinkKeys.current, normalizeLinkLinkCurrent({ ...next })),
    );
    expect(audio.play.mock.calls).toEqual([['link_match', { chain: 1 }]]);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    const terminal = {
      session_id: initial.session_id,
      spec: '6x8',
      price: '3',
      terminal_reason: 'timed_out',
      started_at: initial.started_at,
      deadline: initial.deadline,
      terminal_at: initial.deadline,
      pairs_removed: 1,
      total_pairs: 24,
      score: '100',
    };
    act(() =>
      view.queryClient.setQueryData(linkLinkKeys.current, normalizeLinkLinkCurrent(terminal)),
    );
    await screen.findByText('Time’s up. Count those pairs!');
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(audio.play.mock.calls).toEqual([['link_match', { chain: 1 }]]);
    view.unmount();
    expect(audio.close).toHaveBeenCalled();
  });

  it('keeps restored Fishing results silent and consumes each new rarity once even while muted', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      {
        method: 'GET',
        path: '/api/games/fishing/state',
        body: { settlement_pending: null, unrevealed: fishingResult(), has_more_unrevealed: false },
      },
      ...(['single', 'recent_single', 'total'] as const).map((board) => ({
        method: 'GET',
        path: `/api/games/fishing/leaderboard?board=${board}`,
        body: emptyFishingBoard(board),
      })),
    ]);
    const view = await renderWithProviders(<FishingGame />, {
      station: 'user',
      route: '/games/fishing',
    });
    await screen.findByRole('list', { name: /Your catch is ready|收获已揭晓/ });
    await view.user.click(screen.getByRole('button', { name: 'Sound' }));
    await view.user.click(screen.getByRole('menuitemcheckbox', { name: 'Sound off' }));
    expect(audio.play).not.toHaveBeenCalled();
    const batch = 'fb_AAAAAAAAAAAAAAAAAAAAAQ';
    act(() =>
      view.queryClient.setQueryData(
        fishingKeys.state,
        normalizeFishingState({
          settlement_pending: {
            batch_id: batch,
            bait: 'worm',
            count: 1,
            entry_total: '1',
            state: 'settlement_pending',
            next_attempt_at: 1_800_000_000,
            retry_exhausted: false,
            rules_version: 1,
            payment: { general: '1', game: '0' },
          },
          unrevealed: null,
          has_more_unrevealed: false,
        }),
      ),
    );
    await screen.findByText('The float’s bobbing…');
    const result = {
      ...fishingResult(),
      batch_id: batch,
      outcomes: [
        {
          ordinal: 0,
          species_key: 'koi',
          tier: 'legend',
          size_cm: 120,
          reward: '2',
          net_reward: '2',
          rake: { platform: '0', welfare: '0', thursday: '0' },
        },
      ],
    };
    const replace = () =>
      view.queryClient.setQueryData(
        fishingKeys.state,
        normalizeFishingState({
          settlement_pending: null,
          unrevealed: result,
          has_more_unrevealed: false,
        }),
      );
    act(replace);
    await waitFor(() => expect(audio.play.mock.calls).toEqual([['fishing_epic']]));
    act(replace);
    await view.user.click(screen.getByRole('button', { name: 'Sound' }));
    await view.user.click(screen.getByRole('menuitemcheckbox', { name: 'Sound on' }));
    const mutedBatch = 'fb_AAAAAAAAAAAAAAAAAAAAAw';
    act(() =>
      view.queryClient.setQueryData(
        fishingKeys.state,
        normalizeFishingState({
          settlement_pending: {
            batch_id: mutedBatch,
            bait: 'worm',
            count: 1,
            entry_total: '1',
            state: 'settlement_pending',
            next_attempt_at: 1_800_000_000,
            retry_exhausted: false,
            rules_version: 1,
            payment: { general: '1', game: '0' },
          },
          unrevealed: null,
          has_more_unrevealed: false,
        }),
      ),
    );
    await screen.findByText('The float’s bobbing…');
    act(() =>
      view.queryClient.setQueryData(
        fishingKeys.state,
        normalizeFishingState({
          settlement_pending: null,
          unrevealed: { ...result, batch_id: mutedBatch },
          has_more_unrevealed: false,
        }),
      ),
    );
    await screen.findByRole('list', { name: /Your catch is ready|收获已揭晓/ });
    await view.user.click(screen.getByRole('button', { name: 'Sound' }));
    await view.user.click(screen.getByRole('menuitemcheckbox', { name: 'Sound off' }));
    expect(audio.play.mock.calls).toEqual([['fishing_epic']]);
  });

  it('renders registered center cards and marks any playable mode as open', async () => {
    const snapshot = gamesSnapshotWire();
    snapshot.fishing.enabled = false;
    snapshot.rps.modes.standard.enabled = false;
    installJsonFetchFixtures([{ method: 'GET', path: '/api/games', body: snapshot }]);
    const rendered = await renderWithProviders(<GameCenter />, {
      station: 'user',
      route: '/games',
      role: 'user',
    });
    expect(await screen.findByRole('heading', { name: 'Games' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Pond fishing' })).toBeInTheDocument();
    expect(await screen.findAllByText('Open')).toHaveLength(2);
    expect(rendered.container.querySelectorAll('.game-center-card.is-closed')).toHaveLength(8);
    expect(rendered.container.querySelector('.game-center-card--linklink')).toHaveTextContent(
      'From 3 cr.',
    );
    expect(rendered.container.querySelector('.game-center-card--rps')).toHaveTextContent(
      'Modes & fees',
    );
    expect(
      rendered.container.querySelector('.game-center-card--likes .game-card-meta'),
    ).not.toHaveTextContent('modes');
    expect(rendered.container.querySelectorAll('a.game-center-card')).toHaveLength(10);
    expect(rendered.container.querySelector('a.game-center-card button')).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(11);
    const heroes = Array.from(
      rendered.container.querySelectorAll<HTMLImageElement>(
        '.game-center-card__hero img.game-hero',
      ),
    );
    expect(heroes.map((hero) => hero.getAttribute('src'))).toEqual([
      expect.stringMatching(/fishing\.webp$/),
      expect.stringMatching(/linklink\.webp$/),
      expect.stringMatching(/rps\.webp$/),
      expect.stringMatching(/bidding\.webp$/),
      expect.stringMatching(/likes\.webp$/),
      expect.stringMatching(/blackjack\.webp$/),
      expect.stringMatching(/steadycatch\.webp$/),
      '/assets/bluewhale/cover.webp',
    ]);
    expect(heroes.map(({ width, height }) => [width, height])).toEqual(
      Array.from({ length: 8 }, () => [960, 480]),
    );
    expect(heroes.map((hero) => hero.getAttribute('loading'))).toEqual([
      'eager',
      ...Array<string>(7).fill('lazy'),
    ]);
    expect(heroes.every((hero) => hero.getAttribute('alt') === '')).toBe(true);
    expect(rendered.container.querySelector('.game-center-card__hero svg')).not.toBeInTheDocument();
  });

  it('shows available entry prices without inferring RPS costs from its base amount', async () => {
    const snapshot = gamesSnapshotWire();
    snapshot.fishing.bait_prices = { worm: '9', lure: '2', premium: '3' };
    snapshot.linklink.specs['6x8'] = { enabled: false, price: '0', seconds: 150 };
    snapshot.linklink.specs['8x8'] = { enabled: true, price: '2', seconds: 180 };
    snapshot.bidding.enabled = true;
    snapshot.bidding.modes.tier1 = {
      ...snapshot.bidding.modes.tier1,
      enabled: true,
      ticket: '3000',
    };
    snapshot.bidding.modes.tier2 = {
      ...snapshot.bidding.modes.tier2,
      enabled: true,
      available: false,
      ticket: '1',
    };
    snapshot.steadycatch.enabled = true;
    for (const item of snapshot.onboarding.linklink.items) item.completed = item.key !== '6x8';
    installJsonFetchFixtures([{ method: 'GET', path: '/api/games', body: snapshot }]);
    const view = await renderWithProviders(<GameCenter />, {
      station: 'user',
      route: '/games',
      role: 'user',
    });
    await screen.findByRole('heading', { name: 'Games' });
    const card = (id: string) => view.container.querySelector('.game-center-card--' + id);
    await waitFor(() => expect(card('fishing')).toHaveTextContent('From 2 cr.'));
    expect(card('linklink')).toHaveTextContent('From 2 cr.');
    expect(card('bidding')).toHaveTextContent('From 3,000 cr.');
    expect(card('steadycatch')).toHaveTextContent('Free play');
    expect(card('steadycatch')).toHaveTextContent('No credit rewards');
    expect(card('linklink')).toHaveTextContent('No credit rewards');
    expect(card('lakenotes')).toHaveTextContent('No credit rewards');
    expect(card('rps')).toHaveTextContent('Modes & fees');
  });

  it.each([true, false])(
    'reflects Whale Haven exchange availability (%s) on the center card',
    async (exchange) => {
      installJsonFetchFixtures([
        { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
        {
          method: 'GET',
          path: '/api/games/whale-haven/availability',
          body: { enabled: true, exchange_enabled: exchange },
        },
      ]);
      const view = await renderWithProviders(<GameCenter />, {
        station: 'user',
        route: '/games',
        role: 'user',
      });
      await waitFor(() =>
        expect(view.container.querySelector('.game-center-card--whalehaven')).toHaveTextContent(
          exchange ? 'Redeemable credits' : 'No credit rewards',
        ),
      );
    },
  );

  it('keeps all closed game cards accessible for rules during maintenance', async () => {
    installJsonFetchFixtures([
      {
        method: 'GET',
        path: '/api/games',
        status: 503,
        body: { error: { code: 'maintenance', message: 'maintenance' } },
      },
    ]);
    const rendered = await renderWithProviders(<GameCenter />, {
      station: 'user',
      route: '/games',
      role: 'user',
    });
    expect(await screen.findAllByText('Not open')).toHaveLength(10);
    expect(screen.queryByRole('link', { name: 'Enter game' })).not.toBeInTheDocument();
    expect(rendered.container.querySelectorAll('a.game-center-card')).toHaveLength(10);
    expect(screen.getByRole('link', { name: /Pond fishing/ })).toHaveAttribute(
      'href',
      '/games/fishing',
    );
  });

  it('keeps each game’s rules entry available during maintenance', async () => {
    for (const [element, route] of [
      [<FishingGame />, '/games/fishing'],
      [<LinkLinkGame />, '/games/linklink'],
      [<RPSGame />, '/games/rps'],
    ] as const) {
      installJsonFetchFixtures([
        {
          method: 'GET',
          path: '/api/games',
          status: 503,
          body: { error: { code: 'maintenance', message: 'maintenance' } },
        },
      ]);
      const rendered = await renderWithProviders(element, {
        station: 'user',
        route,
        role: 'user',
      });
      await rendered.user.click(await screen.findByRole('button', { name: 'How to play' }));
      const dialog = screen.getByRole('dialog');
      await rendered.user.click(within(dialog).getByRole('button', { name: 'Close rules' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      rendered.unmount();
    }
  });

  it('keeps each game’s rules entry available while the snapshot is loading', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    for (const [element, route] of [
      [<FishingGame />, '/games/fishing'],
      [<LinkLinkGame />, '/games/linklink'],
      [<RPSGame />, '/games/rps'],
    ] as const) {
      const rendered = await renderWithProviders(element, {
        station: 'user',
        route,
        role: 'user',
      });
      await rendered.user.click(screen.getByRole('button', { name: 'How to play' }));
      const dialog = screen.getByRole('dialog');
      await rendered.user.click(within(dialog).getByRole('button', { name: 'Close rules' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      rendered.unmount();
    }
  });

  it('keeps each game’s rules openable and closable after a snapshot error', async () => {
    for (const [element, route] of [
      [<FishingGame />, '/games/fishing'],
      [<LinkLinkGame />, '/games/linklink'],
      [<RPSGame />, '/games/rps'],
    ] as const) {
      installJsonFetchFixtures([
        {
          method: 'GET',
          path: '/api/games',
          status: 500,
          body: { error: { code: 'internal', message: 'synthetic failure' } },
        },
      ]);
      const rendered = await renderWithProviders(element, {
        station: 'user',
        route,
        role: 'user',
      });
      await rendered.user.click(await screen.findByRole('button', { name: 'How to play' }));
      const dialog = screen.getByRole('dialog');
      await rendered.user.click(within(dialog).getByRole('button', { name: 'Close rules' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      rendered.unmount();
    }
  });

  it('renders Fishing single/atomic-ten controls and exact large authoritative money', async () => {
    installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      {
        method: 'GET',
        path: '/api/games/fishing/state',
        body: { settlement_pending: null, unrevealed: null, has_more_unrevealed: false },
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=single',
        body: emptyFishingBoard('single'),
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=recent_single',
        body: emptyFishingBoard('recent_single'),
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=total',
        body: emptyFishingBoard('total'),
      },
    ]);
    const rendered = await renderWithProviders(<FishingGame />, {
      station: 'user',
      route: '/games/fishing',
      role: 'level5',
    });
    expect(await screen.findByRole('button', { name: /Ten-catch batch/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Pond fishing', level: 1 })).toBeInTheDocument();
    expect(document.querySelector('.fishing-stage__scene image')).toBeInTheDocument();
    expect(document.querySelector('.fishing-stage__line, .fishing-stage__bobber')).toBeNull();
    act(() => {
      rendered.queryClient.setQueryData(userKeys.session, { user: { effective_level: 5 } });
    });
    expect(screen.getByRole('button', { name: /Ten-catch batch/i })).toBeInTheDocument();
    await waitFor(() =>
      expect(document.querySelector('.fishing-stage')).toHaveClass('fishing-stage--l4'),
    );
    expect(rendered.container.querySelector('.game-wallets')).toHaveTextContent(
      '12,345,678,901,234,567,890.125',
    );
    await rendered.user.click(screen.getByRole('button', { name: /Ten-catch batch/i }));
    expect(screen.getByText('Batch total').parentElement).toHaveTextContent('10 credits');
    await rendered.user.click(screen.getByRole('button', { name: 'How to play' }));
    const rules = screen.getByRole('dialog', { name: 'How pond fishing works' });
    expect(rules).toHaveTextContent('Choose your bait');
    await rendered.user.click(within(rules).getByRole('button', { name: 'Close rules' }));
    expect(
      screen.queryByRole('dialog', { name: 'How pond fishing works' }),
    ).not.toBeInTheDocument();
  });

  it('locks Fishing after an unknown start response and replays the exact operation identity', async () => {
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      {
        method: 'GET',
        path: '/api/games/fishing/state',
        body: { settlement_pending: null, unrevealed: null, has_more_unrevealed: false },
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=single',
        body: emptyFishingBoard('single'),
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=recent_single',
        body: emptyFishingBoard('recent_single'),
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=total',
        body: emptyFishingBoard('total'),
      },
    ]);
    const fixtures = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const target = new URL(String(input), window.location.origin);
      if (target.pathname === '/api/games/fishing/batches' && init?.method === 'POST')
        throw new TypeError('synthetic connection loss');
      return fixtures(input, init);
    });
    const rendered = await renderWithProviders(<FishingGame />, {
      station: 'user',
      route: '/games/fishing',
      role: 'user',
    });
    const start = await screen.findByRole('button', { name: 'Start fishing' });
    await rendered.user.click(start);
    expect(await screen.findByText(/result could not be confirmed/i)).toBeInTheDocument();
    expect(start).toBeDisabled();
    await rendered.user.click(screen.getByRole('button', { name: /retry the same action/i }));
    await waitFor(() => {
      const calls = fetchMock.mock.calls.filter(
        ([input, init]) =>
          new URL(String(input), window.location.origin).pathname ===
            '/api/games/fishing/batches' && init?.method === 'POST',
      );
      expect(calls).toHaveLength(2);
      expect((calls[0][1]?.headers as Headers).get('Idempotency-Key')).toBe(
        (calls[1][1]?.headers as Headers).get('Idempotency-Key'),
      );
      expect(calls[0][1]?.body).toBe(calls[1][1]?.body);
    });
  });

  it('renders the complete Fishing result before ACK and localizes its catch', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      window.setTimeout(() => callback(performance.now()), 0),
    );
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => window.clearTimeout(handle));
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      {
        method: 'GET',
        path: '/api/games/fishing/state',
        body: {
          settlement_pending: null,
          unrevealed: fishingResult(),
          has_more_unrevealed: false,
        },
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=single',
        body: emptyFishingBoard('single'),
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=recent_single',
        body: emptyFishingBoard('recent_single'),
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=total',
        body: emptyFishingBoard('total'),
      },
      {
        method: 'POST',
        path: '/api/games/fishing/batches/fb_AAAAAAAAAAAAAAAAAAAAAA/ack',
        status: 204,
        body: undefined,
      },
    ]);
    const rendered = await renderWithProviders(<FishingGame />, {
      station: 'user',
      route: '/games/fishing',
      locale: 'zh',
      role: 'user',
    });
    await rendered.user.click(await screen.findByRole('button', { name: '玩法说明' }));
    const rules = screen.getByRole('dialog', { name: '池塘垂钓怎么玩' });
    expect(rules).toHaveTextContent('先选鱼饵');
    expect(rules).toHaveTextContent('放生鱼苗');
    await rendered.user.click(within(rules).getByRole('button', { name: '关闭玩法说明' }));
    expect(screen.queryByRole('dialog', { name: '池塘垂钓怎么玩' })).not.toBeInTheDocument();
    expect(
      await screen.findByRole('list', { name: /Your catch is ready|收获已揭晓/ }),
    ).toHaveTextContent('银鱼');
    expect(screen.getByText('12 厘米')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).endsWith('/api/games/fishing/batches/fb_AAAAAAAAAAAAAAAAAAAAAA/ack') &&
            init?.method === 'POST',
        ),
      ).toBe(true),
    );
  });

  it('renders the blue fat fish label and switches between historical and recent boards', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const length = `201${'9'.repeat(125)}`;
    const result = fishingResult();
    result.outcomes[0] = {
      ordinal: 0,
      species_key: 'koi',
      tier: 'legend',
      size_cm: 100,
      blue_fat_fish_length_cm: length,
      reward: '2',
      net_reward: '2',
      rake: { platform: '0', welfare: '0', thursday: '0' },
    };
    const blueRow = {
      rank: '1',
      species_key: 'koi',
      size_cm: 100,
      blue_fat_fish_length_cm: length,
      identity: { kind: 'anonymous' },
      is_me: false,
    };
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      {
        method: 'GET',
        path: '/api/games/fishing/state',
        body: { settlement_pending: null, unrevealed: result, has_more_unrevealed: false },
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=single',
        body: {
          board: 'single',
          window_start: null,
          entries: [blueRow],
          me: {
            rank: '21',
            species_key: 'whitebait',
            size_cm: 12,
            identity: { kind: 'public', display_name: 'Me', avatar_url: null },
            is_me: true,
          },
        },
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=recent_single',
        body: {
          board: 'recent_single',
          window_start: 1_799_000_000,
          entries: [blueRow],
          me: null,
        },
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=total',
        body: emptyFishingBoard('total'),
      },
      {
        method: 'POST',
        path: '/api/games/fishing/batches/fb_AAAAAAAAAAAAAAAAAAAAAA/ack',
        status: 204,
        body: undefined,
      },
    ]);
    const rendered = await renderWithProviders(<FishingGame />, {
      station: 'user',
      route: '/games/fishing',
      role: 'user',
    });

    expect(
      await screen.findByRole('list', { name: /Your catch is ready|收获已揭晓/ }),
    ).toHaveTextContent('Blue fat fish');
    expect(screen.getAllByText(/Original legendary species: Koi/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(`${length} cm`).length).toBeGreaterThan(0);
    const leaderboardTabs = screen.getByRole('tablist', { name: 'Choose a leaderboard' });
    expect(within(leaderboardTabs).getAllByRole('tab')[0]).toHaveTextContent(
      'Longest single catch',
    );
    expect(
      within(leaderboardTabs).getByRole('tab', { name: 'Longest single catch' }),
    ).toHaveAttribute('aria-selected', 'true');
    const periodTabs = screen.getByRole('tablist', { name: 'Longest single catch' });
    expect(within(periodTabs).getAllByRole('tab')[0]).toHaveTextContent('Last 30 days');
    expect(screen.getByRole('tab', { name: 'Last 30 days' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await screen.findByRole('heading', { name: 'Longest in 30 days' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'The 20 longest catches in the last 30 days and your rank, measured in centimetres.',
      ),
    ).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).endsWith('/api/games/fishing/leaderboard?board=recent_single'),
      ),
    ).toBe(true);
    expect(screen.getByRole('tabpanel', { name: 'Last 30 days' })).toHaveTextContent(
      `Blue fat fish · Koi · ${length} cm`,
    );
    expect(screen.getByRole('tabpanel', { name: 'Last 30 days' })).not.toHaveTextContent(
      'Original legendary species:',
    );

    expect(
      fetchMock.mock.calls.some(([input]) => /board=(?:single|total)$/.test(String(input))),
    ).toBe(false);
    await rendered.user.click(screen.getByRole('tab', { name: 'Historical board' }));
    expect(
      screen.getByText(
        'The 20 longest catches of all time and your rank, measured in centimetres.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('tabpanel', { name: 'Historical board' })).toHaveTextContent(
      `Blue fat fish · Koi · ${length} cm`,
    );
    expect(screen.getByRole('tabpanel', { name: 'Historical board' })).not.toHaveTextContent(
      'Original legendary species:',
    );
  });

  it('keeps the Fishing result visible after an ACK failure and unlocks another batch after retry', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      window.setTimeout(() => callback(performance.now()), 0),
    );
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => window.clearTimeout(handle));
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      {
        method: 'GET',
        path: '/api/games/fishing/state',
        body: {
          settlement_pending: null,
          unrevealed: fishingResult(),
          has_more_unrevealed: false,
        },
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=single',
        body: emptyFishingBoard('single'),
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=recent_single',
        body: emptyFishingBoard('recent_single'),
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=total',
        body: emptyFishingBoard('total'),
      },
    ]);
    const fixtures = fetchMock.getMockImplementation()!;
    let attempts = 0;
    let acknowledged = false;
    fetchMock.mockImplementation(async (input, init) => {
      const target = new URL(String(input), window.location.origin);
      if (
        target.pathname === '/api/games/fishing/batches/fb_AAAAAAAAAAAAAAAAAAAAAA/ack' &&
        init?.method === 'POST'
      ) {
        attempts += 1;
        if (attempts === 1) {
          return new Response(
            JSON.stringify({ error: { code: 'service_unavailable', message: 'retry later' } }),
            { status: 503, headers: { 'content-type': 'application/json' } },
          );
        }
        acknowledged = true;
        return new Response(undefined, { status: 204 });
      }
      if (target.pathname === '/api/games/fishing/state' && acknowledged) {
        return new Response(
          JSON.stringify({
            settlement_pending: null,
            unrevealed: null,
            has_more_unrevealed: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return fixtures(input, init);
    });
    const rendered = await renderWithProviders(<FishingGame />, {
      station: 'user',
      route: '/games/fishing',
      role: 'user',
    });
    await waitFor(() =>
      expect(
        screen.getByRole('list', { name: /Your catch is ready|收获已揭晓/ }),
      ).toHaveTextContent('Whitebait'),
    );
    const retry = await screen.findByRole('button', { name: 'Save progress again' });
    expect(screen.getByText(/we couldn’t save your place/i)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: /Your catch is ready|收获已揭晓/ })).toHaveTextContent(
      'Whitebait',
    );
    expect(screen.getByRole('button', { name: 'Start fishing' })).toBeEnabled();
    await rendered.user.click(retry);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Save progress again' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('list', { name: /Your catch is ready|收获已揭晓/ })).toHaveTextContent(
      'Whitebait',
    );
    expect(screen.getByRole('button', { name: 'Start fishing' })).toBeEnabled();
    expect(attempts).toBe(2);
  });

  it('unlocks a committed Fishing recovery and keeps its catch after both replies are lost', async () => {
    const batch = fishingResult();
    const pending = {
      batch_id: batch.batch_id,
      bait: batch.bait,
      count: batch.count,
      entry_total: batch.entry_total,
      state: 'recovery_required',
      next_attempt_at: null,
      retry_exhausted: true,
      rules_version: batch.rules_version,
      payment: batch.payment,
    };
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      {
        method: 'GET',
        path: '/api/games/fishing/state',
        body: { settlement_pending: pending, unrevealed: null, has_more_unrevealed: false },
      },
    ]);
    const fixtures = fetchMock.getMockImplementation()!;
    const writes: string[] = [];
    let checkedAfterACK = false;
    fetchMock.mockImplementation(async (input, init) => {
      const path = new URL(String(input), window.location.origin).pathname;
      if (path.startsWith('/api/games/fishing/batches/') && init?.method === 'POST') {
        writes.push(path);
        throw new TypeError('reply lost after commit');
      }
      if (path === '/api/games/fishing/state' && writes.length > 0) {
        checkedAfterACK = writes.length === 2;
        return Response.json({
          settlement_pending: null,
          unrevealed: checkedAfterACK ? null : batch,
          has_more_unrevealed: false,
        });
      }
      return fixtures(input, init);
    });
    const view = await renderWithProviders(<FishingGame />, {
      station: 'user',
      route: '/games/fishing',
      role: 'user',
    });
    await view.user.click(await screen.findByRole('button', { name: 'See last catch' }));
    await view.user.click(await screen.findByRole('button', { name: 'Check this operation' }));
    await waitFor(() => expect(checkedAfterACK).toBe(true), { timeout: 2500 });
    await waitFor(() =>
      expect(view.queryClient.getQueryData(fishingKeys.state)).toMatchObject({
        settlementPending: null,
        unrevealed: null,
      }),
    );
    expect(writes).toEqual([
      `/api/games/fishing/batches/${batch.batch_id}/recover`,
      `/api/games/fishing/batches/${batch.batch_id}/ack`,
    ]);
    expect(screen.queryByText(/result could not be confirmed/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start fishing' })).toBeEnabled();
    expect(screen.getByRole('list', { name: /Your catch is ready/ })).toHaveTextContent(
      'Whitebait',
    );
  });

  it('replays an unknown Fishing recovery with the same batch and idempotency key', async () => {
    const pending = {
      batch_id: 'fb_AAAAAAAAAAAAAAAAAAAAAA',
      bait: 'worm',
      count: 1,
      entry_total: '1',
      state: 'recovery_required',
      next_attempt_at: null,
      retry_exhausted: true,
      rules_version: 1,
      payment: { general: '1', game: '0' },
    };
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      {
        method: 'GET',
        path: '/api/games/fishing/state',
        body: { settlement_pending: pending, unrevealed: null, has_more_unrevealed: false },
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=single',
        body: emptyFishingBoard('single'),
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=recent_single',
        body: emptyFishingBoard('recent_single'),
      },
      {
        method: 'GET',
        path: '/api/games/fishing/leaderboard?board=total',
        body: emptyFishingBoard('total'),
      },
    ]);
    const fixtures = fetchMock.getMockImplementation()!;
    let recoverAttempts = 0;
    let recovered = false;
    fetchMock.mockImplementation(async (input, init) => {
      const target = new URL(String(input), window.location.origin);
      if (
        target.pathname === '/api/games/fishing/batches/fb_AAAAAAAAAAAAAAAAAAAAAA/recover' &&
        init?.method === 'POST'
      ) {
        recoverAttempts += 1;
        if (recoverAttempts === 1) throw new TypeError('synthetic connection loss');
        recovered = true;
        return new Response(JSON.stringify(fishingResult()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (target.pathname === '/api/games/fishing/state' && recovered) {
        return new Response(
          JSON.stringify({
            settlement_pending: null,
            unrevealed: fishingResult(),
            has_more_unrevealed: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return fixtures(input, init);
    });
    const rendered = await renderWithProviders(<FishingGame />, {
      station: 'user',
      route: '/games/fishing',
      role: 'user',
    });
    await rendered.user.click(await screen.findByRole('button', { name: 'See last catch' }));
    expect(await screen.findByText(/result could not be confirmed/i)).toBeInTheDocument();
    const replay = screen
      .getAllByRole('button', { name: 'See last catch' })
      .find((button) => !(button as HTMLButtonElement).disabled);
    expect(replay).toBeDefined();
    await rendered.user.click(replay!);
    await waitFor(() =>
      expect(
        screen.getByRole('list', { name: /Your catch is ready|收获已揭晓/ }),
      ).toHaveTextContent('Whitebait'),
    );
    const calls = fetchMock.mock.calls.filter(
      ([input, init]) =>
        new URL(String(input), window.location.origin).pathname ===
          '/api/games/fishing/batches/fb_AAAAAAAAAAAAAAAAAAAAAA/recover' && init?.method === 'POST',
    );
    expect(calls).toHaveLength(2);
    expect((calls[0][1]?.headers as Headers).get('Idempotency-Key')).toBe(
      (calls[1][1]?.headers as Headers).get('Idempotency-Key'),
    );
  });

  it('keeps hint counts authoritative during a delayed response and avoids extra wallet requests', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const initial = {
      ...linkLinkState(),
      rules_version: 2,
      payment: { general: '0', game: '3' },
      opportunities_initial: 2,
      opportunities_remaining: 2,
    };
    const hinted = { ...initial, revision: '2', opportunities_remaining: 1 };
    const next = {
      ...hinted,
      revision: '3',
      pairs_removed: 1,
      board: {
        ...hinted.board,
        tiles: hinted.board.tiles.map((tile, index) => ({ ...tile, removed: index < 2 })),
      },
    };
    const base = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      { method: 'GET', path: '/api/games/linklink/session', body: initial },
      {
        method: 'POST',
        path: `/api/games/linklink/sessions/${initial.session_id}/lease`,
        body: { expires_at: 1_800_000_025 },
      },
      {
        method: 'POST',
        path: `/api/games/linklink/sessions/${initial.session_id}/matches`,
        body: next,
      },
    ]);
    let release: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/hint'))
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      return base(input, init) as Promise<Response>;
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<LinkLinkGame />, {
      station: 'user',
      route: '/games/linklink',
      role: 'user',
    });
    const button = await screen.findByRole('button', { name: 'Hint / shuffle (2 left)' });
    await waitFor(() => expect(button).toBeEnabled());
    await rendered.user.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('2 left');
    expect(screen.queryAllByText('Hint', { selector: '.linklink-hint-tag' })).toHaveLength(0);
    await act(async () =>
      release?.(
        new Response(
          JSON.stringify({
            ...hinted,
            reshuffled: false,
            hint: {
              first: { row: 0, col: 0 },
              second: { row: 0, col: 1 },
              path: [
                { row: 0, col: 0 },
                { row: 0, col: 1 },
              ],
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    expect(await screen.findByRole('button', { name: 'Hint / shuffle (1 left)' })).toBeEnabled();
    const grid = screen.getByRole('grid');
    expect(grid.querySelectorAll('.is-hinted')).toHaveLength(2);
    expect(grid.querySelector('.linklink-match-effect.is-hint polyline')).toBeInTheDocument();
    const cells = within(grid).getAllByRole('gridcell');
    expect(cells[0]).toHaveAttribute('aria-selected', 'false');
    await rendered.user.click(cells[0]);
    expect(grid.querySelectorAll('.is-hinted')).toHaveLength(2);
    await rendered.user.click(cells[1]);
    await waitFor(() => expect(cells[0]).toBeDisabled());
    await waitFor(() => expect(grid.querySelectorAll('.is-hinted')).toHaveLength(0));
    expect(
      fetchMock.mock.calls.filter(
        ([url]) => new URL(String(url), window.location.origin).pathname === '/api/games',
      ),
    ).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/matches'))).toHaveLength(
      1,
    );
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/hint'))).toHaveLength(1);
  });

  it('waits for the current LinkLink session before fetching idle leaderboards', async () => {
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      {
        method: 'POST',
        path: '/api/games/linklink/sessions/ll_AAAAAAAAAAAAAAAAAAAAAA/lease',
        body: { expires_at: 1_800_000_025 },
      },
    ]);
    const registeredFetch = fetchMock.getMockImplementation()!;
    let finishCurrent!: (response: Response) => void;
    const pendingCurrent = new Promise<Response>((resolve) => {
      finishCurrent = resolve;
    });
    fetchMock.mockImplementation((input, init) =>
      String(input).endsWith('/api/games/linklink/session')
        ? pendingCurrent
        : registeredFetch(input, init),
    );
    await renderWithProviders(<LinkLinkGame />, {
      station: 'user',
      route: '/games/linklink',
      role: 'user',
    });
    await screen.findByRole('button', { name: 'Start 6x8' });
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('/linklink/leaderboard')),
    ).toBe(false);
    await act(async () => {
      finishCurrent(
        new Response(JSON.stringify(linkLinkState()), {
          headers: { 'content-type': 'application/json' },
        }),
      );
    });
    expect(await screen.findAllByRole('gridcell')).toHaveLength(48);
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('/linklink/leaderboard')),
    ).toBe(false);
  });

  it('starts LinkLink with positive game credits despite a negative general wallet and switches all six boards', async () => {
    const snapshot = { ...gamesSnapshotWire(), balance: '-10', game_balance: '3' };
    const now = 1_800_000_000;
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: snapshot },
      { method: 'GET', path: '/api/games/linklink/session', body: null },
      ...(['6x8', '8x8', '10x10'] as const).flatMap((spec) =>
        ([7, 30] as const).map((days) => ({
          method: 'GET',
          path: `/api/games/linklink/leaderboard?spec=${spec}&window=${days}d`,
          body: {
            spec,
            window_days: days,
            window_start: now - days * 86400,
            as_of: now,
            rules_version: 2,
            rows: [],
            me: null,
          },
        })),
      ),
    ]);
    const rendered = await renderWithProviders(<LinkLinkGame />, {
      station: 'user',
      route: '/games/linklink',
      role: 'user',
    });
    const start = await screen.findByRole('button', { name: 'Start 6x8' });
    await waitFor(() => expect(start).toBeEnabled());
    await rendered.user.click(
      screen.getByText('Best single-game scores', { selector: 'summary strong' }),
    );
    for (const spec of ['6x8', '8x8', '10x10']) {
      await rendered.user.selectOptions(screen.getByRole('combobox', { name: 'Board size' }), spec);
      for (const days of ['7', '30']) {
        await rendered.user.selectOptions(screen.getByRole('combobox', { name: 'Period' }), days);
        await waitFor(() =>
          expect(
            screen.getByText('No clears for this board size in that period.'),
          ).toBeInTheDocument(),
        );
        expect(
          screen.getByRole('heading', { name: `Best single-game score in the past ${days} days` }),
        ).toBeInTheDocument();
      }
    }
    const requests = new Set(
      fetchMock.mock.calls
        .map(([url]) => String(url))
        .filter((url) => url.includes('/linklink/leaderboard?')),
    );
    expect(requests.size).toBe(6);
  });

  it.each(['linklink', 'rps'] as const)(
    'restores a timed %s session even if the wallet is unavailable',
    async (game) => {
      const puzzle = game === 'linklink';
      installJsonFetchFixtures([
        {
          method: 'GET',
          path: '/api/games',
          status: 503,
          body: { error: { code: 'unavailable', message: 'Wallet unavailable' } },
        },
        {
          method: 'GET',
          path: puzzle ? '/api/games/linklink/session' : '/api/games/rps/state',
          body: puzzle ? linkLinkState() : { kind: 'session', session: rpsStateWire() },
        },
        {
          method: 'POST',
          path: puzzle
            ? '/api/games/linklink/sessions/ll_AAAAAAAAAAAAAAAAAAAAAA/lease'
            : '/api/games/rps/sessions/' + rpsTestSessionID + '/lease',
          body: { expires_at: 1_800_000_015 },
        },
      ]);
      await renderWithProviders(puzzle ? <LinkLinkGame /> : <RPSGame />, {
        station: 'user',
        route: '/games/' + game,
        role: 'user',
      });
      const control = puzzle
        ? (await screen.findAllByRole('gridcell'))[0]
        : await screen.findByRole('button', { name: 'Rock' });
      await waitFor(() => expect(control).toBeEnabled());
      expect(
        within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' }),
      ).toBeEnabled();
    },
  );

  it('renders the recoverable LinkLink board and moves its roving focus with arrows', async () => {
    installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      { method: 'GET', path: '/api/games/linklink/session', body: linkLinkState() },
      {
        method: 'POST',
        path: '/api/games/linklink/sessions/ll_AAAAAAAAAAAAAAAAAAAAAA/matches',
        status: 400,
        body: { error: { code: 'invalid_request', message: 'invalid request' } },
      },
      {
        method: 'POST',
        path: '/api/games/linklink/sessions/ll_AAAAAAAAAAAAAAAAAAAAAA/lease',
        body: { expires_at: 1_800_000_025 },
      },
    ]);
    const rendered = await renderWithProviders(<LinkLinkGame />, {
      station: 'user',
      route: '/games/linklink',
      role: 'user',
    });
    const cells = await screen.findAllByRole('gridcell');
    expect(cells).toHaveLength(48);
    expect(rendered.container.querySelector('a[href$="#game-rankings"]')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'LinkLink' })).toBeInTheDocument();
    expect(within(cells[0]).getByRole('img', { name: 'Apple' })).toBeInTheDocument();
    expect(cells[0]).toHaveTextContent('');
    await waitFor(() => expect(cells[0]).toBeEnabled());
    await rendered.user.click(cells[0]);
    expect(
      screen.getByText('Pick its twin, or tap the same tile again to deselect it.'),
    ).toBeInTheDocument();
    expect(cells[0]).toHaveAttribute('aria-selected', 'true');
    await rendered.user.click(screen.getByRole('button', { name: 'How to play' }));
    const rules = screen.getByRole('dialog', { name: 'How LinkLink works' });
    expect(rules).toHaveTextContent('Clear every pair');
    await rendered.user.click(within(rules).getByRole('button', { name: 'Close rules' }));
    expect(screen.queryByRole('dialog', { name: 'How LinkLink works' })).not.toBeInTheDocument();
    cells[0].focus();
    fireEvent.keyDown(cells[0], { key: 'ArrowRight' });
    expect(cells[1]).toHaveFocus();
    await rendered.user.click(cells[4]);
    await waitFor(() => {
      for (const cell of cells) expect(cell).toHaveAttribute('aria-selected', 'false');
    });
    await rendered.user.click(cells[5]);
    expect(cells[5]).toHaveAttribute('aria-selected', 'true');
  });

  it('requires a frozen-cost LinkLink confirmation and submits one paid start intent', async () => {
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      { method: 'GET', path: '/api/games/linklink/session', body: null },
      {
        method: 'POST',
        path: '/api/games/linklink/sessions',
        status: 201,
        body: linkLinkState(),
      },
      {
        method: 'POST',
        path: '/api/games/linklink/sessions/ll_AAAAAAAAAAAAAAAAAAAAAA/lease',
        body: { expires_at: 1_800_000_025 },
      },
    ]);
    const rendered = await renderWithProviders(<LinkLinkGame />, {
      station: 'user',
      route: '/games/linklink',
      role: 'user',
    });
    const start = await screen.findByRole('button', { name: 'Start 6x8' });
    await waitFor(() => expect(start).toBeEnabled());
    await rendered.user.click(start);
    const dialog = screen.getByRole('alertdialog', { name: 'Review paid start' });
    expect(dialog).toHaveTextContent('3 credits');
    await rendered.user.click(within(dialog).getByRole('button', { name: 'Start 6x8' }));
    expect(await screen.findAllByRole('gridcell')).toHaveLength(48);
    const startCalls = fetchMock.mock.calls.filter(
      ([input, init]) =>
        new URL(String(input), window.location.origin).pathname ===
          '/api/games/linklink/sessions' && init?.method === 'POST',
    );
    expect(startCalls).toHaveLength(1);
    expect(startCalls[0][1]?.body).toBe(JSON.stringify({ spec: '6x8' }));
    expect((startCalls[0][1]?.headers as Headers).get('Idempotency-Key')).toMatch(
      /^[A-Za-z0-9_-]{32}$/,
    );
  });

  it('renders the latest minimal LinkLink terminal summary with exact timing facts', async () => {
    installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: gamesSnapshotWire() },
      {
        method: 'GET',
        path: '/api/games/linklink/session',
        body: {
          session_id: 'll_AAAAAAAAAAAAAAAAAAAAAA',
          spec: '6x8',
          price: '3',
          terminal_reason: 'completed',
          started_at: 1_800_000_000,
          deadline: 1_800_000_150,
          terminal_at: 1_800_000_140,
          pairs_removed: 24,
          total_pairs: 24,
          score: '2410',
        },
      },
    ]);
    const rendered = await renderWithProviders(<LinkLinkGame />, {
      station: 'user',
      route: '/games/linklink',
      locale: 'zh',
      role: 'user',
    });
    expect(await screen.findByText('最后一对，消掉啦！')).toBeInTheDocument();
    const facts = within(screen.getByText('本局用时', { selector: 'dt' }).closest('dl')!);
    expect(facts.getByText('本局用时').parentElement).toHaveTextContent('140 秒');
    expect(facts.getByText('剩余时间').parentElement).toHaveTextContent('10 秒');
    expect(facts.getByText('表现分').parentElement).toHaveTextContent('2,410');
    await rendered.user.click(screen.getByRole('button', { name: '玩法说明' }));
    const rules = screen.getByRole('dialog', { name: '连连看怎么玩' });
    expect(rules).toHaveTextContent('消除所有配对');
    await rendered.user.click(within(rules).getByRole('button', { name: '关闭玩法说明' }));
    expect(screen.queryByRole('dialog', { name: '连连看怎么玩' })).not.toBeInTheDocument();
    await rendered.user.click(screen.getByRole('button', { name: '开始另一局' }));
    const start = screen.getByRole('alertdialog', { name: '确认付费开始' });
    expect(start).not.toHaveTextContent('恢复');
    expect(within(start).queryByRole('button', { name: '继续游玩' })).not.toBeInTheDocument();
    await rendered.user.click(within(start).getByRole('button', { name: '关闭' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByText('最后一对，消掉啦！')).toBeInTheDocument();
  });

  it('renders three viewer-aware RPS seats and only the current gesture action', async () => {
    const snapshot = gamesSnapshotWire();
    snapshot.tutorial_rps_seen = false;
    const state = rpsStateWire();
    state.rule_snapshot.gesture_seconds = 5;
    state.rule_snapshot.pumps_bp = { platform: 0, welfare: 123, thursday: 7 };
    state.seats[0].fun_snapshot = {
      state: 'full',
      completed_count: '10',
      profitable_count: '6',
      rock_count: '4',
      scissors_count: '3',
      paper_count: '3',
    };
    state.seats[1].display_name =
      'A very long opponent name that must wrap safely without becoming authority';
    state.seats[1].timeout_count = '2';
    state.economy.welfare_carry = '0.125';
    installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: snapshot },
      { method: 'GET', path: '/api/games/rps/state', body: { kind: 'session', session: state } },
      {
        method: 'POST',
        path: `/api/games/rps/sessions/${rpsTestSessionID}/lease`,
        body: { expires_at: 1_800_000_015 },
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=quick&board=profit_rate',
        body: emptyRPSBoard('quick', 'profit_rate'),
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=quick&board=net_profit',
        body: emptyRPSBoard('quick', 'net_profit'),
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=standard&board=profit_rate',
        body: emptyRPSBoard('standard', 'profit_rate'),
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=standard&board=net_profit',
        body: emptyRPSBoard('standard', 'net_profit'),
      },
    ]);
    const rendered = await renderWithProviders(<RPSGame />, {
      station: 'user',
      route: '/games/rps',
      role: 'user',
    });
    expect(await screen.findByText('Live match')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'How this table works' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Hidden until reveal')).toHaveLength(3);
    expect(screen.getByText(/A very long opponent name/)).toBeInTheDocument();
    expect(screen.getByText('Rock 4 · 40%')).toBeInTheDocument();
    expect(screen.getByText(/choices made automatically after a timeout/i)).toBeInTheDocument();
    expect(screen.getByText('Automatic actions: 2')).toBeInTheDocument();
    expect(screen.getByText('Current base stake').parentElement).toHaveTextContent(/1 credit$/);
    expect(screen.getByText('Completed base rounds').parentElement).toHaveTextContent('1');
    expect(screen.getByText('Paid-pool ties').parentElement).toHaveTextContent('0');
    expect(screen.getByText('Free-pool ties (limit 6)').parentElement).toHaveTextContent('0');
    expect(screen.getByText('Current pool streaks').parentElement).toHaveTextContent(
      'paid 0 · free 0',
    );
    expect(screen.getByText(/^Welfare carry:/)).toHaveTextContent('Welfare carry: 0.125 credits');
    expect(screen.getByRole('button', { name: 'Rock' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Raise' })).not.toBeInTheDocument();
    await rendered.user.click(screen.getByRole('button', { name: 'How to play' }));
    const rules = screen.getByRole('dialog', { name: 'How three-player RPS works' });
    expect(rules).toHaveTextContent('Three players, three gestures');
    expect(rules).toHaveTextContent('Standard gives you 5 seconds');
    expect(rules).toHaveTextContent('0% to the platform, 1.23% to welfare and 0.07%');
    expect(rules).toHaveTextContent('first nine ordinary stakes');
    expect(rules).toHaveTextContent('latest 30 days');
    fireEvent(rules, new Event('cancel', { bubbles: false, cancelable: true }));
    expect(
      screen.queryByRole('dialog', { name: 'How three-player RPS works' }),
    ).not.toBeInTheDocument();
    await act(async () => {
      await rendered.i18n.changeLanguage('zh');
    });
    await rendered.user.click(screen.getByRole('button', { name: '玩法说明' }));
    const chineseRules = screen.getByRole('dialog', { name: '三人猜拳怎么玩' });
    expect(chineseRules).toHaveTextContent('三名玩家，三种手势');
    expect(chineseRules).toHaveTextContent('出招限时 5 秒');
    expect(chineseRules).toHaveTextContent('平台 0%、低保 1.23%、疯四 0.07%');
    await rendered.user.click(within(chineseRules).getByRole('button', { name: '关闭玩法说明' }));
    expect(screen.queryByRole('dialog', { name: '三人猜拳怎么玩' })).not.toBeInTheDocument();
  });

  it('locks new RPS queue intent after an unknown response and replays the same identity', async () => {
    const snapshot = gamesSnapshotWire();
    snapshot.tutorial_rps_seen = true;
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: snapshot },
      {
        method: 'GET',
        path: '/api/games/rps/state',
        body: { kind: 'idle', tutorial_seen: true, modes: snapshot.rps.modes },
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=quick&board=profit_rate',
        body: emptyRPSBoard('quick', 'profit_rate'),
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=quick&board=net_profit',
        body: emptyRPSBoard('quick', 'net_profit'),
      },
    ]);
    const fixtures = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const target = new URL(String(input), window.location.origin);
      if (target.pathname === '/api/games/rps/queue' && init?.method === 'POST') {
        throw new TypeError('synthetic connection loss');
      }
      return fixtures(input, init);
    });
    const rendered = await renderWithProviders(<RPSGame />, {
      station: 'user',
      route: '/games/rps',
      role: 'user',
    });
    const join = await screen.findByRole('button', { name: 'Join Quick queue' });
    await rendered.user.click(join);
    expect(await screen.findByText(/result could not be confirmed/i)).toBeInTheDocument();
    expect(join).toBeDisabled();

    await rendered.user.click(screen.getByRole('button', { name: /Retry the same action/i }));
    await waitFor(() => {
      const queueCalls = fetchMock.mock.calls.filter(
        ([input, init]) =>
          new URL(String(input), window.location.origin).pathname === '/api/games/rps/queue' &&
          init?.method === 'POST',
      );
      expect(queueCalls).toHaveLength(2);
      expect((queueCalls[0][1]?.headers as Headers).get('Idempotency-Key')).toBe(
        (queueCalls[1][1]?.headers as Headers).get('Idempotency-Key'),
      );
      expect(queueCalls[0][1]?.body).toBe(queueCalls[1][1]?.body);
    });
  });

  it('re-reads authoritative RPS state instead of installing a stale queue receipt', async () => {
    const snapshot = gamesSnapshotWire();
    snapshot.tutorial_rps_seen = true;
    const state = rpsStateWire();
    state.mode = 'quick';
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: snapshot },
      {
        method: 'GET',
        path: '/api/games/rps/state',
        body: { kind: 'idle', tutorial_seen: true, modes: snapshot.rps.modes },
      },
      {
        method: 'POST',
        path: '/api/games/rps/queue',
        status: 202,
        body: {
          id: 'rpsq_AAAAAAAAAAAAAAAAAAAAAA',
          mode: 'quick',
          state: 'waiting',
          revision: '1',
          deadline: 1_800_000_120,
          server_now: 1_800_000_000,
        },
      },
      {
        method: 'POST',
        path: `/api/games/rps/sessions/${rpsTestSessionID}/lease`,
        body: { expires_at: 1_800_000_015 },
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=quick&board=profit_rate',
        body: emptyRPSBoard('quick', 'profit_rate'),
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=quick&board=net_profit',
        body: emptyRPSBoard('quick', 'net_profit'),
      },
    ]);
    const fixtures = fetchMock.getMockImplementation()!;
    let stateReads = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const target = new URL(String(input), window.location.origin);
      if (target.pathname === '/api/games/rps/state' && (init?.method ?? 'GET') === 'GET') {
        stateReads += 1;
        if (stateReads > 1)
          return new Response(JSON.stringify({ kind: 'session', session: state }), {
            status: 200,
            headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
          });
      }
      return fixtures(input, init);
    });
    const rendered = await renderWithProviders(<RPSGame />, {
      station: 'user',
      route: '/games/rps',
      role: 'user',
    });
    await rendered.user.click(await screen.findByRole('button', { name: 'Join Quick queue' }));
    expect(await screen.findByText('Live match')).toBeInTheDocument();
    expect(screen.queryByText('Waiting for two more players')).not.toBeInTheDocument();
    expect(stateReads).toBeGreaterThanOrEqual(2);
  });

  it('finds a live RPS match during the queue countdown without streaming responses', async ({
    onTestFinished,
  }) => {
    const support = vi.spyOn(accountStream, 'supportsAccountStream').mockReturnValue(false);
    onTestFinished(() => support.mockRestore());
    const snapshot = gamesSnapshotWire();
    const queue = {
      id: 'rpsq_AAAAAAAAAAAAAAAAAAAAAA',
      mode: 'standard',
      state: 'waiting',
      revision: '1',
      deadline: 1_800_000_120,
      server_now: 1_800_000_000,
    };
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: snapshot },
      { method: 'GET', path: '/api/games/rps/state', body: { kind: 'queue', queue } },
      {
        method: 'POST',
        path: `/api/games/rps/sessions/${rpsTestSessionID}/lease`,
        body: { expires_at: 1_800_000_015 },
      },
    ]);
    const fixtures = fetchMock.getMockImplementation()!;
    let matched = false;
    fetchMock.mockImplementation(async (input, init) => {
      if (matched && String(input).endsWith('/api/games/rps/state'))
        return Response.json({ kind: 'session', session: rpsStateWire() });
      return fixtures(input, init);
    });
    const view = await renderWithProviders(<RPSGame />, {
      station: 'user',
      route: '/games/rps',
      role: 'user',
    });
    act(() => {
      view.queryClient.setQueryData(userKeys.session, { user: { id: '71' } });
    });
    expect(await screen.findByText('Waiting for the other seats to fill…')).toBeInTheDocument();
    matched = true;
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rock' })).toBeEnabled(), {
      timeout: 2500,
    });
    expect(fetchMock.mock.calls.some(([path]) => String(path) === '/api/events')).toBe(false);
    expect(screen.getByText('Checking match status regularly')).toBeInTheDocument();
  });

  it('keeps a newer identity epoch when a slower state GET resolves late', async () => {
    const snapshot = gamesSnapshotWire();
    snapshot.tutorial_rps_seen = true;
    const currentState = rpsStateWire('gesture', '7', '2');
    const staleState = rpsStateWire('gesture', '99', '1');
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: snapshot },
      {
        method: 'GET',
        path: '/api/games/rps/state',
        body: { kind: 'session', session: currentState },
      },
      {
        method: 'POST',
        path: `/api/games/rps/sessions/${rpsTestSessionID}/lease`,
        body: { expires_at: 1_800_000_015 },
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=standard&board=profit_rate',
        body: emptyRPSBoard('standard', 'profit_rate'),
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=standard&board=net_profit',
        body: emptyRPSBoard('standard', 'net_profit'),
      },
    ]);
    const fixtures = fetchMock.getMockImplementation()!;
    let reads = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const target = new URL(String(input), window.location.origin);
      if (target.pathname === '/api/games/rps/state' && (init?.method ?? 'GET') === 'GET') {
        reads += 1;
        if (reads > 1)
          return new Response(JSON.stringify({ kind: 'session', session: staleState }), {
            status: 200,
            headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
          });
      }
      return fixtures(input, init);
    });
    const rendered = await renderWithProviders(<RPSGame />, {
      station: 'user',
      route: '/games/rps',
      role: 'user',
    });
    expect(await screen.findByText('Live match')).toBeInTheDocument();
    await act(async () => {
      await rendered.queryClient.refetchQueries({ queryKey: rpsKeys.state });
    });
    expect(rendered.queryClient.getQueryData(rpsKeys.state)).toMatchObject({
      kind: 'session',
      session: { identityEpoch: '2', revision: '7' },
    });
  });

  it('shows exact RPS commitments and blocks a mode the balance cannot cover', async () => {
    const snapshot = gamesSnapshotWire();
    snapshot.balance = '4';
    snapshot.tutorial_rps_seen = true;
    installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: snapshot },
      {
        method: 'GET',
        path: '/api/games/rps/state',
        body: { kind: 'idle', tutorial_seen: true, modes: snapshot.rps.modes },
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=quick&board=profit_rate',
        body: emptyRPSBoard('quick', 'profit_rate'),
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=quick&board=net_profit',
        body: emptyRPSBoard('quick', 'net_profit'),
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=standard&board=profit_rate',
        body: emptyRPSBoard('standard', 'profit_rate'),
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=standard&board=net_profit',
        body: emptyRPSBoard('standard', 'net_profit'),
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=deathmatch&board=profit_rate',
        body: emptyRPSBoard('deathmatch', 'profit_rate'),
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=deathmatch&board=net_profit',
        body: emptyRPSBoard('deathmatch', 'net_profit'),
      },
    ]);
    const rendered = await renderWithProviders(<RPSGame />, {
      station: 'user',
      route: '/games/rps',
      role: 'user',
    });
    const standard = await screen.findByRole('button', { name: /Standard/ });
    expect(screen.getByText(/Quick gives you 10 seconds/)).toHaveTextContent('1% to the platform');
    expect(standard).toHaveTextContent('Entry amount: 10 credits');
    await rendered.user.click(standard);
    expect(screen.getByRole('button', { name: 'Join Standard queue' })).toBeDisabled();
    expect(screen.getByText(/cannot cover this mode’s entry amount/i)).toBeInTheDocument();

    const deathmatch = screen.getByRole('button', { name: /Deathmatch/ });
    expect(deathmatch).toHaveTextContent('Entry amount: 4 credits');
    await rendered.user.click(deathmatch);
    await rendered.user.click(screen.getByRole('button', { name: 'Join Deathmatch queue' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Deathmatch' });
    expect(dialog).toHaveTextContent('Entry amount: 4 credits');
    await rendered.user.click(standard);
    expect(dialog).toHaveTextContent('Entry amount: 4 credits');
    expect(within(dialog).getByRole('button', { name: /join deathmatch/i })).toBeEnabled();
  });

  it('keeps a viewed RPS result after a committed ACK loses its response without IntersectionObserver', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const snapshot = gamesSnapshotWire();
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: snapshot },
      { method: 'GET', path: '/api/games/rps/state', body: rpsPendingResult() },
    ]);
    const fixtures = fetchMock.getMockImplementation()!;
    let acknowledgements = 0;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/pending-result/ack')) {
        acknowledgements++;
        throw new TypeError('reply lost after commit');
      }
      if (acknowledgements && String(input).endsWith('/api/games/rps/state'))
        return Response.json({ kind: 'idle', tutorial_seen: true, modes: snapshot.rps.modes });
      return fixtures(input, init);
    });
    const view = await renderWithProviders(<RPSGame />, {
      station: 'user',
      route: '/games/rps',
      role: 'user',
    });
    await screen.findByText('Identity-hidden seat');
    const net = view.container.querySelector('.rps-result__net-row')!;
    expect(acknowledgements).toBe(0);
    vi.spyOn(net, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 240, 44));
    fireEvent.scroll(window);
    const dismiss = await screen.findByRole(
      'button',
      { name: 'Back to the lobby' },
      { timeout: 2000 },
    );
    expect(screen.getByText('Identity-hidden seat')).toBeInTheDocument();
    expect(acknowledgements).toBe(1);
    await view.user.click(dismiss);
    expect(screen.queryByText('Identity-hidden seat')).not.toBeInTheDocument();
  });

  it('ACKs a complete RPS result only after it becomes visible', async () => {
    const setVisible = mockResultVisibility(false);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      window.setTimeout(() => callback(performance.now()), 0),
    );
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => window.clearTimeout(handle));
    const snapshot = gamesSnapshotWire();
    snapshot.tutorial_rps_seen = true;
    const pending = {
      kind: 'pending_result',
      result: {
        session_id: rpsTestSessionID,
        mode: 'quick',
        terminal_reason: 'quick_resolved',
        own_seat_no: 0,
        own_input: '1',
        own_returned: '2',
        own_wallet_net: '1',
        // Historical pending results did not expose transfer or gesture details.
        own_buy_in: null,
        own_cash_out: null,
        seats: [
          { seat_no: 0, result: 'win', gesture: null },
          { seat_no: 1, result: 'loss', gesture: null },
          { seat_no: 2, result: 'deidentified', gesture: null },
        ],
        created_at: 1_800_000_000,
      },
    };
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: snapshot },
      { method: 'GET', path: '/api/games/rps/state', body: pending },
      { method: 'POST', path: '/api/games/rps/pending-result/ack', status: 204, body: undefined },
    ]);
    await renderWithProviders(<RPSGame />, { station: 'user', route: '/games/rps', role: 'user' });
    expect(await screen.findByRole('heading', { name: 'Quick' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Leaderboards' })).not.toBeInTheDocument();
    expect(screen.getByText('Identity-hidden seat')).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).endsWith('/pending-result/ack')),
    ).toBe(false);
    act(() => setVisible(true));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).endsWith('/api/games/rps/pending-result/ack') && init?.method === 'POST',
        ),
      ).toBe(true),
    );
  });

  it('keeps the pre-terminal lease long enough to render and ACK during maintenance', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      window.setTimeout(() => callback(performance.now()), 0),
    );
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => window.clearTimeout(handle));
    const snapshot = gamesSnapshotWire();
    snapshot.tutorial_rps_seen = true;
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: snapshot },
      {
        method: 'GET',
        path: '/api/games/rps/state',
        body: { kind: 'session', session: rpsStateWire() },
      },
      {
        method: 'POST',
        path: `/api/games/rps/sessions/${rpsTestSessionID}/lease`,
        body: { expires_at: 1_800_000_015 },
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=standard&board=profit_rate',
        body: emptyRPSBoard('standard', 'profit_rate'),
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=standard&board=net_profit',
        body: emptyRPSBoard('standard', 'net_profit'),
      },
      { method: 'POST', path: '/api/games/rps/pending-result/ack', status: 204, body: undefined },
    ]);
    const fixtures = fetchMock.getMockImplementation()!;
    let maintenance = false;
    fetchMock.mockImplementation(async (input, init) => {
      const target = new URL(String(input), window.location.origin);
      if (maintenance && target.pathname === '/api/games') {
        return new Response(JSON.stringify({ error: { code: 'maintenance', message: 'down' } }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      }
      return fixtures(input, init);
    });
    const rendered = await renderWithProviders(<RPSGame />, {
      station: 'user',
      route: '/games/rps',
      role: 'user',
    });
    expect(await screen.findByText('Live match')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).endsWith(`/api/games/rps/sessions/${rpsTestSessionID}/lease`) &&
            init?.method === 'POST',
        ),
      ).toBe(true),
    );
    maintenance = true;
    await act(async () => {
      await rendered.queryClient.refetchQueries({ queryKey: gameKeys.snapshot });
    });
    act(() => {
      rendered.queryClient.setQueryData(rpsKeys.state, normalizeRPSHome(rpsPendingResult()));
    });
    expect(await screen.findByText('Match result')).toBeInTheDocument();
    expect(screen.getByText(/Maintenance is active/i)).toBeInTheDocument();
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).endsWith('/api/games/rps/pending-result/ack') && init?.method === 'POST',
        ),
      ).toBe(true),
    );
  });

  it('does not reveal or ACK a newly arriving private RPS result during maintenance', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      window.setTimeout(() => callback(performance.now()), 0),
    );
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => window.clearTimeout(handle));
    const snapshot = gamesSnapshotWire();
    snapshot.tutorial_rps_seen = true;
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/games', body: snapshot },
      {
        method: 'GET',
        path: '/api/games/rps/state',
        body: { kind: 'idle', tutorial_seen: true, modes: snapshot.rps.modes },
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=quick&board=profit_rate',
        body: emptyRPSBoard('quick', 'profit_rate'),
      },
      {
        method: 'GET',
        path: '/api/games/rps/leaderboard?mode=quick&board=net_profit',
        body: emptyRPSBoard('quick', 'net_profit'),
      },
    ]);
    const fixtures = fetchMock.getMockImplementation()!;
    let maintenance = false;
    fetchMock.mockImplementation(async (input, init) => {
      const target = new URL(String(input), window.location.origin);
      if (maintenance && target.pathname === '/api/games') {
        return new Response(JSON.stringify({ error: { code: 'maintenance', message: 'down' } }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      }
      return fixtures(input, init);
    });
    const rendered = await renderWithProviders(<RPSGame />, {
      station: 'user',
      route: '/games/rps',
      role: 'user',
    });
    expect(await screen.findByRole('button', { name: 'Join Quick queue' })).toBeInTheDocument();
    maintenance = true;
    await act(async () => {
      await rendered.queryClient.refetchQueries({ queryKey: gameKeys.snapshot });
    });
    act(() => {
      rendered.queryClient.setQueryData(
        rpsKeys.state,
        normalizeRPSHome({
          kind: 'pending_result',
          result: {
            session_id: rpsTestSessionID,
            mode: 'quick',
            terminal_reason: 'quick_resolved',
            own_seat_no: 0,
            own_input: '1',
            own_returned: '2',
            own_wallet_net: '1',
            // Historical pending results did not expose transfer or gesture details.
            own_buy_in: null,
            own_cash_out: null,
            seats: [
              { seat_no: 0, result: 'win', gesture: null },
              { seat_no: 1, result: 'loss', gesture: null },
              { seat_no: 2, result: 'loss', gesture: null },
            ],
            created_at: 1_800_000_000,
          },
        }),
      );
    });
    expect(await screen.findByText('Maintenance')).toBeInTheDocument();
    expect(screen.queryByText('Match result')).not.toBeInTheDocument();
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          String(input).endsWith('/api/games/rps/pending-result/ack') && init?.method === 'POST',
      ),
    ).toBe(false);
  });
});
