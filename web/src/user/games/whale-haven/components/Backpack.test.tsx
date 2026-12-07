import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../../test/unit/support';
import { WHALE_HOME_STATUSES } from '../../common/useWhaleHavenOpen';
import { creditHistoryKeys } from '../../../features/credits/queries';
import { coreKeys } from '../../../features/core/queries';
import { act as performWhaleAction, fetchProfile, type Profile } from '../api';
import { bowlRefillStatusLabel, formatBowlGrams } from '../copy';
import type { GameSnapshot } from '../game/types';
import { WhaleHavenPage } from '../WhaleHavenPage';
import { Backpack } from './Backpack';

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  fetchProfile: vi.fn(),
  act: vi.fn(),
  searchNeighbors: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../../components/UserPageGate', () => ({
  UserPageGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../../../data', () => ({
  useUserSession: () => ({ data: { user: { id: '7' } } }),
  userKeys: { session: ['user', 'session'], me: ['user', 'me'] },
}));

vi.mock('../audio/soundEngine', () => ({
  soundEngine: {
    mount: () => () => undefined,
    play: vi.fn(),
    getSettings: () => ({ sfxEnabled: false, ambientEnabled: false, volume: 0.5 }),
    updateSettings: vi.fn(),
  },
}));

function makeSnapshot(overrides: Partial<GameSnapshot> = {}): GameSnapshot {
  return {
    revision: 4,
    interactionAffectionRemaining: 3,
    lastTickAt: 1_800_000_000_000,
    playerUid: 7,
    playerNickname: 'Captain',
    playerAnonymousCode: '1024',
    gameProfilePublic: false,
    wallet: {
      generalMilli: '50000000',
      gameMilli: '0',
      pearls: 10,
      conchShards: 0,
      siteDayKey: '2026-12-06',
      dailyPearlExchanged: 0,
      dailySocialPearlsGained: 0,
      dailyConchShardsGained: 0,
    },
    inventory: {
      silver_fish: 0,
      chazuke: 0,
      sweet_shrimp: 0,
      berry_teacake: 0,
    },
    whale: {
      name: '小鲸鱼',
      hasCompletedNaming: true,
      satiety: 45,
      mood: 80,
      affection: 20,
      outfit: 'maid_classic',
      renderMode: 'sprite',
      location: { kind: 'home' },
      tempEmotion: null,
    },
    home: {
      troughGrams: 0.4,
      troughFeedType: 'chazuke',
      unclaimedPearls: 0,
      pearlProgress: 0,
      ownedDecor: [],
      equippedDecor: [],
    },
    guestVisit: null,
    neighbors: [],
    footprints: {},
    logs: [],
    ...overrides,
  };
}

const sampleValues: Record<string, number> = {
  trough_grams: 360,
  feed_silver_fish_price_milli: 10_000_000,
  feed_silver_fish_grams: 180,
  feed_chazuke_price_milli: 20_000_000,
  feed_chazuke_grams: 180,
  feed_sweet_shrimp_price_milli: 25_000_000,
  feed_sweet_shrimp_grams: 180,
  feed_berry_teacake_price_milli: 5_000_000,
  conch_cost_shards: 5,
  coupon_discount_bp: 2000,
  guest_wage_bp: 2000,
  daily_social_pearls: 5,
};

