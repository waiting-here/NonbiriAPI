import { useQueryClient } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { useNavigate, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writePageSizePreference } from '@shared/operations/usePagePager';
import { QUERY_DEFAULTS } from '@shared/query/client';
import { renderWithProviders } from '../../../test/unit/support';
import { CreditsPage } from './CreditsPage';

const testSession = vi.hoisted(() => ({ accountID: '1', walletError: false, paper: '42' }));
vi.mock('@shared/limitedactivities/api', () => ({
  getWallet: vi.fn(async () => {
    if (testSession.walletError) throw new Error('Wallet unavailable');
    return { general: '100', sketch_paper: testSession.paper, sketch_brush: '8' };
  }),
}));
function SessionCredits() {
  const client = useQueryClient();
  const accountID = testSession.accountID;
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    client.setQueryData(['user', 'session'], {
      user: { id: accountID, username: 'fixture-user', effective_level: 1, lang: 'en' },
    });
    let active = true;
    queueMicrotask(() => {
      if (active) setReady(true);
    });
    return () => {
      active = false;
    };
  }, [client, accountID]);
  return ready ? <CreditsPage /> : null;
}

vi.mock('../components/UserPageGate', () => ({
  UserPageGate: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../data', () => ({
  useUserSession: () => ({
    data: { user: { id: testSession.accountID } },
    isPending: false,
    error: null,
    refetch: vi.fn(),
  }),
}));
vi.mock('../features/core/queries', () => ({
  coreSessionMatchesAccount: () => true,
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function requestPath(input: string | URL | Request): string {
  const raw = input instanceof Request ? input.url : String(input);
  const url = new URL(raw, window.location.origin);
  return `${url.pathname}${url.search}`;
}

function entry(id: number, kind = 'checkin_award', delta = '1') {
  return {
    asset_type: 'general',
    operation_id: `op_${String(id).padStart(21, '0')}A`,
    line: 1,
    kind,
    delta,
    created_at: 1_800_000_000,
    request_id: null,
  };
}

function historyPage(
  data: readonly Record<string, unknown>[],
  page: string,
  pageSize: number,
  total: number,
  anchor: string | null = typeof data[0]?.operation_id === 'string' ? data[0].operation_id : null,
) {
  return {
    data,
    page,
    page_size: pageSize,
    total: String(total),
    total_pages: String(Math.max(1, Math.ceil(total / pageSize))),
    anchor,
    game_balance: '0',
    current_balance: '100',
    server_now: 1_800_000_001,
  };
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function NavigationTools() {
  const navigate = useNavigate();
  return (
    <div>
      <button
        type="button"
        onClick={() => navigate('/credits?page=1&page_size=20&category=charity')}
      >
        Open charity filter
      </button>
      <button
        type="button"
        onClick={() => navigate('/credits?page=1&page_size=20&category=donation')}
      >
        Open donation filter
      </button>
      <button type="button" onClick={() => navigate(-1)}>
        Go back
      </button>
    </div>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.removeItem('nonbiri:user:credit-history-page-size:v1');
  testSession.accountID = '1';
  testSession.walletError = false;
  testSession.paper = '42';
});

describe('credit history numbered page controls', () => {
  it.each(['en', 'zh'] as const)(
    'shows four independent assets and filters activity entries in %s',
    async (locale) => {
      const requests: string[] = [];
      const exchange = entry(601, 'activity_exchange', '-2000');
      const paper = { ...exchange, asset_type: 'sketch_paper', line: 2, delta: '2' };
      const reserve = { ...entry(602, 'image_reserve', '-3'), asset_type: 'sketch_brush' };
      const refund = { ...entry(603, 'image_refund', '3'), asset_type: 'sketch_brush' };
      const decay = entry(604, 'inactivity_decay', '-0.125');
      const game = { ...entry(605, 'checkin_award', '0.007'), asset_type: 'game' };
      const lakeEntry = entry(606, 'lake_entry', '-5');
      const lakeExchange = entry(607, 'lake_exchange', '10');
      const all = [exchange, paper, reserve, refund, decay, game, lakeEntry, lakeExchange];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const path = requestPath(input);
          requests.push(path);
          if (path === '/api/time-zones')
            return jsonResponse({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] });
          if (path === '/api/credits/history?asset_type=all&page=1&page_size=20')
            return jsonResponse(historyPage(all, '1', 20, all.length));
          if (
            path === '/api/credits/history?asset_type=sketch_paper&page=1&page_size=20' ||
            path ===
              '/api/credits/history?asset_type=sketch_paper&page=1&page_size=20&category=picture_book'
          )
            return jsonResponse(historyPage([paper], '1', 20, 1));
          if (
            path ===
            '/api/credits/history?asset_type=sketch_brush&page=1&page_size=20&category=picture_book'
          )
            return jsonResponse(historyPage([reserve, refund], '1', 20, 2));
          throw new Error(`Unexpected request: ${path}`);
        }),
      );
      const view = await renderWithProviders(<SessionCredits />, {
        station: 'user',
        role: 'user',
        locale,
        route: '/credits',
      });
      const table = within(await screen.findByRole('table'));
      const balances = within(
        view.container.querySelector('.credit-history__overview') as HTMLElement,
      );
      expect(await balances.findByText('42')).toBeVisible();
      expect(balances.getByText('8')).toBeVisible();
      const labels =
        locale === 'zh'
          ? {
              general: '通用积分',
              game: '游戏积分',
              paper: '草稿纸',
              brush: '画笔',
              exchange: '活动币兑换',
              reserve: '图像生成：预扣',
              refund: '图像生成：退款',
              decay: '低活跃积分衰减',
              asset: '积分类型',
              category: '变化原因',
              apply: '应用筛选',
            }
          : {
              general: 'General credits',
              game: 'Game credits',
              paper: 'Sketch paper',
              brush: 'Paint brushes',
              exchange: 'Activity currency exchange',
              reserve: 'Image generation: funds reserved',
              refund: 'Image generation: refund',
              decay: 'Inactivity credit decay',
              asset: 'Credit type',
              category: 'Reason',
              apply: 'Apply filters',
            };
      for (const [delta, asset, reason] of [
        ['−2,000', labels.general, labels.exchange],
        ['+2', labels.paper, labels.exchange],
        ['−3', labels.brush, labels.reserve],
        ['+3', labels.brush, labels.refund],
        ['−0.125', labels.general, labels.decay],
        ['+0.007', labels.game, locale === 'zh' ? '签到奖励' : 'Check-in reward'],
        ['−5', labels.general, locale === 'zh' ? '垂钓手记：期次入场' : 'Lake Notes: period entry'],
        [
          '+10',
          labels.general,
          locale === 'zh' ? '垂钓手记：金币与积分兑换' : 'Lake Notes: coin and credit exchange',
        ],
      ]) {
        const row = table.getByRole('cell', { name: delta }).closest('tr')!;
        expect(within(row).getByText(asset)).toBeVisible();
        expect(within(row).getByText(reason)).toBeVisible();
      }
      const assets = within(screen.getByRole('radiogroup', { name: labels.asset }));
      expect(assets.getAllByRole('radio').map((input) => input.getAttribute('value'))).toEqual([
        'all',
        'general',
        'game',
        'sketch_paper',
        'sketch_brush',
      ]);
      expect(
        table.queryByRole('columnheader', {
          name: locale === 'zh' ? '相关请求' : 'Related request',
        }),
      ).not.toBeInTheDocument();
      await view.user.click(assets.getByRole('radio', { name: labels.paper }));
      await view.user.selectOptions(
        screen.getByRole('combobox', { name: labels.category }),
        'picture_book',
      );
      expect(await screen.findByRole('cell', { name: '+2' })).toBeVisible();
      expect(screen.queryByRole('cell', { name: '−2,000' })).toBeNull();
      await view.user.click(assets.getByRole('radio', { name: labels.brush }));
      expect(await screen.findByRole('cell', { name: '−3' })).toBeVisible();
      expect(screen.getByRole('cell', { name: '+3' })).toBeVisible();
      expect(screen.queryByRole('cell', { name: '+2' })).toBeNull();
      expect(requests).toContain(
        '/api/credits/history?asset_type=sketch_paper&page=1&page_size=20&category=picture_book',
      );
      expect(requests).toContain(
        '/api/credits/history?asset_type=sketch_brush&page=1&page_size=20&category=picture_book',
      );
    },
  );

  it('does not invent activity balances when the wallet read fails', async () => {
    testSession.walletError = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        if (requestPath(input) === '/api/time-zones')
          return jsonResponse({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] });
        return jsonResponse(historyPage([], '1', 20, 0));
      }),
    );
    const view = await renderWithProviders(<SessionCredits />, {
      station: 'user',
      role: 'user',
      route: '/credits',
    });
    await screen.findByRole('alert');
    for (const asset of ['Sketch paper', 'Paint brushes']) {
      const stat = within(
        view.container.querySelector('.credit-history__overview') as HTMLElement,
      ).getByText(asset).parentElement!;
      expect(within(stat).getByText('—')).toBeVisible();
      expect(within(stat).queryByText('0')).not.toBeInTheDocument();
    }
  });

  it('refreshes both the first credit page and the activity wallet after returning to the page', async () => {
    let amount = '1';
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        if (requestPath(input) === '/api/time-zones') {
          return jsonResponse({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] });
        }
        reads += 1;
        return jsonResponse(historyPage([entry(1, 'checkin_award', amount)], '1', 20, 1));
      }),
    );
    function Workspace() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen(!open)}>
            {open ? 'Leave' : 'Return'}
          </button>
          {open ? <SessionCredits /> : null}
        </>
      );
    }
    const view = await renderWithProviders(<Workspace />, {
      station: 'user',
      role: 'user',
      route: '/credits',
    });
    await screen.findByRole('cell', { name: '+1' });
    const defaults = view.queryClient.getDefaultOptions();
    view.queryClient.setDefaultOptions({
      ...defaults,
      queries: { ...defaults.queries, staleTime: QUERY_DEFAULTS.staleTime },
    });
    amount = '2';
    await view.user.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByRole('cell', { name: '+2' });
    expect(reads).toBe(2);

    await view.user.click(screen.getByRole('button', { name: 'Leave' }));
    amount = '3';
    testSession.paper = '44';
    await view.user.click(screen.getByRole('button', { name: 'Return' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
    expect(reads).toBe(2);
    // One click must make a fresh read on the already-cached first page.
    const before = reads;
    await view.user.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByRole('cell', { name: '+3' });
    expect(reads).toBe(before + 1);
    const overview = view.container.querySelector('.credit-history__overview') as HTMLElement;
    await waitFor(() => expect(within(overview).getByText('44')).toBeVisible());
  });

  it('shows both asset lines and resets the page and anchor when the asset changes', async () => {
    const requests: string[] = [];
    const general = entry(501, 'rps_queue_reserve', '-1');
    const game = { ...general, asset_type: 'game', line: 2, delta: '-2' };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const path = requestPath(input);
        requests.push(path);
        if (path === '/api/time-zones')
          return jsonResponse({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] });
        if (path === '/api/credits/history?asset_type=game&page=1&page_size=20')
          return jsonResponse(historyPage([game], '1', 20, 1));
        return jsonResponse(historyPage([general, game], '2', 20, 22));
      }),
    );
    const view = await renderWithProviders(<SessionCredits />, {
      station: 'user',
      role: 'user',
      route: `/credits?page=2&anchor=${general.operation_id}`,
    });
    expect(await screen.findByRole('cell', { name: '−1' })).toBeVisible();
    expect(screen.getByRole('cell', { name: '−2' })).toBeVisible();
    await view.user.click(
      within(screen.getByRole('radiogroup', { name: 'Credit type' })).getByRole('radio', {
        name: 'Game credits',
      }),
    );
    await view.user.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() =>
      expect(requests).toContain('/api/credits/history?asset_type=game&page=1&page_size=20'),
    );
    await waitFor(() => expect(screen.queryByRole('cell', { name: '−1' })).not.toBeInTheDocument());
    expect(screen.getByRole('cell', { name: '−2' })).toBeVisible();
  });

  it('uses all four page sizes, remembers ten rows, carries anchor, and refreshes latest', async () => {
    const first20 = Array.from({ length: 20 }, (_, index) => entry(index + 1));
    const first10 = first20.slice(0, 10);
    const second10 = Array.from({ length: 10 }, (_, index) => entry(index + 21));
    const anchor = first20[0].operation_id;
    const requests: string[] = [];
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const path = requestPath(input);
      requests.push(path);
      if (path === '/api/time-zones') {
        return Promise.resolve(jsonResponse({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] }));
      }
      if (path === '/api/credits/history?asset_type=all&page=1&page_size=20') {
        return Promise.resolve(jsonResponse(historyPage(first20, '1', 20, 21, anchor)));
      }
      if (path === `/api/credits/history?asset_type=all&page=1&page_size=10&anchor=${anchor}`) {
        return Promise.resolve(jsonResponse(historyPage(first10, '1', 10, 21, anchor)));
      }
      if (path === '/api/credits/history?asset_type=all&page=1&page_size=10') {
        return Promise.resolve(jsonResponse(historyPage(first10, '1', 10, 21, anchor)));
      }
      if (path === `/api/credits/history?asset_type=all&page=2&page_size=10&anchor=${anchor}`) {
        return Promise.resolve(jsonResponse(historyPage(second10, '2', 10, 21, anchor)));
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await renderWithProviders(
      <>
        <LocationProbe />
        <SessionCredits />
      </>,
      { station: 'user', role: 'user', route: '/credits' },
    );

    expect((await screen.findAllByRole('cell', { name: '+1' })).length).toBeGreaterThan(0);
    expect(screen.getByText('21 items')).toBeVisible();
    const size = screen.getByRole('combobox', { name: 'Items per page' });
    expect(Array.from(size.querySelectorAll('option')).map((option) => option.value)).toEqual([
      '10',
      '20',
      '50',
      '100',
    ]);
    expect(size).toHaveValue('20');

    await view.user.selectOptions(size, '10');
    await waitFor(() =>
      expect(requests).toContain(
        `/api/credits/history?asset_type=all&page=1&page_size=10&anchor=${anchor}`,
      ),
    );
    expect(size).toHaveValue('10');
    await view.user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('21 items')).toBeVisible();
    expect(requests).toContain(
      `/api/credits/history?asset_type=all&page=2&page_size=10&anchor=${anchor}`,
    );
    expect(screen.getByTestId('location')).toHaveTextContent(
      `/credits?page=2&page_size=10&anchor=${anchor}`,
    );

    await view.user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(
        requests.filter(
          (path) => path === '/api/credits/history?asset_type=all&page=1&page_size=10',
        ),
      ).toHaveLength(1),
    );
    expect(screen.getByTestId('location')).toHaveTextContent('/credits?page=1&page_size=10');

    view.unmount();
    const remounted = await renderWithProviders(
      <>
        <LocationProbe />
        <SessionCredits />
      </>,
      { station: 'user', role: 'user', route: '/credits' },
    );
    expect(await screen.findByText('21 items')).toBeVisible();
    expect(
      requests.filter((path) => path === '/api/credits/history?asset_type=all&page=1&page_size=10'),
    ).toHaveLength(2);
    remounted.unmount();
  });

  it('switches between requests without carrying charges across a pending or failed search', async () => {
    const first = 'req_' + 'A'.repeat(22);
    const next = 'req_' + 'B'.repeat(21) + 'Q';
    let rejectNext!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      rejectNext = resolve;
    });
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const { pathname, searchParams } = new URL(requestPath(input), window.location.origin);
        if (pathname === '/api/time-zones')
          return jsonResponse({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] });
        if (pathname !== '/api/credits/history') throw new Error('Unexpected request');
        const request_id = searchParams.get('request_id') ?? '';
        calls.push(request_id);
        if (request_id === next) return delayed;
        const row =
          request_id === first
            ? { ...entry(1, 'charity_reserve', '-0.007'), request_id }
            : entry(4);
        return jsonResponse(historyPage([row], '1', 20, 1));
      }),
    );
    const view = await renderWithProviders(
      <>
        <LocationProbe />
        <SessionCredits />
      </>,
      {
        station: 'user',
        role: 'user',
        route: '/credits?request_id=' + first,
      },
    );
    await view.user.click(await screen.findByText('Balances and filters'));
    const input = await screen.findByRole('searchbox', { name: 'Request ID' });
    expect(input).toHaveValue(first);
    expect(await screen.findByRole('cell', { name: '−0.007' })).toBeVisible();
    const submit = screen.getByRole('button', { name: 'Apply filters' });
    await view.user.clear(input);
    await view.user.click(input);
    await view.user.paste(next + 'X');
    expect(input).toHaveValue(next + 'X');
    expect(submit).toBeDisabled();
    expect(await screen.findByText(/Paste the full request ID/)).toBeVisible();
    expect(calls).toEqual([first]);
    await view.user.keyboard('{Backspace}');
    await view.user.click(submit);
    await waitFor(() => expect(calls.at(-1)).toBe(next));
    expect(screen.queryByRole('cell', { name: '−0.007' })).toBeNull();
    rejectNext(
      jsonResponse({ error: { code: 'service_unavailable', message: 'The lookup failed.' } }, 503),
    );
    await screen.findByText('The lookup failed.');
    expect(screen.getByRole('link', { name: 'View request' })).toHaveAttribute(
      'href',
      '/logs?request_id=' + next,
    );
    await view.user.click(screen.getByText('Balances and filters'));
    expect(screen.getByRole('searchbox', { name: 'Request ID' })).toHaveValue(next);
    expect(screen.queryByRole('cell', { name: '−0.007' })).toBeNull();
    await view.user.click(screen.getByRole('button', { name: 'Clear request ID' }));
    expect(await screen.findByRole('cell', { name: '+1' })).toBeVisible();
    expect(screen.getByRole('searchbox', { name: 'Request ID' })).toHaveValue('');
    expect(calls).toEqual([first, next, '']);
  });

  it('waits for confirmation to remove invalid filters before showing a broader wallet page', async () => {
    const baseEntry = entry(1);
    const filteredEntry = entry(2, 'charity_reserve', '-1');
    const requests: string[] = [];
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const path = requestPath(input);
      requests.push(path);
      if (path === '/api/time-zones') {
        return Promise.resolve(jsonResponse({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] }));
      }
      if (path === '/api/credits/history?asset_type=all&page=1&page_size=20') {
        return Promise.resolve(jsonResponse(historyPage([baseEntry], '1', 20, 1)));
      }
      if (
        path ===
        '/api/credits/history?asset_type=all&page=1&page_size=20&category=charity&direction=expense'
      ) {
        return Promise.resolve(jsonResponse(historyPage([filteredEntry], '1', 20, 1)));
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await renderWithProviders(
      <>
        <LocationProbe />
        <SessionCredits />
      </>,
      {
        station: 'user',
        role: 'user',
        route:
          '/credits?page=0&page=01&page_size=30&anchor=bad&category=charity&category=donation&unknown=x',
      },
    );

    expect(await screen.findByText(/Some filters in this link/)).toBeVisible();
    expect(requests.some((path) => path.startsWith('/api/credits/history'))).toBe(false);
    expect(screen.getByTestId('location')).toHaveTextContent('category=charity&category=donation');
    await view.user.click(
      screen.getByRole('button', { name: 'Remove invalid filters and search' }),
    );
    expect((await screen.findAllByRole('cell', { name: '+1' })).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/credits'));
    expect(requests).not.toContain(
      '/api/credits/history?asset_type=all&page=0&page=01&page_size=30&anchor=bad',
    );

    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Reason' }), 'charity');
    await view.user.selectOptions(
      screen.getByRole('combobox', { name: 'Money in / out' }),
      'expense',
    );
    await view.user.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(await screen.findByRole('cell', { name: '−1' })).toBeVisible();
    expect(requests).toContain(
      '/api/credits/history?asset_type=all&page=1&page_size=20&category=charity&direction=expense',
    );
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/credits?asset_type=all&page=1&page_size=20&category=charity&direction=expense',
    );
  });

  it('accepts a legal int64 URL page and shows the server clamp without rewriting it', async () => {
    const requested = '9223372036854775807';
    const value = entry(1);
    const requests: string[] = [];
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const path = requestPath(input);
      requests.push(path);
      if (path === '/api/time-zones') {
        return Promise.resolve(jsonResponse({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] }));
      }
      if (path === `/api/credits/history?asset_type=all&page=${requested}&page_size=10`) {
        return Promise.resolve(jsonResponse(historyPage([value], '1', 10, 1)));
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await renderWithProviders(
      <>
        <LocationProbe />
        <SessionCredits />
      </>,
      {
        station: 'user',
        role: 'user',
        route: `/credits?page=${requested}&page_size=10`,
      },
    );

    expect(
      await screen.findByText('That page is no longer available. Showing page 1.'),
    ).toBeVisible();
    expect(requests).toContain(
      `/api/credits/history?asset_type=all&page=${requested}&page_size=10`,
    );
    expect(screen.getByTestId('location')).toHaveTextContent(
      `/credits?page=${requested}&page_size=10`,
    );
  });

  it('keeps newer filter data over a slow response and restores a POP URL', async () => {
    const initialPage = Array.from({ length: 20 }, (_, index) => entry(index + 1));
    const initialEntry = initialPage[0];
    const secondPageEntry = entry(2);
    const charityEntry = entry(3, 'charity_reserve', '-1');
    const donationEntry = entry(4, 'donor_reward', '2');
    const anchor = initialEntry.operation_id;
    let resolveCharity!: (response: Response) => void;
    const charityResponse = new Promise<Response>((resolve) => {
      resolveCharity = resolve;
    });
    const requests: string[] = [];
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const path = requestPath(input);
      requests.push(path);
      if (path === '/api/time-zones') {
        return Promise.resolve(jsonResponse({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] }));
      }
      if (path === '/api/credits/history?asset_type=all&page=1&page_size=20') {
        return Promise.resolve(jsonResponse(historyPage(initialPage, '1', 20, 21, anchor)));
      }
      if (path === `/api/credits/history?asset_type=all&page=2&page_size=20&anchor=${anchor}`) {
        return Promise.resolve(jsonResponse(historyPage([secondPageEntry], '2', 20, 21, anchor)));
      }
      if (path === '/api/credits/history?asset_type=all&page=1&page_size=20&category=charity') {
        return charityResponse;
      }
      if (path === '/api/credits/history?asset_type=all&page=1&page_size=20&category=donation') {
        return Promise.resolve(jsonResponse(historyPage([donationEntry], '1', 20, 1)));
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await renderWithProviders(
      <>
        <LocationProbe />
        <NavigationTools />
        <SessionCredits />
      </>,
      { station: 'user', role: 'user', route: '/credits' },
    );
    expect((await screen.findAllByRole('cell', { name: '+1' })).length).toBeGreaterThan(0);
    await view.user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('21 items')).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Go back' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/credits'));
    expect((await screen.findAllByRole('cell', { name: '+1' })).length).toBeGreaterThan(0);

    await view.user.click(screen.getByRole('button', { name: 'Open charity filter' }));
    await view.user.click(screen.getByRole('button', { name: 'Open donation filter' }));
    expect(await screen.findByRole('cell', { name: '+2' })).toBeVisible();
    await waitFor(() =>
      expect(requests).toContain(
        '/api/credits/history?asset_type=all&page=1&page_size=20&category=donation',
      ),
    );
    resolveCharity(jsonResponse(historyPage([charityEntry], '1', 20, 1)));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByRole('cell', { name: '+2' })).toBeVisible();
    expect(screen.queryByRole('cell', { name: '−1' })).not.toBeInTheDocument();
  });

  it('remounts a changed account without its old anchor and hides private rows on 401/403', async () => {
    const oldEntry = entry(5, 'checkin_award', '1');
    const newEntry = entry(6, 'checkin_award', '2');
    const oldAnchor = oldEntry.operation_id;
    let status = 200;
    const requests: string[] = [];
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const path = requestPath(input);
      requests.push(path);
      if (path === '/api/time-zones') {
        return Promise.resolve(jsonResponse({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] }));
      }
      if (path === `/api/credits/history?asset_type=all&page=2&page_size=20&anchor=${oldAnchor}`) {
        return Promise.resolve(jsonResponse(historyPage([oldEntry], '1', 20, 1)));
      }
      if (
        path === '/api/credits/history?asset_type=all&page=1&page_size=20&category=charity' ||
        path === '/api/credits/history?asset_type=all&page=1&page_size=20&category=donation'
      ) {
        return Promise.resolve(new Response(null, { status }));
      }
      if (path === '/api/credits/history?asset_type=all&page=1&page_size=20') {
        return status === 200
          ? Promise.resolve(jsonResponse(historyPage([newEntry], '1', 20, 1)))
          : Promise.resolve(new Response(null, { status }));
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await renderWithProviders(
      <>
        <LocationProbe />
        <NavigationTools />
        <SessionCredits />
      </>,
      {
        station: 'user',
        role: 'user',
        route: `/credits?page=2&page_size=20&anchor=${oldAnchor}`,
      },
    );
    expect((await screen.findAllByRole('cell', { name: '+1' })).length).toBeGreaterThan(0);

    testSession.accountID = '2';
    view.rerender(
      <>
        <LocationProbe />
        <NavigationTools />
        <SessionCredits />
      </>,
    );
    await waitFor(() =>
      expect(
        requests.filter(
          (path) => path === '/api/credits/history?asset_type=all&page=1&page_size=20',
        ),
      ).toHaveLength(1),
    );
    expect(screen.getByTestId('location')).toHaveTextContent('/credits');
    expect(screen.queryByRole('cell', { name: '+2' })).toBeInTheDocument();
    expect(requests).not.toContain(
      `/api/credits/history?asset_type=all&page=1&page_size=20&anchor=${oldAnchor}`,
    );

    status = 403;
    await view.user.click(screen.getByRole('button', { name: 'Open charity filter' }));
    expect((await screen.findAllByRole('alert'))[0]).toBeVisible();
    expect(screen.queryByRole('cell', { name: '+2' })).not.toBeInTheDocument();
    status = 401;
    await view.user.click(screen.getByRole('button', { name: 'Open donation filter' }));
    expect((await screen.findAllByRole('alert'))[0]).toBeVisible();
    expect(screen.queryByRole('cell', { name: '+2' })).not.toBeInTheDocument();
  });

  it('keeps pagination controls and totals for an empty result page', async () => {
    const requests: string[] = [];
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const path = requestPath(input);
      requests.push(path);
      if (path === '/api/time-zones') {
        return Promise.resolve(jsonResponse({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] }));
      }
      if (path === '/api/credits/history?asset_type=all&page=1&page_size=20') {
        return Promise.resolve(jsonResponse(historyPage([], '1', 20, 0, null)));
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await renderWithProviders(<SessionCredits />, {
      station: 'user',
      role: 'user',
      route: '/credits',
    });

    expect(await screen.findByText('No credit changes found')).toBeVisible();
    expect(screen.queryByRole('navigation', { name: 'Pagination' })).not.toBeInTheDocument();
    expect(requests).toEqual([
      '/api/time-zones',
      '/api/credits/history?asset_type=all&page=1&page_size=20',
    ]);
    view.unmount();
  });

  it('retains the selected page size across remounts when storage writes fail', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });
    const anchor = entry(7).operation_id;
    const requests: string[] = [];
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const path = requestPath(input);
      requests.push(path);
      if (path === '/api/time-zones') {
        return Promise.resolve(jsonResponse({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] }));
      }
      if (path === '/api/credits/history?asset_type=all&page=1&page_size=20') {
        return Promise.resolve(
          jsonResponse(
            historyPage(
              Array.from({ length: 20 }, (_, i) => entry(i + 7)),
              '1',
              20,
              21,
              anchor,
            ),
          ),
        );
      }
      if (path === `/api/credits/history?asset_type=all&page=1&page_size=10&anchor=${anchor}`) {
        return Promise.resolve(
          jsonResponse(
            historyPage(
              Array.from({ length: 10 }, (_, i) => entry(i + 7)),
              '1',
              10,
              21,
              anchor,
            ),
          ),
        );
      }
      if (path === '/api/credits/history?asset_type=all&page=1&page_size=10') {
        return Promise.resolve(
          jsonResponse(
            historyPage(
              Array.from({ length: 10 }, (_, i) => entry(i + 7)),
              '1',
              10,
              21,
              anchor,
            ),
          ),
        );
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await renderWithProviders(<SessionCredits />, {
      station: 'user',
      role: 'user',
      route: '/credits',
    });
    await screen.findByText('21 items');
    const size = screen.getByRole('combobox', { name: 'Items per page' });
    await view.user.selectOptions(size, '10');
    await waitFor(() => expect(size).toHaveValue('10'));
    view.unmount();

    const remounted = await renderWithProviders(<SessionCredits />, {
      station: 'user',
      role: 'user',
      route: '/credits',
    });
    expect(await screen.findByText('21 items')).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Items per page' })).toHaveValue('10');
    expect(requests).toContain('/api/credits/history?asset_type=all&page=1&page_size=10');
    remounted.unmount();

    vi.restoreAllMocks();
    writePageSizePreference('user', 'credit-history', 20);
  });
});

