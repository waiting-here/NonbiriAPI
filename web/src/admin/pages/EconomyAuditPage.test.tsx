import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { EconomyAuditPage } from './EconomyAuditPage';

const metrics = {
  platform_in: '0',
  platform_out: '0',
  issued: '9007199254740993123',
  reclaimed: '0',
  user_income: '9007199254740993123',
  user_expense: '0',
  internal_transfer: '0',
  operations: '1',
};
const metadata = {
  asset: 'general',
  from: 1,
  to: 2,
  unit: 'milliunits',
  scale: '1000',
  offset_minutes: 330,
  ledger_seq: '1',
  projected_seq: '1',
  snapshot_at: 1_800_000_000,
  coverage: {
    status: 'complete',
    first_ledger_seq: '1',
    first_occurred_at: 1,
    unclassified_operations: '0',
    opening_known: true,
  },
};
const summary = {
  metadata,
  flows: metrics,
  inventory: {
    user_available: metrics.issued,
    frozen: '0',
    pools: '0',
    platform: '0',
    negative_users: '1000',
    negative_frozen: '0',
    negative_pools: '0',
    negative_platform: '0',
    net: '9007199254740992123',
  },
  reconciliation: {
    status: 'matched',
    scope: 'retained_ledger',
    inventory_net: '9007199254740992123',
    ledger_net: '9007199254740992123',
    interval_opening_net: '0',
    interval_closing_net: metrics.issued,
    interval_net_change: metrics.issued,
  },
};
const hostile = '<img src=x onerror=alert(1)>';

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function AuditHistoryControls() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="Current audit address">{location.search}</output>
      <button onClick={() => navigate(-1)}>Browser back</button>
      <button onClick={() => navigate(1)}>Browser forward</button>
    </>
  );
}

function clockFixture(start: number) {
  const fixture = {
    now: start,
    available: true,
    reads: 0,
    summaries: [] as URLSearchParams[],
    series: [] as URLSearchParams[],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const { pathname, searchParams } = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (pathname === '/admin/api/session')
        return response({ admin: { username: 'audit-admin' } });
      if (pathname === '/admin/api/time-context') {
        const base = { mode: 'site', offset_minutes: 330 };
        if (!searchParams.has('clock')) return response(base);
        fixture.reads++;
        return response(fixture.available ? { ...base, server_now_ms: fixture.now } : base);
      }
      if (pathname.endsWith('/summary')) {
        fixture.summaries.push(searchParams);
        return response(summary);
      }
      if (pathname.endsWith('/series')) {
        fixture.series.push(searchParams);
        return response({ metadata, bucket: searchParams.get('bucket'), data: [] });
      }
      throw new Error('Unexpected request');
    }),
  );
  return fixture;
}

it('uses the site year boundary for presets and keeps the original interval in browser history', async () => {
  const midnight = Date.parse('2027-01-01T00:00:00+05:30');
  const site = clockFixture(midnight - 2000);
  const view = await renderWithProviders(
    <>
      <AuditHistoryControls />
      <EconomyAuditPage />
    </>,
    {
      station: 'admin',
      role: 'admin',
      locale: 'en',
      route: '/economy-audit?asset=game&bucket=day',
    },
  );
  await screen.findByText('No trend data for this interval.');
  const first = site.summaries[0];
  expect(first.get('to')).toBe(String(midnight / 1000 - 1));
  expect(first.get('asset')).toBe('game');
  await view.user.click(screen.getByRole('button', { name: 'Last 7 days' }));
  await waitFor(() => expect(site.series.at(-1)?.get('to')).toBe(String(midnight / 1000 - 86400)));
  site.now = midnight + 1000;
  await view.user.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(site.series.at(-1)?.get('to')).toBe(String(midnight / 1000)));
  expect(site.summaries.at(-1)?.get('from')).toBe(String(midnight / 1000 - 7 * 86400));
  site.now += 86400000;
  await view.user.click(screen.getByRole('button', { name: 'Browser back' }));
  await waitFor(() => expect(site.summaries.at(-1)?.toString()).toBe(first.toString()));
  await view.user.click(screen.getByRole('button', { name: 'Browser forward' }));
  await waitFor(() => expect(site.summaries.at(-1)?.get('to')).toBe(String(midnight / 1000)));
  expect(site.reads).toBe(3);
});

