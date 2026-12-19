import { act, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { installJsonFetchFixtures, renderWithProviders } from '../../../../test/unit/support';
import type { CompanionGame, CompanionPrograms } from '@shared/companion';
import { CompanionPage } from './CompanionPage';
import { CompanionsPage } from '../../../admin/pages/CompanionsPage';

vi.mock('./LikesBoard', () => ({ LikesBoard: () => null }));
vi.mock('../gwent/GwentGame', () => ({ GwentGame: () => null }));

const games = [
  ['bidding', 'Bidding Duel'],
  ['likes', 'Turn-based battle'],
  ['gwent', 'AI Gwent'],
] as const;
const stale: CompanionPrograms = {
  enabled: true,
  upload_available: true,
  upload_global_enabled: true,
  upload_game_enabled: true,
  official: {
    name: 'official',
    version: 0,
    difficulties: [1],
    versions: [{ version: 1, status: 'ready', created_at: 11 }],
  },
  programs: [
    {
      name: 'Old private opponent',
      version: 1,
      versions: [{ version: 1, status: 'ready', created_at: 10 }],
    },
  ],
};
const home = { active: null, latest: null, preferences: { memory: 'none', contribute: false } };
const context = {
  accepting: true,
  wallets: { balance: '0', gameBalance: '0' },
  config: { available: true, enabled: true, modes: {} },
};

it.each(games)(
  'offers only the built-in opponent in %s even with stale upload metadata',
  async (game: CompanionGame) => {
    const base = '/api/games/' + game + '/companion';
    installJsonFetchFixtures([
      { method: 'GET', path: base, body: home },
      { method: 'GET', path: base + '/programs', body: stale },
    ]);
    const view = await renderWithProviders(<CompanionPage game={game} context={context} />, {
      station: 'user',
    });
    expect(await screen.findByRole('heading', { name: 'Official companion' })).toBeVisible();
    expect(screen.getByRole('slider', { name: 'Difficulty 1' })).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Opponent' })).toBeNull();
    expect(screen.queryByText('My private programs')).toBeNull();
    expect(view.container.querySelector('input[type=file],textarea,a[download]')).toBeNull();
    expect(view.container).not.toHaveTextContent(
      /Old private opponent|upload|compiler diagnostics/i,
    );
    expect(screen.getByText('Memory and sharing')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Companion history' })).toBeVisible();
  },
);

it('keeps both administrative upload gates and all program controls visibly disabled on every game', async () => {
  installJsonFetchFixtures(
    games.map(([game]) => ({
      method: 'GET',
      path: '/admin/api/games/' + game + '/companion',
      body: stale,
    })),
  );
  const { user, container } = await renderWithProviders(<CompanionsPage />, { station: 'admin' });
  for (const [, label] of games) {
    await user.click(screen.getByRole('tab', { name: label }));
    expect(
      await screen.findByRole('switch', { name: 'Allow new companion matches' }),
    ).toBeChecked();
    for (const name of ['Site-wide program uploads', 'Program uploads for this game']) {
      const toggle = screen.getByRole('switch', { name });
      expect(toggle).toBeDisabled();
      expect(toggle).not.toBeChecked();
    }
    expect(
      screen.getByText(
        'Only built-in AI companions are available. Uploading and switching programs is disabled.',
      ),
    ).toBeVisible();
    expect(container.querySelector('input[type=file]')).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Source code' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Official program version' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Activate version' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Upload and compile' })).toBeDisabled();
    expect(container).not.toHaveTextContent('Old private opponent');
  }
});

async function manageBidding() {
  const base = '/admin/api/games/bidding/companion';
  const current = { method: 'GET', path: base, body: stale, status: 200 };
  const response = {
    method: 'POST',
    path: base + '/settings',
    body: { ...stale, enabled: false },
    status: 200,
  };
  const fetchMock = installJsonFetchFixtures([current, response]);
  const { user, queryClient } = await renderWithProviders(<CompanionsPage />, {
    station: 'admin',
    role: 'admin',
  });
  queryClient.setQueryData(['admin', 'session'], { admin: { username: 'owner' } });
  const name = 'Allow new companion matches';
  const toggle = await screen.findByRole('switch', { name });
  const save = () => user.click(screen.getByText(name));
  const methods = () =>
    fetchMock.mock.calls
      .filter(([path]) => String(path).startsWith(base))
      .map(([, init]) => init.method);
  return { user, save, toggle, current, response, methods, queryClient, fetchMock };
}

it('uses the companion settings returned by a confirmed save without a second read', async () => {
  const { current, methods, toggle, save } = await manageBidding();
  current.status = 503;
  await save();
  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(toggle).toBeEnabled();
  expect(methods()).toEqual(['GET', 'POST']);
  expect(screen.getByText('Saved.')).toBeVisible();
});

it('rechecks an uncertain companion setting without resending the toggle', async () => {
  const { user, current, response, methods, toggle, save } = await manageBidding();
  current.status = 503;
  response.status = 503;
  await save();
  const retry = await screen.findByRole('button', { name: 'Reload companion settings' });
  expect(toggle).toBeDisabled();
  current.status = 200;
  current.body = { ...stale, enabled: false };
  await user.click(retry);
  await waitFor(() => expect(toggle).toBeEnabled());
  expect(toggle).not.toBeChecked();
  expect(methods()).toEqual(['GET', 'POST', 'GET', 'GET']);
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

it('displays a different current companion setting on replay without announcing the old value as saved', async () => {
  const { response, methods, toggle, save } = await manageBidding();
  response.body = stale;
  await save();
  expect(await screen.findByText(/current setting differs/i)).toBeVisible();
  expect(toggle).toBeChecked();
  expect(toggle).toBeEnabled();
  expect(methods()).toEqual(['GET', 'POST']);
  expect(screen.queryByText('Saved.')).toBeNull();
});

it('keeps a slow earlier read from replacing the new companion setting', async () => {
  const { toggle, save, queryClient, fetchMock, methods } = await manageBidding();
  let finish!: (response: Response) => void;
  const slow = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  fetchMock.mockReturnValueOnce(slow);
  const key = ['admin', 'games', 'bidding', 'companion', ''];
  const read = queryClient.refetchQueries({ queryKey: key, exact: true });
  await waitFor(() => expect(methods()).toEqual(['GET', 'GET']));
  await save();
  await waitFor(() => expect(toggle).not.toBeChecked());
  await act(async () => {
    finish(Response.json(stale));
    await read;
  });
  expect(toggle).not.toBeChecked();
  expect(queryClient.getQueryData<CompanionPrograms>(key)?.enabled).toBe(false);
  expect(methods()).toEqual(['GET', 'GET', 'POST']);
});
