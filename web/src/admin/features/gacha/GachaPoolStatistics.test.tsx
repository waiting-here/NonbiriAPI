import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import {
  statisticsCards,
  statisticsPage,
  statisticsPool,
  statisticsRarities,
  removedStatisticsPool,
} from '../../../../test/fixtures/gacha-statistics';
import { GachaPoolStatistics } from './GachaPoolStatistics';
import type { ChartRow } from './chartExport';

vi.mock('./GachaStatisticsChart', () => ({
  GachaStatisticsChart: ({ title, rows }: { title: string; rows: ChartRow[] }) => (
    <div>
      <p>{title}</p>
      <output data-testid="chart-data">{JSON.stringify(rows)}</output>
    </div>
  ),
}));
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
async function setup({ empty = false, fail = false } = {}) {
  const requests: URL[] = [];
  let failed = false;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'https://admin.example');
      requests.push(url);
      if (url.pathname === '/admin/api/gacha/statistics/pools')
        return json(
          statisticsPage(empty ? [] : [statisticsPool, removedStatisticsPool], url.searchParams),
        );
      if (url.pathname === '/admin/api/gacha/statistics/pools/permanent/cards') {
        if (fail && !failed) {
          failed = true;
          return json(
            { error: { code: 'internal_error', message: 'Statistics unavailable' } },
            503,
          );
        }
        const q = url.searchParams.get('q') ?? '';
        const items = statisticsCards.filter((row) =>
          row.name_en.toLowerCase().includes(q.toLowerCase()),
        );
        return json({
          pool: statisticsPool,
          ...statisticsPage(items, url.searchParams),
          rarity_totals: statisticsRarities,
          top_cards: statisticsCards.slice(0, 2),
        });
      }
      if (url.pathname === '/admin/api/gacha/statistics/pools/gp_removed/cards')
        return json({
          pool: removedStatisticsPool,
          ...statisticsPage(
            [
              {
                ...statisticsCards[0]!,
                rarity: null,
                count: '0',
                participant_count: '0',
                first_acquisition_count: '0',
              },
            ],
            url.searchParams,
          ),
          rarity_totals: [{ rarity: null, count: '0', first_acquisition_count: '0' }],
          top_cards: [],
        });
      throw Error('Unexpected request: ' + url.pathname);
    }),
  );
  const view = await renderWithProviders(<GachaPoolStatistics accountKey="admin" />, {
    station: 'admin',
    locale: 'en',
    role: 'admin',
  });
  return { ...view, requests };
}
describe('administrator draw statistics', () => {
  it('keeps the unsubmitted card search while sorting pools', async () => {
    const { user } = await setup();
    await screen.findByRole('table', { name: 'Card counts' });
    await user.type(screen.getByRole('searchbox', { name: 'Search cards' }), 'partly typed');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Pool order' }), 'draws');
    await screen.findByRole('table', { name: 'Card counts' });
    expect(screen.getByRole('searchbox', { name: 'Search cards' })).toHaveValue('partly typed');
  });
  it('keeps two search drafts and their reset actions independent', async () => {
    const { requests, user } = await setup();
    await screen.findByRole('table', { name: 'Card counts' });
    const pools = screen.getByRole('searchbox', { name: 'Search pools' });
    const cards = screen.getByRole('searchbox', { name: 'Search cards' });
    const n = requests.length;
    for (const input of [cards, pools]) {
      await user.click(input);
      await user.paste('鲸'.repeat(129));
      await user.keyboard('{Enter}');
      expect(input).toHaveAttribute('aria-invalid', 'true');
    }
    expect(requests).toHaveLength(n);
    await user.click(
      within(screen.getByRole('form', { name: 'Pool filters' })).getByRole('button', {
        name: 'Reset',
      }),
    );
    expect(pools).toHaveValue('');
    expect(cards).toHaveValue('鲸'.repeat(129));
    await user.clear(cards);
    await user.type(cards, 'silver{Enter}');
    await waitFor(() => expect(requests.at(-1)?.searchParams.get('q')).toBe('silver'));
    await screen.findByRole('table', { name: 'Card counts' });
    expect(pools).toHaveValue('');
    expect(cards).toHaveValue('silver');
  });

  it('keeps exact totals and separates acquisitions, participants and first acquisitions', async () => {
    await setup();
    const panel = await screen.findByRole('region', { name: 'Selected pool statistics' });
    await waitFor(() =>
      expect(within(panel).getByLabelText('9,007,199,254,740,993')).toBeVisible(),
    );
    expect(
      within(panel).getByText(
        'A ten-pull counts as ten draws, including duplicates. Each player counts once in the selected pool. A first acquisition means they did not own that card before the draw.',
      ),
    ).toBeVisible();
    const table = within(panel).getByRole('table', { name: 'Card counts' });
    expect(within(table).getByRole('columnheader', { name: 'First-time owners' })).toBeVisible();
    const row = within(table).getByRole('row', { name: /First star/ });
    expect(within(row).getByLabelText('9,007,199,254,740,000')).toBeVisible();
    expect(within(row).getByLabelText('1,234')).toBeVisible();
    expect(within(row).getByLabelText('17')).toBeVisible();
    expect(within(panel).getByLabelText('19')).toBeVisible();
  });
  it('pages and searches one pool while charts and complete downloads keep whole-pool scope', async () => {
    const view = await setup();
    const panel = await screen.findByRole('region', { name: 'Selected pool statistics' });
    await within(panel).findByRole('table', { name: 'Card counts' });
    await view.user.click(within(panel).getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(
        view.requests.some(
          (url) =>
            url.pathname.endsWith('/permanent/cards') && url.searchParams.get('page') === '2',
        ),
      ).toBe(true),
    );
    await view.user.type(within(panel).getByLabelText('Search cards'), 'silver');
    const filters = within(panel).getByRole('form', { name: 'Card filters' });
    await view.user.click(within(filters).getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(
        view.requests.some(
          (url) => url.searchParams.get('q') === 'silver' && url.searchParams.get('page') === '1',
        ),
      ).toBe(true),
    );
    await within(panel).findByText('Silver moon');
    await view.user.selectOptions(within(panel).getByLabelText('Card order'), 'rarity');
    await waitFor(() =>
      expect(
        view.requests.some(
          (url) =>
            url.searchParams.get('q') === 'silver' && url.searchParams.get('sort') === 'rarity',
        ),
      ).toBe(true),
    );
    expect(within(panel).getAllByTestId('chart-data')[1]).toHaveTextContent('First star');
    expect(within(panel).getByRole('link', { name: 'Download full JSON' })).toHaveAttribute(
      'href',
      '/admin/api/gacha/statistics/pools/permanent/export?format=json',
    );
    expect(within(panel).getByRole('link', { name: 'Download full CSV' })).toHaveAttribute(
      'href',
      '/admin/api/gacha/statistics/pools/permanent/export?format=csv',
    );
  });
  it('goes back to the same pool button and reopens the current card page', async () => {
    const view = await setup();
    const panel = await screen.findByRole('region', { name: 'Selected pool statistics' });
    await within(panel).findByRole('table', { name: 'Card counts' });
    const list = screen.getByRole('table', { name: 'Pool statistics' });
    const back = within(panel).getByRole('button', { name: 'Back to pools' });
    await view.user.click(within(panel).getByRole('button', { name: 'Next' }));
    await within(panel).findByText('card-21');
    const read = view.requests.length;
    await view.user.click(back);
    const selected = within(list).getByRole('button', { name: 'View current pool' });
    expect(selected).toHaveFocus();
    await view.user.keyboard('{Enter}');
    expect(panel).toHaveFocus();
    await view.user.tab();
    expect(back).toHaveFocus();
    expect(within(panel).getByText('card-21')).toBeVisible();
    expect(view.requests).toHaveLength(read);
  });
  it('retains removed pool statistics and zero counts with unspecified rarity', async () => {
    const view = await setup();
    const list = await screen.findByRole('table', { name: 'Pool statistics' });
    const removed = within(list).getByRole('row', { name: /Removed season/ });
    await view.user.click(within(removed).getByRole('button', { name: 'View card counts' }));
    const panel = screen.getByRole('region', { name: 'Selected pool statistics' });
    await within(panel).findByRole('heading', { name: 'Removed season' });
    expect(panel).toHaveFocus();
    await view.user.click(within(panel).getByRole('button', { name: 'Back to pools' }));
    expect(within(removed).getByRole('button', { name: 'View current pool' })).toHaveFocus();
    expect(within(panel).getByText('Pool configuration removed')).toBeVisible();
    expect(within(panel).getByText('This pool has no completed draw results yet.')).toBeVisible();
    expect(
      within(within(panel).getByRole('table', { name: 'Card counts' })).getByText('Unspecified'),
    ).toBeVisible();
  });
  it('keeps the pool browser usable when card loading fails and retries the selected pool', async () => {
    const view = await setup({ fail: true });
    const panel = await screen.findByRole('region', { name: 'Selected pool statistics' });
    expect(await within(panel).findByRole('alert')).toHaveTextContent('Statistics unavailable');
    expect(screen.getByRole('table', { name: 'Pool statistics' })).toBeVisible();
    expect(within(panel).getByRole('searchbox', { name: 'Search cards' })).toBeVisible();
    await view.user.click(within(panel).getByRole('button', { name: 'Retry' }));
    await within(panel).findByRole('table', { name: 'Card counts' });
  });
  it('explains an empty pool list without requesting any card or user data', async () => {
    const view = await setup({ empty: true });
    await screen.findByRole('heading', { name: 'No pool statistics' });
    expect(view.requests).toHaveLength(1);
    expect(
      screen.queryByRole('region', { name: 'Selected pool statistics' }),
    ).not.toBeInTheDocument();
  });
});