it('retries a failed numbered credit page with its current anchor and no false clamped notice', async () => {
  const anchor = 'op_' + 'A'.repeat(22);
  let secondReads = 0;
  const anchors: (string | null)[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const path = requestPath(input);
      if (path === '/api/time-zones')
        return jsonResponse({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] });
      const url = new URL(path, window.location.origin);
      if (url.pathname === '/api/credits/history') {
        if (url.searchParams.get('page') === '2') {
          anchors.push(url.searchParams.get('anchor'));
          secondReads++;
          return secondReads === 1
            ? jsonResponse(
                { error: { code: 'service_unavailable', message: 'The query timed out.' } },
                503,
              )
            : jsonResponse(historyPage([entry(2, 'checkin_award', '-3')], '2', 20, 21, anchor));
        }
        return jsonResponse(
          historyPage(
            Array.from({ length: 20 }, (_, index) => entry(index + 1)),
            '1',
            20,
            21,
            anchor,
          ),
        );
      }
      throw new Error(`Unexpected request: ${path}`);
    }),
  );
  const view = await renderWithProviders(<SessionCredits />, {
    station: 'user',
    route: '/credits?page=1&page_size=20',
  });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
  await view.user.click(screen.getByRole('button', { name: 'Next' }));
  await screen.findByText('The query timed out.');
  expect(screen.getByText(/Showing the last successful result/)).toBeVisible();
  expect(view.container.querySelectorAll('.credit-history__table tbody tr')).toHaveLength(20);
  expect(screen.queryByText('That page is no longer available. Showing page 1.')).toBeNull();
  await view.user.click(screen.getByRole('button', { name: 'Next' }));
  await waitFor(() =>
    expect(view.container.querySelector('.credit-change')).toHaveTextContent('−3'),
  );
  expect(secondReads).toBe(2);
  expect(screen.queryByText(/Showing the last successful result/)).toBeNull();
  expect(anchors).toEqual([anchor, anchor]);
});