it('requires a fresh clock for relative dates, retries it, and preserves the last successful report on failure', async () => {
  const site = clockFixture(1_800_000_000_000);
  site.available = false;
  const view = await renderWithProviders(<EconomyAuditPage />, {
    station: 'admin',
    role: 'admin',
    locale: 'en',
  });
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(site.summaries).toHaveLength(0);
  site.available = true;
  await view.user.click(retry);
  await screen.findByText('No trend data for this interval.');
  site.available = false;
  await view.user.click(screen.getByRole('button', { name: 'Last 30 days' }));
  expect(await screen.findByText(/Unable to read site time/)).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Current stock' })).toBeVisible();
  expect(site.summaries).toHaveLength(1);
});

it('blocks duplicate filters while keeping the rest of an explicit link, including epoch zero', async () => {
  const site = clockFixture(1_800_000_000_000);
  const view = await renderWithProviders(<EconomyAuditPage />, {
    station: 'admin',
    role: 'admin',
    locale: 'en',
    route: '/economy-audit?from=0&to=7200&asset=game&asset=game&bucket=day',
  });
  await screen.findByText('Check the link before running this report');
  expect(site.summaries).toHaveLength(0);
  await view.user.selectOptions(screen.getByRole('combobox', { name: 'Asset' }), 'game');
  await screen.findByText('No trend data for this interval.');
  await view.user.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(site.series).toHaveLength(2));
  for (const p of [...site.summaries, ...site.series]) {
    expect(Object.fromEntries(p)).toMatchObject({
      asset: 'game',
      bucket: 'day',
      from: '0',
      to: '7200',
    });
  }
  expect(site.reads).toBe(0);
});

