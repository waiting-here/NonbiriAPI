import { ApiError } from '@shared/query/http';
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { PeriodManager } from './PeriodEditor';

const api = vi.hoisted(() => ({
  listPeriods: vi.fn(),
  getPeriod: vi.fn(),
  getNode: vi.fn(),
  validatePeriod: vi.fn(),
  savePeriod: vi.fn(),
  saveNode: vi.fn(),
  getGraphLayout: vi.fn(),
  saveGraphLayout: vi.fn(),
  changePeriodState: vi.fn(),
  getVersion: vi.fn(),
  getLevel: vi.fn(async () => ({ id: 'ffl_first', title: 'First', description: '' })),
  listLevels: vi.fn(),
  listVersions: vi.fn(),
}));
vi.mock('./api', () => ({ ...api }));
vi.mock('@shared/components/AsyncLeaveDialog', () => ({ AsyncLeaveDialog: () => null }));
vi.mock('./playtestApi', () => ({ currentPlaytest: async () => null }));

const period = {
  id: 'ffp_period',
  title: 'Autumn',
  description: 'Description',
  state: 'draft' as const,
  visible: false,
  paused: false,
  past_public: true,
  starts_at: Date.parse('2030-10-01T00:00:00Z') / 1000,
  ends_at: Date.parse('2030-11-01T00:00:00Z') / 1000,
  revision: '1',
  leaderboard_final: false,
  nodes: [
    {
      id: 'ffn_one',
      period_id: 'ffp_period',
      title: 'First node',
      description: '',
      map_x: 200,
      map_y: 200,
      order: 0,
      revision: '1',
      version_id: 'ffv_one',
      content_hash: 'ab'.repeat(32),
      hidden: false,
    },
  ],
};

const firstNode = () => ({
  ...period.nodes[0],
  condition: {},
  amounts: {
    unlock_cost: '0',
    ticket_price: '0',
    first_clear_reward: '0',
    star_rewards: ['0', '0', '0'],
  },
});

