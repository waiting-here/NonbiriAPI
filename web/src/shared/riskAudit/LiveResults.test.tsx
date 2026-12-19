import { act, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useLocation } from 'react-router';
import { renderWithProviders } from '../../../test/unit/support';
import { ApiError } from '@shared/query/http';
import { LivePages, LiveResults } from './LiveResults';
import { livePart } from './livePage';
import type { Page, TaskKind, Filters } from './api';

const read = vi.hoisted(() => vi.fn());
vi.mock('./api', () => ({ riskAPI: () => ({ users: read, clients: read, ips: read }) }));

const time = { from: 1790000000, to: 1790086400, watermark: '9007199254740993', revision: '2' };
function chunk(
  next: string,
  items: string[] = [],
  changes: Partial<Page<string>> = {},
): Page<string> {
  return {
    ...time,
    items,
    next,
    has_more: !!next,
    scanned: 100,
    coverage: 'observed_minutes',
    ...changes,
  };
}
function Location() {
  return <output data-testid="location">{useLocation().search}</output>;
}
function show(kind: TaskKind = 'users') {
  return renderWithProviders(
    <LivePages>
      <Location />
      <LiveResults<string>
        scopeKey="5"
        role="steward"
        kind={kind}
        filters={{ kind: 'total', lookback_hours: 168 }}
        canManage={false}
        renderRows={(items) => (
          <ol>
            {items.map((v) => (
              <li key={v}>{v}</li>
            ))}
          </ol>
        )}
      />
    </LivePages>,
    { station: 'user', role: 'level5', route: '/steward?tab=risk' },
  );
}
beforeEach(() => {
  read.mockReset();
});
const labels = Array.from({ length: 21 }, (_, i) => 'Row ' + (i + 1));

it('assembles full match pages, probes past trailing blanks and resumes before the next hit', async () => {
  read.mockImplementation((f: Filters) => {
    if (!f.after) return chunk('100', labels.slice(0, 9));
    if (f.after === '100') return chunk('200');
    if (f.after === '200') return chunk('300', labels.slice(9, 20));
    if (f.after === '300') return chunk('400');
    return chunk('', [labels[20]!]);
  });
  const { user } = await show();
  await screen.findByText('Row 1');
  expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
  const next = await screen.findByRole('button', { name: 'Next page' });
  expect(screen.getAllByRole('listitem').map((el) => el.textContent)).toEqual(labels.slice(0, 20));
  expect(read.mock.calls.map(([f]) => [f.after, f.limit])).toEqual([
    [undefined, 20],
    ['100', 11],
    ['200', 11],
    ['300', 1],
    ['400', 1],
  ]);
  await user.click(next);
  await screen.findByText('Row 21');
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(read.mock.lastCall?.[0]).toMatchObject({
    after: '400',
    limit: 20,
    from: time.from,
    to: time.to,
    watermark: time.watermark,
  });
  await user.click(screen.getByRole('button', { name: 'Previous page' }));
  await screen.findByText('Row 1');
  expect(read.mock.calls.find(([f], i) => i > 5 && !f.after)?.[0]).toMatchObject({
    from: time.from,
    to: time.to,
    watermark: time.watermark,
  });
});

it('does not offer a blank page when the last 20 results precede empty batches', async () => {
  read
    .mockResolvedValueOnce(chunk('200', labels.slice(0, 20)))
    .mockResolvedValueOnce(chunk('300'))
    .mockResolvedValue(chunk(''));
  await show();
  await screen.findByText('Row 20');
  await waitFor(() => expect(screen.queryByText('Looking for matches…')).toBeNull());
  expect(read).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
  expect(screen.queryByText('No matches in this time range.')).toBeNull();
});

