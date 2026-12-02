import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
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

describe('HomeDashboard Whale Haven status & Gacha check-in capsules', () => {
  it('renders Whale Haven home_status badge and compact Gacha free-ticket capsule only when claimable', async () => {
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
        if (path === '/api/gacha/entry') {
          return Response.json({
            enabled: true,
            entered: true,
            can_checkin: canCheckin,
            can_checkin_limited: false,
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
    expect(gachaLink).toHaveTextContent('Free daily ticket available');
    first.unmount();

    // Once claimed today, the compact Gacha capsule auto-hides cleanly.
    canCheckin = false;
    const secondClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    secondClient.setQueryData(coreKeys.session, profile);
    const second = await renderWithProviders(
      <QueryClientProvider client={secondClient}>
        <HomeDashboard user={profile.user} adapters={gamesEnabledAdapters} />
      </QueryClientProvider>,
      { station: 'user', role: 'user' },
    );
    expect(await screen.findByText('Foraging at sea · recallable')).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: /True Gacha Simulator/ })).not.toBeInTheDocument(),
    );
    second.unmount();
  });
});
