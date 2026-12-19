import { ApiError } from '@shared/query/http';
import { screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { PeriodGraph } from './PeriodGraph';
import { layoutKey } from './nodePositions';
import type { PeriodRecord } from './api';

const api = vi.hoisted(() => ({ getGraphLayout: vi.fn(), saveGraphLayout: vi.fn() }));
vi.mock('./api', () => ({ ...api }));
const node = {
  period_id: 'period',
  description: '',
  map_x: 200,
  map_y: 200,
  revision: '1',
  version_id: 'version',
  hidden: false,
};
const period: PeriodRecord = {
  id: 'period',
  title: 'Season',
  description: '',
  state: 'draft',
  visible: false,
  paused: false,
  past_public: false,
  starts_at: 0,
  ends_at: 0,
  revision: '4',
  leaderboard_final: false,
  nodes: [
    { ...node, id: 'first', title: 'First', order: 0 },
    { ...node, id: 'second', title: 'Second', order: 1 },
  ],
};
const original = [
  { node_id: 'first', map_x: 192, map_y: 213 },
  { node_id: 'second', map_x: 200, map_y: 200 },
];
const tidy = [
  { node_id: 'first', map_x: 96, map_y: 80 },
  { node_id: 'second', map_x: 248, map_y: 80 },
];
async function setup() {
  api.getGraphLayout.mockReset().mockResolvedValue({ revision: '7', nodes: original });
  api.saveGraphLayout
    .mockReset()
    .mockResolvedValueOnce({ revision: '8', nodes: tidy })
    .mockResolvedValueOnce({ revision: '9', nodes: original });
  const view = await renderWithProviders(
    <PeriodGraph
      period={period}
      selectedID="second"
      onSelect={() => true}
      onConnect={vi.fn()}
      onRemove={vi.fn()}
    />,
    { station: 'admin', role: 'admin' },
  );
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
  await screen.findByRole('button', { name: /First · \(192, 213\)/ });
  return view;
}
async function action(view: Awaited<ReturnType<typeof setup>>, name: string) {
  await view.user.click(await screen.findByRole('button', { name }));
}
it('previews without writes, saves just positions and can undo back to exact prior positions', async () => {
  const view = await setup();
  await action(view, 'Preview tidy layout');
  expect(screen.getByRole('button', { name: /Second · \(248, 80\)/ })).toBeVisible();
  await action(view, 'Cancel layout');
  expect(screen.getByRole('button', { name: /First · \(192, 213\)/ })).toBeVisible();
  expect(api.saveGraphLayout).not.toHaveBeenCalled();
  await action(view, 'Preview tidy layout');
  await action(view, 'Save layout');
  await action(view, 'Undo layout change');
  await waitFor(() => expect(api.saveGraphLayout).toHaveBeenCalledTimes(2));
  expect(api.saveGraphLayout.mock.calls.map(([id, body]) => [id, body])).toEqual([
    [period.id, { expected_revision: '7', nodes: tidy }],
    [period.id, { expected_revision: '8', nodes: original }],
  ]);
  await screen.findByRole('button', { name: /First · \(192, 213\)/ });
  expect(screen.queryByRole('button', { name: 'Undo layout change' })).toBeNull();
});
it('withdraws a stale preview and a stale undo after another tab saves', async () => {
  const view = await setup();
  await action(view, 'Preview tidy layout');
  view.queryClient.setQueryData(layoutKey(period.id), { revision: '8', nodes: tidy });
  await screen.findByRole('button', { name: 'Refresh map' });
  expect(screen.queryByRole('button', { name: 'Save layout' })).toBeNull();
  expect(api.saveGraphLayout).not.toHaveBeenCalled();
  await action(view, 'Refresh map');
  await screen.findByRole('button', { name: /First · \(192, 213\)/ });
  await action(view, 'Preview tidy layout');
  await action(view, 'Save layout');
  await screen.findByRole('button', { name: 'Undo layout change' });
  view.queryClient.setQueryData(layoutKey(period.id), { revision: '9', nodes: original });
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Undo layout change' })).toBeNull(),
  );
  expect(api.saveGraphLayout).toHaveBeenCalledTimes(1);
});
it('checks the same layout operation if a response is lost', async () => {
  const view = await setup();
  api.saveGraphLayout
    .mockReset()
    .mockRejectedValueOnce(new ApiError('network_error', 'interrupted', 0))
    .mockResolvedValueOnce({ revision: '8', nodes: tidy });
  await action(view, 'Preview tidy layout');
  await action(view, 'Save layout');
  await action(view, 'Retry saving layout');
  await screen.findByRole('button', { name: 'Undo layout change' });
  expect(api.saveGraphLayout.mock.calls).toHaveLength(2);
  expect(api.saveGraphLayout.mock.calls[1]).toEqual(api.saveGraphLayout.mock.calls[0]);
});
