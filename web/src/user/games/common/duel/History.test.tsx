import { screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../../test/unit/support';
import { biddingCodec } from '../../bidding/normalize';
import { DuelHistory, DuelRoundLog } from './History';

const reads = vi.hoisted(() => ({ history: vi.fn(), rounds: vi.fn(), detail: vi.fn() }));
vi.mock('./api', () => ({
  duelKeys: { root: (game: string) => ['duel', game] },
  readHistory: reads.history,
  readRounds: reads.rounds,
  readDetail: reads.detail,
}));

beforeEach(() => {
  reads.detail.mockReset().mockRejectedValue(new Error('Detail unavailable'));
  reads.history.mockReset();
  reads.rounds.mockReset();
});

it('returns from the third history page through each visited page', async () => {
  reads.history.mockImplementation(async (_codec, cursor) => {
    const page = cursor === 'third' ? 3 : cursor === 'second' ? 2 : 1;
    return {
      items: [
        {
          id: 'history-' + page,
          outcome: 'win',
          terminalAt: 1800000000 + page,
          scores: [page, 0],
          you: 0,
        },
      ],
      nextCursor: page === 1 ? 'second' : page === 2 ? 'third' : null,
    };
  });
  const view = await renderWithProviders(
    <DuelHistory codec={biddingCodec} onClose={vi.fn()} renderRound={() => null} />,
    { station: 'user', role: 'user' },
  );
  const next = () => screen.getByRole('button', { name: 'Next page' });
  const previous = () => screen.getByRole('button', { name: 'Previous page' });
  await screen.findByRole('button', { name: /1 : 0/ });
  expect(previous()).toBeDisabled();
  await view.user.click(next());
  await screen.findByRole('button', { name: /2 : 0/ });
  expect(screen.getByText('Page 2')).toBeVisible();
  await view.user.click(next());
  await screen.findByRole('button', { name: /3 : 0/ });
  expect(next()).toBeDisabled();
  expect(screen.getByRole('button', { name: /3 : 0/ })).toHaveFocus();
  await view.user.click(previous());
  await screen.findByRole('button', { name: /2 : 0/ });
  expect(screen.getByText('Page 2')).toBeVisible();
  await view.user.click(previous());
  await screen.findByRole('button', { name: /1 : 0/ });
  expect(previous()).toBeDisabled();
});

it('returns through round log pages and refreshes the first page', async () => {
  reads.rounds.mockImplementation(async (_codec, _id, _active, cursor) => {
    const page = cursor === 'third' ? 3 : cursor === 'second' ? 2 : 1;
    return {
      items: [{ round: page, timeouts: [false, false] }],
      nextCursor: page === 1 ? 'second' : page === 2 ? 'third' : null,
    };
  });
  const view = await renderWithProviders(
    <DuelRoundLog
      codec={biddingCodec}
      id="history"
      active={false}
      you={0}
      renderRound={(round) => <p>Log item {round.round}</p>}
    />,
    { station: 'user', role: 'user' },
  );
  const next = () => screen.getByRole('button', { name: 'Next page' });
  await screen.findByText('Log item 1');
  await view.user.click(next());
  await screen.findByText('Log item 2');
  await view.user.click(next());
  await screen.findByText('Log item 3');
  expect(view.container.querySelector('.duel-round > summary')).toHaveFocus();
  await view.user.click(screen.getByRole('button', { name: 'Previous page' }));
  await screen.findByText('Log item 2');
  expect(screen.getByText('Page 2')).toBeVisible();
  await view.user.click(screen.getByRole('button', { name: 'Refresh / first page' }));
  await screen.findByText('Log item 1');
  expect(screen.getByText('Page 1')).toBeVisible();
});

const historyPage = (ids: number[], nextCursor: string | null = null) => ({
  items: ids.map((i) => ({
    id: 'history-' + i,
    outcome: 'win',
    terminalAt: 1800000000 + i,
    scores: [i, 0],
    you: 0,
  })),
  nextCursor,
});
const renderHistory = () =>
  renderWithProviders(
    <DuelHistory codec={biddingCodec} onClose={vi.fn()} renderRound={() => null} />,
    { station: 'user', role: 'user' },
  );

it.each([
  { ids: [30, 10, 20], target: '20' },
  { ids: [30, 10], target: '30' },
  { ids: [], target: null },
])('returns to the right history entry after the page changes to $ids', async ({ ids, target }) => {
  reads.history
    .mockResolvedValueOnce(historyPage([10, 20, 30]))
    .mockResolvedValue(historyPage(ids));
  const view = await renderHistory();
  await view.user.click(await screen.findByRole('button', { name: /20 : 0/ }));
  const back = screen.getByRole('button', { name: 'Back to list' });
  await screen.findByRole('button', { name: 'Refresh state' });
  expect(back).toHaveFocus();
  await view.user.click(back);
  await waitFor(() => expect(reads.history).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(
      target
        ? screen.getByRole('button', { name: new RegExp(target + ' : 0') })
        : screen.getByText('No games yet.'),
    ).toHaveFocus(),
  );
});

it('follows an explicit retry after a failed history page change', async () => {
  reads.history
    .mockResolvedValueOnce(historyPage([1], 'second'))
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce(historyPage([2]));
  const view = await renderHistory();
  await screen.findByRole('button', { name: /1 : 0/ });
  await view.user.click(screen.getByRole('button', { name: 'Next page' }));
  const retry = await screen.findByRole('button', { name: 'Refresh state' });
  expect(retry).toHaveFocus();
  await view.user.click(retry);
  expect(await screen.findByRole('button', { name: /2 : 0/ })).toHaveFocus();
});

it('does not pull focus back from Close when a delayed page responds', async () => {
  let finish!: (page: ReturnType<typeof historyPage>) => void;
  const later = new Promise<ReturnType<typeof historyPage>>((resolve) => {
    finish = resolve;
  });
  reads.history.mockResolvedValueOnce(historyPage([1], 'second')).mockReturnValueOnce(later);
  const view = await renderHistory();
  await screen.findByRole('button', { name: /1 : 0/ });
  await view.user.click(screen.getByRole('button', { name: 'Next page' }));
  await screen.findByText('Confirming…');
  const close = screen.getByRole('button', { name: 'Close' });
  close.focus();
  finish(historyPage([2]));
  await screen.findByRole('button', { name: /2 : 0/ });
  expect(close).toHaveFocus();
});