describe('Fat Fish period editor', () => {
  beforeEach(() => {
    api.listPeriods.mockResolvedValue({ items: [period], page: 1, page_size: 20, has_more: false });
    api.getPeriod.mockResolvedValue(period);
    api.getNode.mockResolvedValue(firstNode());
    api.validatePeriod.mockResolvedValue({
      publishable: false,
      reachable: ['ffn_one'],
      unreachable: [],
      missing_playtests: ['ffv_one'],
    });
    api.changePeriodState.mockReset();
    api.getGraphLayout.mockResolvedValue({
      revision: '0',
      nodes: [{ node_id: 'ffn_one', map_x: 200, map_y: 200 }],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/time-context'))
          return new Response(JSON.stringify({ mode: 'site', offset_minutes: 0 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        throw new Error(`Unexpected fetch: ${String(input)}`);
      }),
    );
  });
  it('starts a clean independent draft when adding after a gated node', async () => {
    const gated = { ...period.nodes[0], condition: { total_stars: 2 } };
    api.getPeriod.mockResolvedValue({ ...period, nodes: [gated] });
    api.getNode.mockResolvedValue(gated);
    api.listLevels.mockResolvedValue({ items: [], has_more: false });
    api.getVersion.mockResolvedValue({
      id: 'ffv_one',
      level_id: 'ffl_first',
      content_hash: 'ab'.repeat(32),
    });
    api.listVersions.mockResolvedValue({ items: [], has_more: false });
    const view = await renderWithProviders(<PeriodManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(await screen.findByRole('button', { name: /Autumn · draft/ }));
    await view.user.click(await screen.findByRole('button', { name: /1\. First node/ }));
    await screen.findByRole('heading', { name: 'Edit node' });
    const expression = () => view.container.querySelector('.fatfish-condition select');
    await waitFor(() => expect(expression()).toHaveValue('total_stars'));
    await view.user.click(screen.getByRole('button', { name: 'Add node' }));
    await screen.findByRole('heading', { name: 'New node' });
    expect(expression()).toHaveValue('none');
  });

  it('gives one map response for a repeated link and restores the next picking prompt', async () => {
    const first = firstNode();
    const next = {
      ...first,
      id: 'ffn_two',
      title: 'Second node',
      map_x: 500,
      order: 1,
      condition: { passed: first.id },
    };
    api.getPeriod.mockResolvedValue({ ...period, nodes: [first, next] });
    api.getNode.mockResolvedValue(next);
    api.getGraphLayout.mockResolvedValue({
      revision: '0',
      nodes: [first, next].map((n) => ({ node_id: n.id, map_x: n.map_x, map_y: n.map_y })),
    });
    api.getVersion.mockResolvedValue({
      id: 'ffv_one',
      level_id: 'ffl_first',
      content_hash: 'ab'.repeat(32),
    });
    api.listLevels.mockResolvedValue({ items: [], has_more: false });
    api.listVersions.mockResolvedValue({ items: [], has_more: false });
    api.saveNode.mockClear();
    const view = await renderWithProviders(<PeriodManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(await screen.findByRole('button', { name: /Autumn · draft/ }));
    const target = await screen.findByRole('button', { name: /2\. Second node/ });
    await view.user.click(target);
    await screen.findByRole('heading', { name: 'Edit node' });
    const link = () => screen.getByRole('button', { name: 'Link stages' });
    const start = () => screen.getByRole('button', { name: /1\. First node/ });
    await view.user.click(link());
    await view.user.click(start());
    await view.user.click(target);
    const msg = 'That clear is already required.';
    const answer = await screen.findByText(msg);
    expect(answer.closest('.fatfish-node-map')).not.toBeNull();
    expect(answer).toHaveAttribute('role', 'status');
    expect(view.container.querySelectorAll('.ff-node-edges li')).toHaveLength(1);
    await view.user.click(link());
    expect(screen.queryByText(msg)).not.toBeInTheDocument();
    await view.user.click(start());
    expect(screen.getByText(/Choose a target.*First node/)).toBeVisible();
    expect(api.saveNode).not.toHaveBeenCalled();
  });

  it('previews missing playtest proof and refuses publish until the graph is valid', async () => {
    api.changePeriodState.mockResolvedValue({ ...period, state: 'open', revision: '2' });
    const view = await renderWithProviders(<PeriodManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(await screen.findByRole('button', { name: /Autumn · draft/ }));
    await view.user.click(await screen.findByRole('button', { name: 'Preview publishing checks' }));
    expect(await screen.findByText(/Missing one-star playtest.*First node/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Playtest “First node”/ })).toBeInTheDocument();
    expect(screen.queryByText(/ffv_one/)).toBeNull();
    await view.user.click(screen.getByRole('button', { name: 'Publish period' }));
    expect(api.changePeriodState).not.toHaveBeenCalled();
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Publish period' }),
    );
    expect(api.changePeriodState).not.toHaveBeenCalled();
    api.validatePeriod.mockResolvedValue({
      publishable: true,
      reachable: ['ffn_one'],
      unreachable: [],
      missing_playtests: [],
    });
    await view.user.click(screen.getByRole('button', { name: 'Publish period' }));
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Publish period' }),
    );
    await waitFor(() => expect(api.changePeriodState).toHaveBeenCalledTimes(1));
    expect(api.changePeriodState.mock.calls[0].slice(0, 3)).toEqual(['ffp_period', 'publish', '1']);
  });
  it('does not invent an unsaved date edit while the site time zone is unconfigured', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ mode: 'site', offset_minutes: null }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const view = await renderWithProviders(<PeriodManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await screen.findByText(/site.*time zone is not configured/);
    expect(screen.queryByText('Unsaved changes.')).not.toBeInTheDocument();
    await view.user.click(await screen.findByRole('button', { name: /Autumn · draft/ }));
    await screen.findByDisplayValue('Autumn');
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });
  it('replays the original publish action without a second dry run when confirmation was lost', async () => {
    api.changePeriodState
      .mockRejectedValueOnce(new ApiError('network_error', 'connection lost', 0))
      .mockResolvedValueOnce({ ...period, state: 'open', revision: '2' });
    api.validatePeriod.mockReset().mockResolvedValue({
      publishable: true,
      reachable: ['ffn_one'],
      unreachable: [],
      missing_playtests: [],
    });
    const view = await renderWithProviders(<PeriodManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(await screen.findByRole('button', { name: /Autumn · draft/ }));
    await view.user.click(await screen.findByRole('button', { name: 'Publish period' }));
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Publish period' }),
    );
    await view.user.click(await screen.findByRole('button', { name: 'Check original request' }));
    await screen.findByRole('button', { name: 'Close period' });
    expect(api.changePeriodState.mock.calls).toHaveLength(2);
    expect(api.changePeriodState.mock.calls[0]).toEqual(api.changePeriodState.mock.calls[1]);
    expect(api.validatePeriod).toHaveBeenCalledTimes(1);
  });
});