describe('Whale Haven bowl precision, status split, and chazuke general-credits feed', () => {
  it('registers needs_keeper_meal after hungry and formats sub-gram bowls and <=10g nearly-full labels', () => {
    expect(WHALE_HOME_STATUSES.indexOf('needs_keeper_meal')).toBe(
      WHALE_HOME_STATUSES.indexOf('hungry') + 1,
    );
    expect(formatBowlGrams(0)).toBe('0g');
    expect(formatBowlGrams(0.35)).toBe('<1g');
    expect(formatBowlGrams(0.99, true)).toBe('<1 g');
    expect(formatBowlGrams(180)).toBe('180g');

    const zh = (z: string) => z;
    const en = (_z: string, e: string) => e;
    expect(bowlRefillStatusLabel(0, 360, zh)).toBe('+ 添饭');
    expect(bowlRefillStatusLabel(349.9, 360, zh)).toBe('+ 添饭');
    expect(bowlRefillStatusLabel(350, 360, zh)).toBe('接近满碗');
    expect(bowlRefillStatusLabel(355, 360, en)).toBe('Nearly full');
    expect(bowlRefillStatusLabel(360, 360, zh)).toBe('已满碗');
    expect(bowlRefillStatusLabel(360, 360, en)).toBe('Bowl full');
  });

  it('contrasts general credits on chazuke against game credits directly on grid cards and purchase controls even with 0 game credits', async () => {
    const onBuyFeed = vi.fn();
    const { user } = await renderWithProviders(
      <Backpack
        snapshot={makeSnapshot()}
        values={sampleValues}
        onBuyFeed={onBuyFeed}
        onUseFeed={vi.fn()}
        onToggleDecor={vi.fn()}
        onToggleAutoRefill={vi.fn()}
        onActivateAroma={vi.fn()}
        onSpinConchGacha={vi.fn()}
      />,
      { station: 'user', locale: 'zh' },
    );

    const inventory = screen.getByRole('region', { name: '物品栏' });
    const riceSlot = within(inventory).getByRole('button', { name: /白米饭/ });
    const chazukeSlot = within(inventory).getByRole('button', { name: /茶泡饭/ });
    expect(riceSlot).toHaveTextContent('10,000 游戏积分');
    expect(chazukeSlot).toHaveTextContent('20,000 通用悠哉积分');
    expect(chazukeSlot.querySelector('img')).toHaveAttribute(
      'src',
      '/assets/whale-haven/props/rice-bowl-chazuke.webp',
    );

    await user.click(chazukeSlot);
    const selection = screen.getByRole('region', { name: '当前道具' });
    expect(within(selection).getByRole('heading', { name: '茶泡饭' })).toBeVisible();
    expect(selection).toHaveTextContent('当前可用');
    expect(selection).toHaveTextContent('50,000');
    expect(selection).toHaveTextContent('通用悠哉积分');

    const qtyInput = within(selection).getByRole('spinbutton', { name: /购买份数/ });
    await user.clear(qtyInput);
    await user.type(qtyInput, '2');
    expect(selection).toHaveTextContent('合计');
    expect(selection).toHaveTextContent('40,000');

    await user.click(within(selection).getByRole('button', { name: '购买口粮' }));
    expect(onBuyFeed).toHaveBeenCalledWith('chazuke', 2);
  });

  it('renders <1g and Nearly full on the stage, preserves quantity on purchase error, and invalidates general/game wallet caches on purchase', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const initialSnap = makeSnapshot({
      home: {
        troughGrams: 0.4,
        troughFeedType: 'chazuke',
        unclaimedPearls: 0,
        pearlProgress: 0,
        ownedDecor: [],
        equippedDecor: [],
      },
    });
    const baseProfile: Profile = {
      snapshot: initialSnap,
      settings: { enabled: true, exchange_enabled: true, values: sampleValues },
      settings_revision: '1',
      timezone_offset_minutes: 480,
      social: { open: true, door: '1024', accept_work: true, away: null, guests: [] },
    };
    vi.mocked(fetchProfile).mockResolvedValue(baseProfile);
    vi.mocked(performWhaleAction)
      .mockRejectedValueOnce(new Error('通用悠哉积分不足，需要 40,000。'))
      .mockImplementationOnce(async () => ({
        ...baseProfile,
        snapshot: makeSnapshot({
          revision: 5,
          wallet: { ...initialSnap.wallet, generalMilli: '10000000' },
          inventory: { ...initialSnap.inventory, chazuke: 2 },
          home: { ...initialSnap.home, troughGrams: 352 },
        }),
      }));

    const view = await renderWithProviders(<WhaleHavenPage />, { station: 'user', locale: 'en' });
    const meKey = coreKeys.me('7');
    const historyKey = [...creditHistoryKeys.account('7'), { page: '1' }];
    view.queryClient.setQueryData(coreKeys.session, { user: { id: '7' } });
    view.queryClient.setQueryData(meKey, { credits: '50000' });
    view.queryClient.setQueryData(historyKey, {});

    expect(await screen.findByLabelText('Feed remaining')).toHaveTextContent('<1g');

    await view.user.click(screen.getByRole('button', { name: 'Bag' }));
    await view.user.click(screen.getByRole('button', { name: /Ochazuke/ }));
    const qtyInput = screen.getByRole('spinbutton', { name: /Servings to buy/ });
    await view.user.clear(qtyInput);
    await view.user.type(qtyInput, '2');
    await view.user.click(screen.getByRole('button', { name: 'Buy feed' }));

    const confirmDialog = await screen.findByRole('alertdialog', {
      name: 'Buy Ochazuke rice bowl ×2',
    });
    expect(confirmDialog).toHaveTextContent('40,000');
    expect(confirmDialog).toHaveTextContent('general credits');

    await view.user.click(within(confirmDialog).getByRole('button', { name: 'Confirm' }));
    expect(await within(confirmDialog).findByRole('alert')).toHaveTextContent(
      '通用悠哉积分不足，需要 40,000。',
    );
    expect(qtyInput).toHaveValue(2);

    await view.user.click(within(confirmDialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Purchased Ochazuke rice bowl ×2 with general credits.',
    );
    expect(screen.getByText('Nearly full')).toBeInTheDocument();
    expect(view.queryClient.getQueryState(coreKeys.session)?.isInvalidated).toBe(true);
    expect(view.queryClient.getQueryState(meKey)?.isInvalidated).toBe(true);
    expect(view.queryClient.getQueryState(historyKey)?.isInvalidated).toBe(true);
  });
});