describe('administrator economy audit', () => {
  it.each([
    ['welfare_claim', 'welfare', 'Daily welfare · Claim', true],
    ['fixture_adjustment', 'fixture_channel', 'fixture_channel · fixture_adjustment', false],
    ['fixture_credit', 'constructor', 'constructor · fixture_credit', false],
  ] as const)(
    'drills into %s in one navigation and restores only the allowed address context',
    async (kind, channel, label, linkable) => {
      const operations: URLSearchParams[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = new URL(
            input instanceof Request ? input.url : String(input),
            window.location.origin,
          );
          if (url.pathname === '/admin/api/session')
            return response({ admin: { username: 'audit-admin' } });
          if (url.pathname === '/admin/api/time-context')
            return response({
              mode: 'site',
              offset_minutes: 330,
              server_now_ms: 1_800_000_000_000,
            });
          if (url.pathname.endsWith('/summary')) return response(summary);
          if (url.pathname.endsWith('/channels'))
            return response({
              metadata,
              data: [{ kind, channel, source_type: 'operation', known: linkable, metrics }],
            });
          if (url.pathname.endsWith('/operations')) {
            operations.push(url.searchParams);
            return response({ metadata, anchor_seq: '1', next_cursor: null, data: [] });
          }
          throw new Error('Unexpected audit request');
        }),
      );
      const initial = '?view=channels&asset=general&bucket=day&from=100&to=200';
      const view = await renderWithProviders(
        <>
          <AuditHistoryControls />
          <EconomyAuditPage />
        </>,
        { station: 'admin', locale: 'en', role: 'admin', route: '/economy-audit' + initial },
      );
      await view.user.click(await screen.findByRole('button', { name: label }));
      await waitFor(() => expect(operations.at(-1)?.get('kind')).toBe(kind));
      expect(operations.at(-1)?.get('channel')).toBe(channel);
      const address = screen.getByLabelText('Current audit address');
      expect(address).toHaveTextContent('view=operations');
      expect(new URLSearchParams(address.textContent ?? '').get('kind')).toBe(
        linkable ? kind : null,
      );
      expect(new URLSearchParams(address.textContent ?? '').get('channel')).toBe(
        linkable ? channel : null,
      );
      await view.user.click(screen.getByRole('button', { name: 'Browser back' }));
      await waitFor(() => expect(address.textContent).toBe(initial));
      expect(
        screen.queryByRole('button', { name: /Clear operation filter/ }),
      ).not.toBeInTheDocument();
      await view.user.click(screen.getByRole('button', { name: 'Browser forward' }));
      await screen.findByRole('button', { name: /Clear operation filter/ });
      await view.user.click(screen.getByRole('button', { name: 'Last 7 days' }));
      await waitFor(() =>
        expect(Number(operations.at(-1)?.get('to')) - Number(operations.at(-1)?.get('from'))).toBe(
          7 * 86400,
        ),
      );
      expect(operations.at(-1)?.get('kind')).toBe(kind);
      expect(operations.at(-1)?.get('channel')).toBe(channel);
    },
  );

  it('recovers a failed summary without discarding the successful trend', async () => {
    let summaryReads = 0;
    let seriesReads = 0;
    let recovered = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        ).pathname;
        if (path === '/admin/api/session') return response({ admin: { username: 'audit-admin' } });
        if (path === '/admin/api/time-context')
          return response({ mode: 'site', offset_minutes: 330, server_now_ms: 1_800_000_000_000 });
        if (path.endsWith('/summary')) {
          summaryReads++;
          return !recovered
            ? response(
                { error: { code: 'service_unavailable', message: 'private database detail' } },
                503,
              )
            : response(summary);
        }
        if (path.endsWith('/series')) {
          seriesReads++;
          return response({ metadata, bucket: 'hour', data: [] });
        }
        throw new Error(`Unexpected request: ${path}`);
      }),
    );
    await renderWithProviders(<EconomyAuditPage />, { station: 'admin', locale: 'en' });
    expect(
      await screen.findByRole('heading', { name: 'Accounting audit unavailable' }),
    ).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Current stock' })).toBeNull();
    await screen.findByText('No trend data for this interval.');
    const readsBeforeRetry = { summary: summaryReads, series: seriesReads };
    recovered = true;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Current stock' })).toBeVisible();
    expect(screen.queryByText(/private database detail/)).toBeNull();
    expect(summaryReads).toBe(readsBeforeRetry.summary + 1);
    expect(seriesReads).toBe(readsBeforeRetry.series);
  });

  it('renders exact stock and flow values separately and treats ledger details as text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        ).pathname;
        if (path === '/admin/api/session') return response({ admin: { username: 'audit-admin' } });
        if (path === '/admin/api/time-context')
          return response({ mode: 'site', offset_minutes: 330, server_now_ms: 1_800_000_000_000 });
        if (path.endsWith('/summary')) return response(summary);
        if (path.endsWith('/series')) return response({ metadata, bucket: 'hour', data: [] });
        if (path.endsWith('/operations'))
          return response({
            metadata,
            anchor_seq: '1',
            next_cursor: null,
            data: [
              {
                id: `op_${'A'.repeat(22)}`,
                ledger_seq: '1',
                kind: 'activity_exchange',
                source_type: 'operation',
                source_id: hostile,
                created_at: 1_800_000_000,
                classification: { channel: 'picture_book', behavior: 'exchange', known: true },
                entries: [
                  { asset: 'general', account_kind: 'user', user_id: null, delta: '-1000000' },
                  { asset: 'general', account_kind: 'external', user_id: null, delta: '1000000' },
                  { asset: 'sketch_paper', account_kind: 'user', user_id: null, delta: '1000' },
                  {
                    asset: 'sketch_paper',
                    account_kind: 'external',
                    user_id: null,
                    delta: '-1000',
                  },
                ],
              },
            ],
          });
        throw new Error(`Unexpected request: ${path}`);
      }),
    );
    const { container } = await renderWithProviders(<EconomyAuditPage />, {
      station: 'admin',
      locale: 'en',
    });
    expect(await screen.findByRole('heading', { name: 'Current stock' })).toBeVisible();
    expect(screen.getByText('Positive balances').nextElementSibling).toHaveTextContent(
      /^9,007,199,254,740,993\.123 credits$/,
    );
    expect(screen.getByText('Negative user balances')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Custom dates' }));
    expect(screen.getByLabelText('From')).toBeVisible();
    expect(container.querySelectorAll('.time-context-notice')).toHaveLength(1);
    await waitFor(() =>
      expect(container.querySelector('.time-context-notice')).toHaveTextContent('UTC+05:30'),
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Ledger' }));
    const text = await screen.findByText(hostile);
    expect(text.tagName).toBe('CODE');
    fireEvent.click(screen.getByRole('button', { name: 'Expand this page' }));
    expect(container.querySelector('img')).toBeNull();
    expect(
      screen.getAllByText('Sketch paper').find((element) => element.tagName === 'TD'),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Deidentified')).toHaveLength(2);
    expect(screen.getByText(/Pages include entries through sitewide ID #1/)).toBeVisible();
    expect(screen.getByText(/A negative change in the issuance/)).toBeVisible();
  });

  it('never presents a forbidden audit as an empty inventory', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        ).pathname;
        if (path === '/admin/api/session') return response({ admin: { username: 'audit-admin' } });
        return response(
          {
            error: {
              code: 'forbidden',
              message: 'Accounting audits require administrator access.',
            },
          },
          403,
        );
      }),
    );
    await renderWithProviders(<EconomyAuditPage />, { station: 'admin', locale: 'en' });
    await waitFor(() =>
      expect(
        screen.getAllByText('This action is not allowed for the current account.').length,
      ).toBeGreaterThan(0),
    );
    expect(screen.queryByRole('heading', { name: 'Current stock' })).not.toBeInTheDocument();
  });

  it('shows a localized audit failure without exposing the server message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        ).pathname;
        if (path === '/admin/api/session') return response({ admin: { username: 'audit-admin' } });
        return response(
          { error: { code: 'service_unavailable', message: 'private database detail' } },
          503,
        );
      }),
    );
    await renderWithProviders(<EconomyAuditPage />, { station: 'admin', locale: 'zh' });
    expect(await screen.findAllByText('暂时查不到积分记录，请稍后重试。')).not.toHaveLength(0);
    expect(screen.queryByText(/private database detail/)).toBeNull();
  });
});