it('cancels an in-flight continuation and resumes at the same cursor', async () => {
  read
    .mockResolvedValueOnce(chunk('100'))
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValue(chunk('', ['Resume here']));
  const { user } = await show();
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await user.click(screen.getByRole('button', { name: 'Stop scan' }));
  expect(read.mock.calls[1]?.[1].aborted).toBe(true);
  expect(await screen.findByText(/Paused\. Some records/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Continue search' }));
  await screen.findByText('Resume here');
  expect(read.mock.calls[2]?.[0]).toEqual(read.mock.calls[1]?.[0]);
});

it('can stop and restart before the first segment resolves', async () => {
  read.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(chunk(''));
  const { user } = await show();
  await user.click(await screen.findByRole('button', { name: 'Stop scan' }));
  expect(read.mock.calls[0]?.[1].aborted).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Continue search' }));
  expect(await screen.findByText('No matches in this time range.')).toBeVisible();
});

it('retries only the interrupted part and rejects mixed filter revisions', async () => {
  read
    .mockResolvedValueOnce(chunk('200', ['First part']))
    .mockRejectedValueOnce(new ApiError('network_error', 'Connection lost', 0))
    .mockResolvedValueOnce(chunk('', ['Different policy'], { revision: '3' }))
    .mockResolvedValue(chunk('', ['New search'], { revision: '3' }));
  const { user } = await show();
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.queryByText('First part')).toBeNull();
  expect(screen.getByText(/Checked 100 records on this page/)).toBeVisible();
  await user.click(retry);
  const start = await screen.findByRole('button', { name: 'Start over' });
  expect(read.mock.calls[2]?.[0]).toEqual(read.mock.calls[1]?.[0]);
  expect(screen.queryByText('Different policy')).toBeNull();
  await user.click(start);
  await screen.findByText('New search');
  expect(read.mock.lastCall?.[0].lookback_hours).toBe(168);
  expect(read.mock.lastCall?.[0].after).toBeUndefined();
});

it('drops a delayed old query when a new signal is applied', async () => {
  let finish!: (page: Page<string>) => void;
  read
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(chunk('', ['Current']));
  const { user } = await show();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Risk filter' }), 'concurrency');
  await user.click(screen.getByRole('button', { name: 'Search' }));
  expect(await screen.findByText('Current')).toBeVisible();
  expect(read.mock.calls[0]?.[1].aborted).toBe(true);
  expect(read.mock.calls.map(([f]) => f.signal)).toEqual(['any', 'concurrency']);
  await act(async () => finish(chunk('', ['Old'])));
  expect(screen.queryByText('Old')).toBeNull();
});

it('distinguishes bounded coverage, no active rules and an exhausted search', async () => {
  read.mockResolvedValue(chunk('', [], { coverage: 'bounded_scan' }));
  const view = await show();
  expect(await screen.findByText(/Only part of this time range/)).toBeVisible();
  expect(screen.queryByText('No matches in this time range.')).toBeNull();
  view.unmount();
  read.mockResolvedValue(chunk('', [], { coverage: 'no_rules' }));
  await show('client_hits');
  expect(await screen.findByText('No client rules are enabled.')).toBeVisible();
});

it('keeps address cursors off the URL and trusts already filtered address pages', async () => {
  read
    .mockResolvedValueOnce(chunk('192.0.2.12', labels.slice(0, 20)))
    .mockResolvedValue(chunk('', [labels[20]!]));
  const { user } = await show('shared_ips');
  await user.click(await screen.findByRole('button', { name: 'Next page' }));
  await screen.findByText('Row 21');
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.lastCall?.[0].after).toBe('192.0.2.12');
  expect(screen.getByTestId('location')).not.toHaveTextContent('192.0.2.12');
});

it('allows a return to the preceding page after a failed read', async () => {
  read
    .mockResolvedValueOnce(chunk('200', labels.slice(0, 20)))
    .mockResolvedValueOnce(chunk('', [labels[20]!]))
    .mockRejectedValueOnce(new ApiError('network_error', 'Offline', 0))
    .mockResolvedValue(chunk('', labels.slice(0, 20)));
  const { user } = await show();
  await user.click(await screen.findByRole('button', { name: 'Next page' }));
  await screen.findByRole('button', { name: 'Retry' });
  await user.click(screen.getByRole('button', { name: 'Previous page' }));
  await screen.findByText('Row 1');
  expect(screen.getByRole('group', { name: 'Matches' })).toHaveFocus();
  expect(read.mock.lastCall?.[0].after).toBeUndefined();
});

it('leaves focus on the filters when a slow page arrives after the reviewer moves on', async () => {
  let finish!: (value: Page<string>) => void;
  read
    .mockResolvedValueOnce(chunk('200', labels.slice(0, 20)))
    .mockResolvedValueOnce(chunk('', [labels[20]!]))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  const { user } = await show();
  await user.click(await screen.findByRole('button', { name: 'Next page' }));
  const filter = screen.getByLabelText('Risk filter');
  filter.focus();
  await act(async () => finish(chunk('', [labels[20]!])));
  await screen.findByText('Row 21');
  expect(filter).toHaveFocus();
});

it('compares both parts of a client cursor and never loops on a stalled response', async () => {
  const old = { after: '9007199254740993', after_at: time.from };
  const page = chunk('1', [], { next_at: time.from + 1 });
  const step = { count: 0, time, cursor: old };
  expect(livePart(page, step, 'client_hits', 'any').resume?.cursor).toEqual({
    after: '1',
    after_at: time.from + 1,
  });
  expect(() =>
    livePart({ ...page, next: old.after, next_at: old.after_at }, step, 'client_hits', 'any'),
  ).toThrow();
  read
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(chunk('2', [], { next_at: time.from + 1 }))
    .mockResolvedValue(chunk('', ['Later request']));
  await show('client_hits');
  expect(await screen.findByText('Later request')).toBeVisible();
  expect(read.mock.calls[2]?.[0]).toMatchObject({
    after: '2',
    after_at: time.from + 1,
    view: 'matches',
  });
});
