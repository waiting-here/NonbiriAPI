import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { installJsonFetchFixtures, renderWithProviders } from '../../../../test/unit/support';
import { CompanionPage } from './CompanionPage';
import type { CompanionHome, Match } from './api';

const base = '/api/games/bidding/companion';
const context = {
  accepting: true,
  wallets: { balance: '0', gameBalance: '0' },
  config: { available: true, enabled: true, modes: {} },
};
function activeMatch(id: string): Match {
  return {
    id,
    game: 'bidding',
    mode: 'standard',
    status: 'active',
    program: 'official',
    version: 0,
    difficulty: 1,
    seat: 0,
    created_at: 11,
    ended_at: 0,
    winner: null,
    scores: [0, 0],
    reason: '',
    phase: 'bid',
    round: 1,
    ai_state: 'thinking',
    decision_id: 'move-1',
    space: { kind: 'enumerated', examples: [] },
    view: {},
  };
}
async function lobby(active: Match | null = null) {
  const state: CompanionHome = {
    active,
    latest: null,
    preferences: { memory: 'none', contribute: true },
  };
  const home = { method: 'GET', path: base, body: state, status: 200 };
  const prefs = {
    method: 'PATCH',
    path: base + '/preferences',
    body: state.preferences,
    status: 200,
  };
  const start = {
    method: 'POST',
    path: base + '/matches',
    body: { error: { code: 'refresh_required' } },
    status: 409,
  };
  const fetchMock = installJsonFetchFixtures([
    home,
    prefs,
    start,
    {
      method: 'GET',
      path: base + '/programs',
      body: {
        enabled: true,
        upload_available: false,
        programs: [],
        official: { name: 'official', version: 0, difficulties: [1] },
      },
    },
    { method: 'POST', path: base + '/matches/current/abandon', body: {} },
  ]);
  const { user, queryClient } = await renderWithProviders(
    <CompanionPage game="bidding" context={context} />,
    { station: 'user', role: 'user' },
  );
  queryClient.setQueryData(['user', 'session'], {
    user: { id: '1', username: 'player', effective_level: 1 },
  });
  await screen.findByText('Memory and sharing');
  const writes = () =>
    fetchMock.mock.calls
      .filter(([, init]) => init?.method !== 'GET')
      .map(([path, init]) => [path, init.method, JSON.parse(init.body)]);
  return { user, queryClient, state, home, prefs, writes };
}
const memory = () => screen.getByRole('combobox', { name: 'Personal match memory' });
const sharing = () =>
  screen.getByRole('switch', { name: 'Share de-identified matches with official AI' });
const play = () => screen.getByRole('button', { name: 'Start free match' });

it('closes the old abandon prompt when another tab starts a different match', async () => {
  const { state, queryClient, user, writes } = await lobby(activeMatch('old'));
  const abandon = () => screen.getByRole('button', { name: 'Abandon match' });
  await user.click(abandon());
  expect(await screen.findByRole('alertdialog')).toBeVisible();
  state.active = activeMatch('current');
  await act(async () => {
    await queryClient.refetchQueries({
      queryKey: ['user', 'games', 'bidding', 'companion', ''],
      exact: true,
    });
  });
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(writes()).toEqual([]);
  await user.click(abandon());
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Abandon match' }),
  );
  await waitFor(() => expect(writes()).toEqual([[base + '/matches/current/abandon', 'POST', {}]]));
});

it('keeps an opt-out made elsewhere when editing memory, and a memory change when toggling sharing', async () => {
  const { state, user, writes } = await lobby();
  await user.click(screen.getByText('Memory and sharing'));
  expect(sharing()).toBeChecked();
  state.preferences = { memory: 'opponent', contribute: false };
  await user.selectOptions(memory(), 'opponent');
  await waitFor(() => expect(sharing()).not.toBeChecked());
  expect(memory()).toHaveValue('opponent');
  state.preferences = { memory: 'shared', contribute: true };
  await user.click(
    screen.getByText('Share de-identified matches with official AI', { selector: 'strong' }),
  );
  await waitFor(() => expect(memory()).toHaveValue('shared'));
  expect(sharing()).toBeChecked();
  expect(writes()).toEqual([
    [base + '/preferences', 'PATCH', { expected_memory: 'none', memory: 'opponent' }],
    [base + '/preferences', 'PATCH', { expected_contribute: false, contribute: true }],
  ]);
});

it('checks the choices on screen at start and offers the updated setup without replaying a stale start', async () => {
  const { state, user, writes } = await lobby();
  state.preferences = { memory: 'shared', contribute: false };
  await user.click(play());
  expect(await screen.findByText(/memory or sharing changed/i)).toBeVisible();
  await user.click(screen.getByText('Memory and sharing'));
  expect(memory()).toHaveValue('shared');
  expect(sharing()).not.toBeChecked();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(writes()).toEqual([
    [
      base + '/matches',
      'POST',
      {
        mode: 'standard',
        program: 'official',
        difficulty: 1,
        constraints: {},
        expected_preferences: { memory: 'none', contribute: true },
      },
    ],
  ]);
  await user.click(play());
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(writes()[1][2].expected_preferences).toEqual(state.preferences);
});

it.each([200, 503])(
  'only re-reads choices when PATCH returns %i and the follow-up read fails',
  async (status) => {
    const { home, state, prefs, user, writes } = await lobby();
    await user.click(screen.getByText('Memory and sharing'));
    prefs.status = status;
    home.status = 503;
    await user.selectOptions(memory(), 'shared');
    const retry = await screen.findByRole('button', { name: /reload match and settings/i });
    expect(play()).toBeDisabled();
    expect(memory()).toBeDisabled();
    expect(sharing()).toBeDisabled();
    home.status = 200;
    state.preferences = { memory: 'shared', contribute: false };
    await user.click(retry);
    await waitFor(() => expect(play()).toBeEnabled());
    expect(memory()).toHaveValue('shared');
    expect(sharing()).not.toBeChecked();
    expect(writes()).toEqual([
      [base + '/preferences', 'PATCH', { expected_memory: 'none', memory: 'shared' }],
    ]);
  },
);