it('keeps the previous stock visible after a replacement summary times out', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (url.pathname === '/admin/api/session')
        return response({ admin: { username: 'audit-admin' } });
      if (url.pathname === '/admin/api/time-context')
        return response({ mode: 'site', offset_minutes: 330, server_now_ms: 1_800_000_000_000 });
      if (url.pathname.endsWith('/summary')) {
        return url.searchParams.get('bucket') === 'day'
          ? response({ error: { code: 'service_unavailable', message: 'Timed out' } }, 503)
          : response(summary);
      }
      if (url.pathname.endsWith('/series'))
        return response({ metadata, bucket: url.searchParams.get('bucket') ?? 'hour', data: [] });
      throw new Error(`Unexpected request: ${url.pathname}`);
    }),
  );
  await renderWithProviders(<EconomyAuditPage />, { station: 'admin', locale: 'en' });
  await screen.findByRole('heading', { name: 'Current stock' });
  fireEvent.click(screen.getByRole('button', { name: 'Custom dates' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Apply dates' })).toBeEnabled());
  fireEvent.change(screen.getByRole('combobox', { name: 'Group by' }), {
    target: { value: 'day' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Apply dates' }));
  await screen.findByRole('heading', { name: 'Accounting audit unavailable' });
  expect(screen.getByRole('heading', { name: 'Current stock' })).toBeVisible();
  expect(screen.getByText('The query failed. The previous results are still shown.')).toBeVisible();
});

it('keeps failed retained cursor navigation recoverable through Previous and Retry', async () => {
  let failNext = true;
  const reads: (string | null)[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (url.pathname === '/admin/api/session')
        return response({ admin: { username: 'audit-admin' } });
      if (url.pathname === '/admin/api/time-context')
        return response({ mode: 'site', offset_minutes: 330, server_now_ms: 1_800_000_000_000 });
      if (url.pathname.endsWith('/summary')) return response(summary);
      if (url.pathname.endsWith('/series')) return response({ metadata, bucket: 'hour', data: [] });
      if (url.pathname.endsWith('/operations')) {
        const cursor = url.searchParams.get('cursor');
        reads.push(cursor);
        if (cursor === 'next-page' && failNext)
          return response({ error: { code: 'service_unavailable', message: 'Timed out' } }, 503);
        return response({
          metadata,
          anchor_seq: '1',
          next_cursor: cursor ? null : 'next-page',
          data: [
            {
              id: 'op_' + 'A'.repeat(22),
              ledger_seq: '1',
              kind: 'checkin_award',
              source_type: 'operation',
              source_id: cursor ? 'new-source' : 'previous-source',
              created_at: 1_800_000_000,
              classification: { channel: 'checkin', behavior: 'award', known: true },
              entries: [{ asset: 'general', account_kind: 'user', user_id: null, delta: '1000' }],
            },
          ],
        });
      }
      throw new Error(`Unexpected request: ${url.pathname}`);
    }),
  );
  const view = await renderWithProviders(<EconomyAuditPage />, { station: 'admin' });
  await screen.findByRole('heading', { name: 'Current stock' });
  await view.user.click(screen.getByRole('tab', { name: 'Ledger' }));
  await screen.findByText('previous-source');
  await view.user.click(screen.getByRole('button', { name: 'Next' }));
  await screen.findByRole('heading', { name: 'Accounting audit unavailable' });
  expect(screen.getByText('Page 2 has not loaded. Still showing page 1.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();
  await view.user.click(screen.getByRole('button', { name: 'Next' }));
  expect(reads.filter((cursor) => cursor === 'next-page')).toHaveLength(1);
  await view.user.click(screen.getByRole('button', { name: 'Previous' }));
  await waitFor(() =>
    expect(screen.queryByRole('heading', { name: 'Accounting audit unavailable' })).toBeNull(),
  );
  await view.user.click(screen.getByRole('button', { name: 'Next' }));
  await screen.findByRole('heading', { name: 'Accounting audit unavailable' });
  failNext = false;
  await view.user.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText('new-source');
  expect(reads.filter((cursor) => cursor === 'next-page')).toHaveLength(3);
});

it('uses one snapshot for the trend and its ranked sources and drills from net transfers to a single operation', async () => {
  const reads: URL[] = [];
  const make = (kind: string, channel: string, values: Partial<typeof metrics>) => ({
    kind,
    channel,
    source_type: 'operation',
    known: true,
    metrics: { ...metrics, issued: '0', user_income: '0', ...values },
  });
  const flows = {
    ...metrics,
    issued: '10500',
    user_income: '12500',
    user_expense: '4000',
    internal_transfer: '6000',
    operations: '3',
  };
  const channels = [
    make('checkin_award', 'checkin', { user_income: '10500', issued: '10500' }),
    make('charity_reserve', 'charity', { user_expense: '4000', internal_transfer: '4000' }),
    make('charity_release', 'charity', { user_income: '2000', internal_transfer: '2000' }),
  ];
  const earlier = make('welfare_claim', 'welfare', {
    user_income: '60000',
    internal_transfer: '60000',
  });
  const meta = { ...metadata, from: 1000, to: 2000 };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (u.pathname.endsWith('/session')) return response({ admin: { username: 'audit-admin' } });
      if (u.pathname.endsWith('/time-context'))
        return response({ mode: 'site', offset_minutes: 330, server_now_ms: 1_800_000_000_000 });
      reads.push(u);
      if (u.pathname.endsWith('/summary'))
        return response({
          ...summary,
          metadata: meta,
          reconciliation: {
            ...summary.reconciliation,
            circulating_opening_net: '200000',
            circulating_closing_net: '210500',
            wallet_opening_net: '100000',
            wallet_closing_net: '108500',
            interval_opening_net: '200000',
            interval_closing_net: '210500',
            interval_net_change: '10500',
          },
          flows,
          channels,
          previous: { from: 0, to: 1000, flows: earlier.metrics, channels: [earlier] },
          trend: {
            metadata: meta,
            bucket: 'hour',
            data: [{ start: 1000, end: 2000, metrics: flows }],
          },
          wallets: {
            positive: '24000',
            negative: '1',
            p50: '3200',
            top_count: '240',
            top_amount: '12550000',
          },
        });
      if (u.pathname.endsWith('/operations'))
        return response({
          metadata: { ...meta, detail_retained_from: 2100 },
          anchor_seq: '1',
          next_cursor: null,
          data: [],
        });
      throw Error('The overview must not repeat range queries');
    }),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);
  const view = await renderWithProviders(<EconomyAuditPage />, {
    route: '/economy-audit?from=1000&to=2000',
    station: 'admin',
    locale: 'en',
  });
  const metric = await screen.findByText('Net wallet change');
  expect(metric.nextElementSibling).toHaveTextContent('+8.5 credits');
  expect(metric).toHaveTextContent('Up 8.5% since start');
  expect(screen.getByText('Change in circulation', { selector: 'dt' })).toHaveTextContent(
    'Up 5.3% since start',
  );
  expect(
    screen.getByText('Change in circulation', { selector: 'dt' }).nextElementSibling,
  ).toHaveTextContent('+10.5 credits');
  await view.user.click(screen.getByRole('radio', { name: 'Wallets' }));
  expect(screen.getByText('Top 1%').parentElement).toHaveTextContent('240 wallets');
  await view.user.click(screen.getByRole('button', { name: 'Change vs previous' }));
  expect(screen.getByRole('button', { name: /Daily welfare/ })).toHaveTextContent('-60 credits');
  await view.user.click(screen.getByRole('button', { name: 'Net amount' }));
  const charity = screen.getByRole('button', { name: /Charity API/ });
  expect(charity).toHaveTextContent('-2 credits');
  await view.user.click(charity);
  expect(await screen.findByRole('combobox', { name: 'Business' })).toHaveValue('charity');
  expect(reads.map((u) => u.pathname)).toEqual(['/admin/api/economy-audit/summary']);
  const release = screen.getByRole('button', { name: 'Charity API · Release hold' });
  await view.user.click(release);
  await waitFor(() =>
    expect(reads.find((u) => u.pathname.endsWith('/operations'))?.searchParams.get('kind')).toBe(
      'charity_release',
    ),
  );
  expect(await screen.findByText(/Only hourly and daily totals remain/)).toBeVisible();
  expect(screen.queryByText('No matching ledger entries')).toBeNull();
  await view.user.click(screen.getByRole('button', { name: 'View period totals' }));
  expect(screen.getByRole('tab', { name: 'Trends' })).toHaveAttribute('aria-selected', 'true');
  await view.user.click(screen.getByRole('tab', { name: 'Channels' }));
  expect(await screen.findByRole('combobox', { name: 'Business' })).toHaveValue('charity');
  expect(screen.queryByRole('button', { name: 'Clear operation filter' })).toBeNull();
  await view.user.click(screen.getByRole('button', { name: 'Show all channels' }));
  await view.user.click(screen.getByRole('button', { name: /Daily welfare.*previous period/ }));
  await waitFor(() =>
    expect(reads.filter((u) => u.pathname.endsWith('/operations'))).toHaveLength(2),
  );
  const previous = reads.find(
    (u) => u.pathname.endsWith('/operations') && u.searchParams.get('kind') === 'welfare_claim',
  );
  expect(previous?.searchParams.get('from')).toBe('0');
  expect(previous?.searchParams.get('to')).toBe('1000');
});

it('looks up the hold behind a release on demand without changing the ledger filter', async () => {
  const requests: URL[] = [];
  const make = (release: boolean) => ({
    id: 'op_' + (release ? 'A' : 'B').repeat(21) + 'A',
    ledger_seq: release ? '2' : '1',
    kind: release ? 'charity_release' : 'charity_reserve',
    source_type: 'logical_request',
    source_id: 'request-1',
    created_at: release ? 1799999999 : 1799999900,
    classification: { channel: 'charity', behavior: release ? 'refund' : 'reserve', known: true },
    entries: [
      { asset: 'general', account_kind: 'user', user_id: '41', delta: release ? '5000' : '-5000' },
      {
        asset: 'general',
        account_kind: 'platform',
        user_id: null,
        delta: release ? '-5000' : '5000',
        reserve: true,
      },
    ],
  });
  const row = make(true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (url.pathname.endsWith('/session'))
        return response({ admin: { username: 'audit-admin' } });
      if (url.pathname.endsWith('/time-context'))
        return response({ mode: 'site', offset_minutes: 330, server_now_ms: 1_800_000_000_000 });
      if (url.pathname.endsWith('/summary')) return response(summary);
      if (!url.pathname.endsWith('/operations')) throw Error(url.pathname);
      requests.push(url);
      return response({
        metadata,
        anchor_seq: '2',
        next_cursor: null,
        data: url.searchParams.has('related') ? [row, make(false)] : [row],
      });
    }),
  );
  const view = await renderWithProviders(<EconomyAuditPage />, {
    station: 'admin',
    locale: 'en',
    route:
      '/economy-audit?view=operations&from=1799999998&to=1800000000&kind=charity_release&channel=charity',
  });
  const release = await screen.findByText('Release hold', {
    selector: '.audit-operation summary *',
  });
  expect(release.closest('summary')).toHaveTextContent('Charity API · Release hold');
  await view.user.click(release);
  expect(screen.getByText('Reserve')).toBeVisible();
  expect(screen.queryByText(/A negative change in the issuance/)).toBeNull();
  expect(screen.getByText('General credits · Charity API · Release hold')).toBeVisible();
  expect(requests).toHaveLength(1);
  await view.user.click(screen.getByText('See related entries'));
  const group = await screen.findByRole('table', { name: 'Related entries' });
  expect(group).toHaveTextContent('Request hold');
  expect(group).toHaveTextContent('Release hold (selected)');
  expect(screen.getByText(/Wallet change on this page/)).toHaveTextContent('0 credits');
  expect(requests).toHaveLength(2);
  const params = requests[1].searchParams;
  expect(params.get('related')).toBe(row.id);
  expect(params.get('from')).toBe('0');
  expect(params.has('kind')).toBe(false);
  expect(screen.getByRole('button', { name: 'Clear operation filter' })).toBeVisible();
  await view.user.click(screen.getByRole('button', { name: 'All entries for this period' }));
  await waitFor(() => expect(requests).toHaveLength(3));
  const cleared = requests[2].searchParams;
  expect(cleared.get('from')).toBe('1799999998');
  expect(cleared.has('kind') || cleared.has('channel') || cleared.has('related')).toBe(false);
});

