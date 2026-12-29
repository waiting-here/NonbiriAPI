import { afterEach, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';

const key = ['user', 'session'] as const;

async function open() {
  vi.resetModules();
  const { gameAccount, GameAccountChanged } = await import('@shared/query/gameAccount');
  const { apiFetch } = await import('@shared/query/http');
  const { gameRequest, isConflict, isResponseUnknown } = await import('./request');
  const client = new QueryClient();
  gameAccount.connect(client);
  const change = (id: string) => client.setQueryData(key, { user: { id } });
  return {
    gameAccount,
    GameAccountChanged,
    change,
    client,
    apiFetch,
    gameRequest,
    isConflict,
    isResponseUnknown,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('does not pin a player just for a home reminder and discards a late reminder', async () => {
  const { change, gameAccount, gameRequest, GameAccountChanged } = await open();
  const path = '/api/games/whale-haven/availability';
  const players: (string | null)[] = [];
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    players.push(new Headers(init.headers).get('X-Expected-User-ID'));
    return Response.json({});
  });
  change('1');
  const reminder = gameRequest(path);
  change('2');
  await expect(reminder).rejects.toThrow(GameAccountChanged);
  expect(gameAccount.needsReload('2')).toBe(false);
  await gameRequest('/api/games');
  change('3');
  await gameRequest(path);
  expect(gameAccount.needsReload('3')).toBe(true);
  await expect(gameRequest('/api/games')).rejects.toThrow(GameAccountChanged);
  await expect(gameRequest(path, { method: 'POST' })).rejects.toThrow(GameAccountChanged);
  expect(players).toEqual(['1', '2', '3']);
});

it('binds both transports to the current player and leaves unrelated APIs alone', async () => {
  const { change, apiFetch, gameRequest, GameAccountChanged } = await open();
  const players: (string | null)[] = [];
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    players.push(new Headers(init.headers).get('X-Expected-User-ID'));
    return Response.json({});
  });
  await expect(gameRequest('/api/games')).rejects.toThrow(GameAccountChanged);
  change('9007199254740993');
  await gameRequest('/api/games');
  await apiFetch('/api/games/lake-notes/exchange', { method: 'POST', json: {} });
  await apiFetch('/api/games?info=1');
  await apiFetch('/api/games-extra');
  await apiFetch('/admin/api/games/config');
  await apiFetch('/api/me');
  expect(players).toEqual([
    '9007199254740993',
    '9007199254740993',
    '9007199254740993',
    null,
    null,
    null,
  ]);
});

it('rejects delayed success and pending callbacks once the session belongs to a different player', async () => {
  const { change, gameRequest, apiFetch, GameAccountChanged, gameAccount } = await open();
  change('1');
  const fetch = vi.fn(async () => Response.json({ balance: '3' }));
  vi.stubGlobal('fetch', fetch);
  const pending = [
    gameRequest('/api/games/steady-catch/sessions', { method: 'POST' }),
    apiFetch('/api/games/lake-notes/profile'),
  ];
  change('5');
  for (const p of pending) await expect(p).rejects.toThrow(GameAccountChanged);
  expect(gameAccount.needsReload('5')).toBe(true);
  await expect(gameRequest('/api/games/bluewhale/replay', { method: 'POST' })).rejects.toThrow(
    GameAccountChanged,
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('distinguishes a rule update from a different cookie and stops later automatic retries', async () => {
  const {
    change,
    client,
    gameAccount,
    gameRequest,
    apiFetch,
    GameAccountChanged,
    isConflict,
    isResponseUnknown,
  } = await open();
  change('1');
  const refresh = vi.spyOn(client, 'invalidateQueries');
  const notify = vi.fn();
  const unsubscribe = gameAccount.subscribe(notify);
  let code = 'refresh_required';
  const fetch = vi.fn(async () =>
    Response.json({ error: { code, message: 'Reload' } }, { status: 409 }),
  );
  vi.stubGlobal('fetch', fetch);
  expect(await gameRequest('/api/games/bluewhale').catch(isConflict)).toBe(true);
  expect(gameAccount.needsReload('1')).toBe(false);
  expect(refresh).not.toHaveBeenCalled();
  code = 'account_changed';
  const [a, b] = await Promise.all([
    gameRequest('/api/games/bluewhale').catch((e) => e),
    apiFetch('/api/games/lake-notes/profile').catch((e) => e),
  ]);
  expect(a).toBeInstanceOf(GameAccountChanged);
  expect(isConflict(a)).toBe(false);
  expect(isResponseUnknown(a)).toBe(true);
  expect(b).toBeInstanceOf(GameAccountChanged);
  expect(gameAccount.needsReload('1')).toBe(true);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledWith({ queryKey: key, exact: true });
  await expect(gameRequest('/api/games')).rejects.toThrow(GameAccountChanged);
  expect(fetch).toHaveBeenCalledTimes(3);
  unsubscribe();
});

it('only reports an explicit login denial from a game response in either transport', async () => {
  const { apiFetch, gameRequest, change } = await open();
  const { observeSessionChallenge } = await import('@shared/query/sessionChallenge');
  change('42');
  const denied = vi.fn();
  const remove = observeSessionChallenge(() => denied);
  let status = 401;
  let code: string | undefined;
  vi.stubGlobal('fetch', async () =>
    Response.json({ error: { code, message: 'Fixture' } }, { status }),
  );
  try {
    for (const call of [apiFetch, gameRequest]) {
      denied.mockClear();
      status = 401;
      code = undefined;
      await expect(call('/api/games/blackjack/state')).rejects.toMatchObject({ status });
      code = 'unauthorized';
      await expect(call('/api/games-extra')).rejects.toMatchObject({ status });
      status = 503;
      await expect(call('/api/games')).rejects.toMatchObject({ status });
      expect(denied).not.toHaveBeenCalled();
      status = 401;
      await expect(call('/api/games/blackjack/state')).rejects.toMatchObject({ status });
      await expect(call('/api/games?info=1')).rejects.toMatchObject({ status });
      expect(denied).toHaveBeenCalledTimes(2);
      expect(denied).toHaveBeenCalledWith('unauthorized');
    }
  } finally {
    remove();
  }
});
