import { screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { NodeEditor } from './NodeEditor';
import type { Amounts, Condition } from './api';

const api = vi.hoisted(() => ({
  getNode: vi.fn(),
  getVersion: vi.fn(),
  listLevels: vi.fn(),
  listVersions: vi.fn(),
  saveNode: vi.fn(),
}));
vi.mock('./api', () => ({ ...api }));

it('preserves a reachable self-reference and uses the returned revision for a subsequent edit', async () => {
  const amounts: Amounts = {
    unlock_cost: '0',
    ticket_price: '0',
    first_clear_reward: '0',
    star_rewards: ['0', '0', '0'],
  };
  const node = {
    id: 'ffn_one',
    period_id: 'ffp_one',
    title: 'First node',
    description: '',
    map_x: 200,
    map_y: 200,
    order: 0,
    revision: '1',
    version_id: 'ffv_one',
    hidden: false,
    condition: { any: [{}, { passed: 'ffn_one' }] } as Condition,
    amounts,
  };
  const period = {
    id: 'ffp_one',
    title: 'Period',
    description: '',
    state: 'draft' as const,
    visible: false,
    paused: false,
    past_public: false,
    starts_at: 1,
    ends_at: 2,
    revision: '1',
    leaderboard_final: false,
    nodes: [node],
  };
  api.getNode.mockResolvedValue(node);
  api.getVersion.mockResolvedValue({
    id: 'ffv_one',
    level_id: 'ffl_one',
    content_hash: 'a'.repeat(64),
  });
  api.listLevels.mockResolvedValue({
    items: [{ id: 'ffl_one', title: 'Level' }],
    page: 1,
    page_size: 20,
    has_more: false,
  });
  api.listVersions.mockResolvedValue({
    items: [{ id: 'ffv_one', content_hash: 'a'.repeat(64) }],
    page: 1,
    page_size: 20,
    has_more: false,
  });
  api.saveNode.mockImplementation(
    async (_periodID: string, _nodeID: string, input: { title: string }) => ({
      ...node,
      title: input.title,
      revision: String(api.saveNode.mock.calls.length + 1),
    }),
  );
  const view = await renderWithProviders(
    <NodeEditor period={period} nodeID={node.id} onDirty={() => {}} onSaved={() => {}} />,
    { station: 'admin', role: 'admin' },
  );
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
  await screen.findByRole('heading', { name: 'Edit node' });
  expect(screen.getByRole('option', { name: /First node.*this node/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save node' })).toBeEnabled();
  await view.user.clear(screen.getByLabelText('Title'));
  await view.user.type(screen.getByLabelText('Title'), 'First edit');
  await view.user.click(screen.getByRole('button', { name: 'Save node' }));
  await waitFor(() => expect(api.saveNode).toHaveBeenCalledTimes(1));
  await screen.findByDisplayValue('First edit');
  await view.user.clear(screen.getByLabelText('Title'));
  await view.user.type(screen.getByLabelText('Title'), 'Second edit');
  await view.user.click(screen.getByRole('button', { name: 'Save node' }));
  await waitFor(() => expect(api.saveNode).toHaveBeenCalledTimes(2));
  expect(api.saveNode.mock.calls[0][2].expected_revision).toBe('1');
  expect(api.saveNode.mock.calls[1][2].expected_revision).toBe('2');
});

const prices: Amounts = {
  unlock_cost: '0',
  ticket_price: '1',
  first_clear_reward: '0',
  star_rewards: ['0', '0', '0'],
};
const source = {
  id: 'ffn_base',
  period_id: 'ffp_work',
  title: 'Harbor',
  description: '',
  map_x: 96,
  map_y: 80,
  order: 0,
  revision: '3',
  version_id: 'ffv_old',
  hidden: false,
  condition: {},
  amounts: prices,
};
const season = {
  id: 'ffp_work',
  title: 'Summer',
  description: '',
  state: 'draft' as const,
  visible: false,
  paused: false,
  past_public: false,
  starts_at: 1,
  ends_at: 2,
  revision: '4',
  leaderboard_final: false,
  nodes: [source],
};
async function setup(edit: boolean, savedRevision?: string) {
  const level = { id: 'ffl_1', title: 'From level', description: 'Bring fish here' };
  const versions = [
    { id: 'ffv_next', version_number: '5', playtest_summary: { best_stars: 0 } },
    { id: 'ffv_verified', version_number: '4', playtest_summary: { best_stars: 2 } },
    { id: 'ffv_old', version_number: '3', playtest_summary: { best_stars: 1 } },
  ].map((item) => ({
    ...item,
    level_id: level.id,
    duration_seconds: 15,
    content_hash: 'ab'.repeat(32),
  }));
  api.getNode.mockResolvedValue(source);
  api.getVersion.mockImplementation(async (id: string) =>
    versions.find((version) => version.id === id),
  );
  api.listLevels.mockResolvedValue({ items: [level], has_more: false });
  api.listVersions.mockResolvedValue({ items: versions, has_more: false });
  api.saveNode
    .mockReset()
    .mockImplementation(async (_periodID: string, _nodeID: string, input: { title: string }) => ({
      ...source,
      ...input,
      revision: '5',
    }));
  const view = await renderWithProviders(
    <NodeEditor
      period={season}
      nodeID={edit ? source.id : null}
      savedRevision={savedRevision}
      onDirty={() => {}}
      onSaved={() => {}}
    />,
    { station: 'admin', role: 'admin' },
  );
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
  await screen.findByRole('heading', { name: edit ? 'Edit node' : 'New node' });
  return view;
}
it('selects a cleared version on demand and fills only empty fields at a free position', async () => {
  const view = await setup(false);
  expect(screen.getByRole('spinbutton', { name: 'Sort order' })).toHaveValue(1);
  expect(screen.getByLabelText('Map X')).toHaveValue(248);
  await view.user.type(screen.getByLabelText('Title'), 'Manual');
  await view.user.selectOptions(
    screen.getByLabelText('Level'),
    await screen.findByRole('option', { name: 'From level' }),
  );
  await view.user.selectOptions(
    screen.getByLabelText('Published version'),
    await screen.findByRole('option', { name: /Version 5 · 0★/ }),
  );
  expect(await screen.findByText(/Earn at least one star/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save node' })).toBeEnabled();
  await view.user.click(screen.getByRole('button', { name: /Use latest cleared/ }));
  await view.user.click(screen.getByRole('button', { name: /Fill blank fields/ }));
  expect(screen.getByLabelText('Title')).toHaveValue('Manual');
  expect(screen.getByLabelText('Description')).toHaveValue('Bring fish here');
  expect(screen.getByLabelText('Published version')).toHaveValue('ffv_verified');
  await view.user.clear(screen.getByLabelText('Map X'));
  expect(screen.getByRole('button', { name: 'Save node' })).toBeDisabled();
  await view.user.type(screen.getByLabelText('Map X'), '96');
  expect(screen.getByText(/occupies this spot/)).toBeVisible();
  await view.user.click(screen.getByRole('button', { name: 'Find a free spot' }));
  await view.user.clear(screen.getByLabelText('Unlock cost'));
  await view.user.type(screen.getByLabelText('Unlock cost'), '001.200');
  await view.user.click(screen.getByRole('button', { name: 'Save node' }));
  await waitFor(() => expect(api.saveNode).toHaveBeenCalledTimes(1));
  expect(api.saveNode.mock.calls[0][2]).toMatchObject({
    title: 'Manual',
    map_x: 248,
    map_y: 80,
    order: 1,
    version_id: 'ffv_verified',
    amounts: { unlock_cost: '1.2' },
  });
});
it('shows the last confirmation only for the clean revision that was saved here', async () => {
  const view = await setup(true, source.revision);
  expect(await screen.findByText('Saved “Harbor”')).toBeVisible();
  await view.user.type(screen.getByLabelText('Description'), 'A');
  expect(screen.queryByText('Saved “Harbor”')).not.toBeInTheDocument();
  await view.user.clear(screen.getByLabelText('Description'));
  expect(screen.getByText('Saved “Harbor”')).toBeVisible();
  view.queryClient.setQueryData(['fatfish', 'node', season.id, source.id], {
    ...source,
    revision: '4',
    title: 'New harbor',
  });
  await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('New harbor'));
  expect(screen.queryByText(/^Saved “/)).not.toBeInTheDocument();
});

it.each([{ passed: 'ffn_other' }, { stars: { node: 'ffn_other', min: 2 } }])(
  'does not substitute the first listed node for an unavailable prerequisite %o',
  async (condition) => {
    const view = await setup(true);
    view.queryClient.setQueryData(['fatfish', 'node', season.id, source.id], {
      ...source,
      revision: '4',
      condition: { any: [{}, condition] },
    });
    const choice = await screen.findByRole('combobox', { name: 'Node' });
    const save = screen.getByRole('button', { name: 'Save node' });
    expect(save).toBeDisabled();
    expect(choice).toHaveDisplayValue('Node unavailable');
    expect(choice).toHaveValue('ffn_other');
    expect(screen.getByRole('option', { name: 'Node unavailable' })).toBeDisabled();
    await view.user.selectOptions(choice, source.id);
    expect(choice).toHaveValue(source.id);
    expect(screen.getByRole('option', { name: /Harbor.*this node/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Node unavailable' })).not.toBeInTheDocument();
    expect(save).toBeEnabled();
    expect(api.saveNode).not.toHaveBeenCalled();
  },
);

it('retains the active draft after a background update, then merges individual rewards and uses the reviewed revision', async () => {
  const view = await setup(true);
  await view.user.type(screen.getByLabelText('Title'), ' local');
  await view.user.type(screen.getByLabelText('1★ reward'), '2');
  view.queryClient.setQueryData(['fatfish', 'node', season.id, source.id], {
    ...source,
    revision: '4',
    title: 'Remote',
    description: 'New hint',
    amounts: { ...prices, ticket_price: '3', star_rewards: ['1', '4', '7'] },
  });
  await screen.findByText(/changed elsewhere/);
  expect(screen.getByText('2★ reward · 4')).toBeVisible();
  expect(screen.getByLabelText('Title')).toHaveValue('Harbor local');
  expect(screen.getByRole('button', { name: 'Save node' })).toBeDisabled();
  await view.user.click(screen.getByRole('button', { name: 'Keep my changes and review' }));
  expect(screen.getByLabelText('Title')).toHaveValue('Harbor local');
  expect(screen.getByLabelText('Description')).toHaveValue('New hint');
  expect(screen.getByLabelText('Ticket price')).toHaveValue('3');
  await view.user.click(screen.getByRole('button', { name: 'Save node' }));
  await waitFor(() => expect(api.saveNode).toHaveBeenCalledTimes(1));
  expect(api.saveNode.mock.calls[0][2]).toMatchObject({
    expected_revision: '4',
    title: 'Harbor local',
    description: 'New hint',
    amounts: { ticket_price: '3', star_rewards: ['2', '4', '7'] },
  });
});