it('labels a retained summary separately from fresh ledger dates after a timeout', async () => {
  let fail = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (url.pathname.endsWith('/session'))
        return response({ admin: { username: 'audit-admin' } });
      if (url.pathname.endsWith('/time-context'))
        return response({ mode: 'site', offset_minutes: 330, server_now_ms: 1_800_000_000_000 });
      const meta = {
        ...metadata,
        from: Number(url.searchParams.get('from')),
        to: Number(url.searchParams.get('to')),
      };
      if (url.pathname.endsWith('/summary')) {
        if (fail)
          return response({ error: { code: 'service_unavailable', message: 'Timed out' } }, 503);
        return response({ ...summary, metadata: meta });
      }
      if (url.pathname.endsWith('/operations'))
        return response({ metadata: meta, anchor_seq: '1', next_cursor: null, data: [] });
      throw Error(url.pathname);
    }),
  );
  const view = await renderWithProviders(<EconomyAuditPage />, {
    station: 'admin',
    locale: 'en',
    route: '/economy-audit?view=operations&from=1&to=2',
  });
  await screen.findByRole('heading', { name: 'Current stock' });
  fail = true;
  await view.user.click(screen.getByRole('button', { name: 'Last 7 days' }));
  await screen.findByRole('heading', { name: 'Accounting audit unavailable' });
  expect(screen.getByText(/Previous query totals/)).toHaveTextContent('1970-01-01');
  expect(screen.queryByText('1 entry')).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByText(/Ledger range/)).not.toHaveTextContent('1970-01-01'));
  expect(screen.getByText(/Previous balance snapshot/)).toBeVisible();
});

