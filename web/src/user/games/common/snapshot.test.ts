import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { normalizeGamesSnapshot, useGamesSnapshot } from './snapshot';
import { gamesSnapshotWire } from './testFixtures';

describe('games snapshot normalizer', () => {
  it('accepts response extensions without exposing them and keeps signed wallets', () => {
    const wire = gamesSnapshotWire();
    wire.balance = '-1';
    wire.game_balance = '-0.001';
    const extended = {
      ...wire,
      future_label: 'extra',
      rps: { ...wire.rps, future_mode_label: 'extra' },
      blackjack: { ...wire.blackjack, future_table_label: 'extra' },
    };
    const normalized = normalizeGamesSnapshot(extended);
    expect(normalized).toEqual(normalizeGamesSnapshot(wire));
    expect(normalized.balance).toBe('-1');
    expect(normalized.gameBalance).toBe('-0.001');
    expect(() => normalizeGamesSnapshot({ ...extended, balance: 1 })).toThrow();
    expect(() => normalizeGamesSnapshot({ ...extended, blackjack: null })).toThrow();
  });
  it('accepts the current server projection with new game onboarding fields', () => {
    const wire = JSON.parse(
      readFileSync(
        resolve(
          process.cwd(),
          '..',
          'internal/game/fishing/runtime/testdata/contracts/games-snapshot.json',
        ),
        'utf8',
      ),
    );
    wire.onboarding.future_game = { items: [], all_completed: true };
    expect(normalizeGamesSnapshot(wire).lakenotes.enabled).toBe(false);
  });
  it('accepts current and historical battle durations without accepting intermediate values', () => {
    const wire = gamesSnapshotWire();
    if (!('plan_seconds' in wire.likes) || !('bid_seconds' in wire.bidding))
      throw new Error('Unexpected game fixture');
    for (const seconds of [30, 20]) {
      wire.likes.plan_seconds = seconds;
      expect(() => normalizeGamesSnapshot(wire)).not.toThrow();
    }
    for (const seconds of [19, 21, 29, 31, 30.5]) {
      wire.likes.plan_seconds = seconds;
      expect(() => normalizeGamesSnapshot(wire)).toThrow(/phase duration/i);
    }
    wire.likes.plan_seconds = 30;
    wire.bidding.bid_seconds = 30;
    expect(() => normalizeGamesSnapshot(wire)).toThrow(/phase duration/i);
  });
  it('accepts disabled quick buttons and rejects invalid configured amounts', () => {
    const wire = gamesSnapshotWire();
    wire.blackjack.quick_stakes = [];
    expect(normalizeGamesSnapshot(wire).blackjack.quick_stakes).toEqual([]);
    for (const stakes of [
      ['1000', '1000'],
      ['5000', '1000'],
      ['1500'],
      ['51000'],
      Array(9).fill('1000'),
    ]) {
      wire.blackjack.quick_stakes = stakes;
      expect(() => normalizeGamesSnapshot(wire)).toThrow(/quick stakes/i);
    }
  });

  it('keeps closed sub-capabilities and large exact balances distinct from empty data', () => {
    const value = normalizeGamesSnapshot(gamesSnapshotWire());
    expect(value.balance).toBe('12345678901234567890.125');
    expect(value.linklink.specs['8x8'].enabled).toBe(false);
    expect(value.rps.modes.deathmatch.base).toBe('3');
  });

  it('accepts canonical zero prices only for disabled LinkLink and RPS capabilities', () => {
    const disabled = gamesSnapshotWire();
    disabled.linklink.enabled = false;
    disabled.rps.enabled = false;
    for (const spec of Object.values(disabled.linklink.specs)) {
      spec.enabled = false;
      spec.price = '0';
    }
    for (const mode of Object.values(disabled.rps.modes)) {
      mode.enabled = false;
      mode.base = '0';
    }
    expect(normalizeGamesSnapshot(disabled).rps.modes.quick.base).toBe('0');

    disabled.linklink.specs['6x8'].enabled = true;
    expect(() => normalizeGamesSnapshot(disabled)).toThrow(/enabled price|capability matrix/i);
    disabled.linklink.specs['6x8'].enabled = false;
    disabled.rps.modes.quick.enabled = true;
    expect(() => normalizeGamesSnapshot(disabled)).toThrow(/enabled base|capability matrix/i);
  });

  it('preserves independently configured child gates while a parent or master gate is closed', () => {
    const layered = gamesSnapshotWire();
    layered.games_enabled = false;
    layered.linklink.enabled = false;
    layered.rps.enabled = false;
    const parsed = normalizeGamesSnapshot(layered);
    expect(parsed.gamesEnabled).toBe(false);
    expect(parsed.fishing.enabled).toBe(true);
    expect(parsed.linklink.specs['6x8'].enabled).toBe(true);
    expect(parsed.rps.modes.quick.enabled).toBe(true);
  });

  it('accepts the signed SM128 account balance range and rejects overflow', () => {
    const boundary = gamesSnapshotWire();
    boundary.balance = '-170141183460469231731687303715884105.727';
    expect(normalizeGamesSnapshot(boundary).balance).toBe(boundary.balance);
    boundary.balance = '170141183460469231731687303715884105.728';
    expect(() => normalizeGamesSnapshot(boundary)).toThrow(/snapshot balance/i);
  });

  it('requires every ordered reward fact and a consistent completion summary', () => {
    const wire = gamesSnapshotWire();
    expect(
      normalizeGamesSnapshot(wire).onboarding.linklink.items.map((item) => item.reward),
    ).toEqual(['1000', '2000', '3000']);
    expect(
      normalizeGamesSnapshot(wire).onboarding.blackjack.items.map((item) => item.reward),
    ).toEqual(['1000', '2000', '3000', '4000', '5000']);
    wire.onboarding.rps.items[0].completed = true;
    expect(normalizeGamesSnapshot(wire).onboarding.rps.items[0].completed).toBe(true);
    const wrongReward = structuredClone(wire);
    wrongReward.onboarding.rps.items[0].reward = '2000';
    const duplicate = structuredClone(wire);
    duplicate.onboarding.rps.items[1].key = 'quick';
    const incomplete = structuredClone(wire);
    incomplete.onboarding.fishing.items.pop();
    const wrongAsset = structuredClone(wire);
    wrongAsset.onboarding.fishing.items[0].asset_type = 'game';
    const inconsistent = structuredClone(wire);
    inconsistent.onboarding.rps.all_completed = true;
    for (const invalid of [wrongReward, duplicate, incomplete, wrongAsset, inconsistent])
      expect(() => normalizeGamesSnapshot(invalid)).toThrow(/onboarding/i);
  });

  it('reads displayed lobby settings independently of server-side queue and payout rules', () => {
    const extra = { ...gamesSnapshotWire(), extra: true };
    expect(normalizeGamesSnapshot(extra)).toEqual(normalizeGamesSnapshot(gamesSnapshotWire()));
    const money = gamesSnapshotWire();
    money.fishing.bait_prices.worm = '1.0';
    expect(() => normalizeGamesSnapshot(money)).toThrow(/invalid game data/i);
    const pumps = gamesSnapshotWire();
    pumps.rps.modes.quick.pumps_bp = { platform: 9_999, welfare: 1, thursday: 0 };
    expect(normalizeGamesSnapshot(pumps).rps.modes.quick.queueSeconds).toBe(pumps.rps.modes.quick.queue_seconds);
    const capacity = gamesSnapshotWire();
    capacity.rps.modes.quick.queue_capacity = 4_095;
    expect(normalizeGamesSnapshot(capacity).rps.modes.quick.base).toBe(capacity.rps.modes.quick.base);
    capacity.rps.modes.quick.queue_seconds = -1;
    expect(() => normalizeGamesSnapshot(capacity)).toThrow(/queue seconds/i);
  });

  it('pauses 10s interval, focus, and reconnect refetches during active play', async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(gamesSnapshotWire()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      const view = renderHook(({ paused }: { paused: boolean }) => useGamesSnapshot({ paused }), {
        initialProps: { paused: true },
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(QueryClientProvider, { client }, children),
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      view.rerender({ paused: false });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      view.unmount();
    } finally {
      visibility.mockRestore();
      client.clear();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
