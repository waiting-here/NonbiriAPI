import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { createGachaPort } from '../activities/gacha/api';
import { gachaSnapshot } from '../../../test/fixtures/gacha';
import { HomeDashboard } from './HomePage';
import { coreKeys } from '../features/core/queries';
import { normalizeUserEnvelope } from '../features/core/normalizers';
import type { HomeAdapters } from '../features/core/types';

const profile = normalizeUserEnvelope(
  JSON.parse(
    readFileSync(resolve(process.cwd(), '../internal/auth/testdata/user_envelope.json'), 'utf8'),
  ),
);

const gamesEnabledAdapters: HomeAdapters = {
  checkin: { state: 'unavailable' },
  gameCheckin: { state: 'unavailable' },
  games: {
    state: 'available',
    load: async () => [],
  },
  announcements: { state: 'unavailable' },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('HomeDashboard 3-item reminder horizontal bar', () => {
  it.each(['check-in', 'limited-check-in'] as const)(
    'refreshes the gacha reminder on return after %s',
    async (action) => {
      const limited = action === 'limited-check-in';
      let entryReads = 0;
      let canCheckin = true;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: unknown) => {
          const path = new URL(String(input), 'http://user.test').pathname;
          if (path === '/api/caller-key') {
            return new Response('null', {
              status: 200,
              headers: { 'Content-Type': 'application/json', 'X-Caller-Key-Generation': '0' },
            });
          }
          if (path === '/api/models') {
            return Response.json({
              data: [],
              next_cursor: null,
              pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
            });
          }
          if (path === '/api/charity/models') {
            return Response.json({
              models: [],
              donation_intake: 'closed',
              server_now: 1_800_000_000,
              pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
            });
          }
          if (path === '/api/games/whale-haven/availability') {
            return Response.json({
              enabled: true,
              exchange_enabled: true,
              home_status: 'foraging',
            });
          }
          if (path === '/api/attendance/entry') {
            return Response.json({
              enabled: false,
              signable_count: 0,
              first_title: '',
              site_date: new Date(Date.now() + 480 * 60_000).toISOString().slice(0, 10),
              timezone_offset_minutes: 480,
            });
          }
          if (path === '/api/gacha/actions') {
            canCheckin = false;
            if (limited) throw new TypeError('Response lost after claim');
            return Response.json({ snapshot: gachaSnapshot() });
          }
          if (path === '/api/gacha/entry') {
            entryReads++;
            return Response.json({
              enabled: true,
              entered: true,
              can_checkin: !limited && canCheckin,
              can_checkin_limited: limited && canCheckin,
              pools: [],
            });
          }
          throw new Error('Unexpected request: ' + path);
        }),
      );

      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      client.setQueryData(coreKeys.session, profile);
      const first = await renderWithProviders(
        <QueryClientProvider client={client}>
          <HomeDashboard user={profile.user} adapters={gamesEnabledAdapters} />
        </QueryClientProvider>,
        { station: 'user', role: 'user' },
      );

      expect(await screen.findByText('Foraging at sea · recallable')).toBeVisible();
      const gachaLink = await screen.findByRole('link', { name: /True Gacha Simulator/ });
      expect(gachaLink).toHaveAttribute('href', '/activities/gacha');
      expect(gachaLink).toHaveTextContent(
        limited ? 'Free limited ticket available' : 'Free daily ticket available',
      );
      first.unmount();

      const result = createGachaPort(client, profile.user.id).act(
        { action },
        'checkin-0123456789abcdef',
      );
      if (limited) await expect(result).rejects.toMatchObject({ status: 0 });
      else await result;
      expect(entryReads).toBe(1);
      const second = await renderWithProviders(
        <QueryClientProvider client={client}>
          <HomeDashboard user={profile.user} adapters={gamesEnabledAdapters} />
        </QueryClientProvider>,
        { station: 'user', role: 'user' },
      );
      expect(await screen.findByText('Foraging at sea · recallable')).toBeVisible();
      await waitFor(() =>
        expect(
          screen.queryByRole('link', { name: /True Gacha Simulator/ }),
        ).not.toBeInTheDocument(),
      );
      expect(entryReads).toBe(2);
      second.unmount();
    },
  );

  it('covers 0/1/2/3 visible reminders, needs_keeper_meal badge, single vs multi attendance campaigns, and midnight wakeup hiding', async () => {
    let whaleEnabled = false;
    let whaleStatus = 'needs_keeper_meal';
    let gachaReady = false;
    let signableCount = 0;
    const firstTitle = '秋日同行';
    let attendanceReads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const path = new URL(String(input), 'http://user.test').pathname;
        if (path === '/api/caller-key') {
          return new Response('null', {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'X-Caller-Key-Generation': '0' },
          });
        }
        if (path === '/api/models') {
          return Response.json({
            data: [],
            next_cursor: null,
            pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
          });
        }
        if (path === '/api/charity/models') {
          return Response.json({
            models: [],
            donation_intake: 'closed',
            server_now: 1_800_000_000,
            pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
          });
        }
        if (path === '/api/games/whale-haven/availability') {
          return Response.json({
            enabled: whaleEnabled,
            exchange_enabled: true,
            home_status: whaleStatus,
          });
        }
        if (path === '/api/gacha/entry') {
          return Response.json({
            enabled: true,
            entered: true,
            can_checkin: gachaReady,
            can_checkin_limited: gachaReady,
            pools: [],
          });
        }
        if (path === '/api/attendance/entry') {
          attendanceReads++;
          return Response.json({
            enabled: signableCount > 0,
            signable_count: signableCount,
            first_title: firstTitle,
            site_date: new Date(Date.now() + 480 * 60_000).toISOString().slice(0, 10),
            timezone_offset_minutes: 480,
          });
        }
        throw new Error('Unexpected request: ' + path);
      }),
    );

    // 0 items visible -> container collapses to null
    const zeroClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    zeroClient.setQueryData(coreKeys.session, profile);
    const zeroView = await renderWithProviders(
      <QueryClientProvider client={zeroClient}>
        <HomeDashboard user={profile.user} adapters={gamesEnabledAdapters} />
      </QueryClientProvider>,
      { station: 'user', locale: 'zh', role: 'user' },
    );
    await waitFor(() => expect(attendanceReads).toBe(1));
    expect(document.querySelector('.home-reminders')).toBeNull();
    zeroView.unmount();

    // 1 item visible (single attendance campaign)
    signableCount = 1;
    const oneClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    oneClient.setQueryData(coreKeys.session, profile);
    const oneView = await renderWithProviders(
      <QueryClientProvider client={oneClient}>
        <HomeDashboard user={profile.user} adapters={gamesEnabledAdapters} />
      </QueryClientProvider>,
      { station: 'user', locale: 'zh', role: 'user' },
    );
    const oneLink = await screen.findByRole('link', { name: /每日签到活动/ });
    expect(oneLink).toHaveAttribute('href', '/activities#attendance');
    expect(oneLink).toHaveTextContent('「秋日同行」今日可签');
    expect(document.querySelectorAll('.home-reminder')).toHaveLength(1);
    oneView.unmount();

    // 2 items visible (Whale Haven needs_keeper_meal + multi attendance)
    whaleEnabled = true;
    signableCount = 2;
    const twoClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    twoClient.setQueryData(coreKeys.session, profile);
    const twoView = await renderWithProviders(
      <QueryClientProvider client={twoClient}>
        <HomeDashboard user={profile.user} adapters={gamesEnabledAdapters} />
      </QueryClientProvider>,
      { station: 'user', locale: 'zh', role: 'user' },
    );
    expect(await screen.findByText('碗中有粮 · 待喂点心或亲喂解锁串门')).toBeVisible();
    expect(await screen.findByText('今天有 2 期可以分别签到')).toBeVisible();
    expect(document.querySelectorAll('.home-reminder')).toHaveLength(2);
    twoView.unmount();

    // 3 items visible in English + wakeup past midnight hides ended attendance
    gachaReady = true;
    whaleStatus = 'needs_keeper_meal';
    signableCount = 2;
    const threeClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    threeClient.setQueryData(coreKeys.session, profile);
    const threeView = await renderWithProviders(
      <QueryClientProvider client={threeClient}>
        <HomeDashboard user={profile.user} adapters={gamesEnabledAdapters} />
      </QueryClientProvider>,
      { station: 'user', locale: 'en', role: 'user' },
    );
    expect(
      await screen.findByText('Bowl stocked · Feed a treat or keeper meal to visit'),
    ).toBeVisible();
    expect(
      await screen.findByText('Claim one standard and one limited ticket today'),
    ).toBeVisible();
    expect(await screen.findByText('Check in separately for 2 events today')).toBeVisible();
    expect(document.querySelectorAll('.home-reminder')).toHaveLength(3);

    signableCount = 0;
    gachaReady = false;
    const afterMidnight = Date.now() + 86_400_000 + 5_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(afterMidnight);
    try {
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() =>
        expect(screen.queryByRole('link', { name: /Daily attendance/ })).not.toBeInTheDocument(),
      );
      await waitFor(() =>
        expect(
          screen.queryByText('Claim one standard and one limited ticket today'),
        ).not.toBeInTheDocument(),
      );
      expect(document.querySelectorAll('.home-reminder')).toHaveLength(1);
    } finally {
      nowSpy.mockRestore();
      threeView.unmount();
    }
  });
});