it.each([
  [0, 1, 'No records cover this period'],
  [1800000001, 1800003600, 'This period has not started'],
] as const)('does not turn missing data into zero flows for %i–%i', async (from, to, message) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (url.pathname.endsWith('/session'))
        return response({ admin: { username: 'audit-admin' } });
      if (url.pathname.endsWith('/time-context'))
        return response({ mode: 'site', offset_minutes: 330, server_now_ms: 1_800_000_000_000 });
      if (url.pathname.endsWith('/summary')) {
        return response({
          ...summary,
          metadata: { ...metadata, from, to },
          flows: { ...metrics, operations: '0', issued: '0', user_income: '0' },
        });
      }
      throw Error(url.pathname);
    }),
  );
  await renderWithProviders(<EconomyAuditPage />, {
    station: 'admin',
    locale: 'en',
    route: '/economy-audit?from=' + from + '&to=' + to,
  });
  expect(await screen.findByText(new RegExp(message))).toBeVisible();
  expect(screen.queryByText('Net wallet change')).toBeNull();
  expect(screen.queryByText('0 entries')).toBeNull();
  expect(screen.getByRole('heading', { name: 'Current stock' })).toBeVisible();
});

it.each(['general', 'game'])(
  'keeps %s inactivity links on the same site days in both directions',
  async (asset) => {
    const from = Date.UTC(2026, 10, 1) / 1000 - 330 * 60,
      to = from + 30 * 86400;
    const params = new URLSearchParams({
      view: 'operations',
      asset,
      bucket: 'day',
      from: String(from),
      to: String(to),
      kind: 'inactivity_decay',
      channel: 'inactivity',
    });
    const queries: URL[] = [];
    const meta = {
      ...metadata,
      asset,
      from,
      to,
      snapshot_at: asset === 'general' ? to - 3600 : to + 30,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        );
        if (u.pathname.endsWith('/session'))
          return response({ admin: { username: 'audit-admin' } });
        if (u.pathname.endsWith('/time-context'))
          return response({ mode: 'site', offset_minutes: 330, server_now_ms: 1_800_000_000_000 });
        if (u.pathname.endsWith('/summary')) return response({ ...summary, metadata: meta });
        if (!u.pathname.endsWith('/operations')) throw Error(u.pathname);
        queries.push(u);
        return response({ metadata: meta, anchor_seq: '9', next_cursor: null, data: [] });
      }),
    );
    await renderWithProviders(<EconomyAuditPage />, {
      station: 'admin',
      locale: 'zh',
      route: '/economy-audit?' + params,
    });
    await waitFor(() =>
      expect(screen.getByRole('link', { name: /查看清理人数/ })).toHaveAttribute(
        'href',
        '/activity-stats?from=2026-11-01&through=2026-11-30#cleanup',
      ),
    );
    if (asset === 'general') {
      expect(screen.getByText(/今天还没结束/)).toBeVisible();
      expect(screen.queryByText(/包含未来时段/)).toBeNull();
    } else {
      expect(screen.queryByText(/今天还没结束/)).toBeNull();
    }
    expect(screen.getByText('低活跃清理 · 扣减余额')).toBeVisible();
    expect(queries).toHaveLength(1);
    for (const [key, value] of params)
      if (key !== 'view') expect(queries[0].searchParams.get(key)).toBe(value);
  },
);
