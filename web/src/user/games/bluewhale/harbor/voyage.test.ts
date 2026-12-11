import { afterEach, expect, it, vi } from 'vitest';
import {
  harborState,
  VoyageRequests,
  type Voyage,
  type HarborState,
  type HarborHost,
} from '../platform';
import { challengePanel, reward, unlocked } from './challenge';
const request = vi.hoisted(() => vi.fn());
vi.mock('../../common/request', () => ({
  gameRequest: request,
  createIdempotencyKey: () => crypto.randomUUID(),
}));
afterEach(() => {
  request.mockReset();
  sessionStorage.clear();
});
const sailing: Voyage = {
  id: 'harbor-test',
  mode: 'voyage',
  challenge: 2,
  seed: 5,
  score: 0,
  segment: 0,
  first_clear: false,
  first_clear_reward: '1000',
  endless_first_clear_reward: '200',
  reward: '0',
  payment: { game: '0', general: '1' },
  status: 'playing',
};
const state: HarborState = {
  current: sailing,
  sealed: [],
  progress: { clears: { voyage: [0, 1], express: [0] }, badges: [] },
};
const standard = {
  ...sailing,
  segment: 1,
  mode: 'endless' as const,
  standard: { first_clear: true, reward: '1000', score: 700, elapsed_centis: 65232 },
};
const final = { ...standard, status: 'returned' as const, first_clear: true, reward: '200' };
const voyage = { width: 720, height: 580, commands: 'AA==', retired: false };
const dive = { width: 900, height: 520, commands: 'Bg==', retired: true };
it('keeps each reward independent and maps the four prices at A0, A1, A4 and A8', () => {
  const requests = new VoyageRequests('test');
  requests.reconcile(state);
  const host = {
    requests,
    config: {
      voyage_first_clear_reward: '5000',
      voyage_first_clear_reward_a1: '1000',
      voyage_first_clear_reward_a4: '3000',
      voyage_first_clear_reward_a8: '5000',
      endless_first_clear_reward: '1000',
      endless_first_clear_reward_a1: '200',
      endless_first_clear_reward_a4: '600',
      endless_first_clear_reward_a8: '1000',
    },
  } as HarborHost;
  expect(unlocked('express', state.progress)).toBe(1);
  expect(unlocked('voyage', state.progress)).toBe(2);
  expect(unlocked('endless', state.progress)).toBe(2);
  expect([0, 1, 3, 4, 7, 8, 10].map((i) => reward('endless', i, host))).toEqual(
    ['1000', '200', '200', '600', '600', '1000', '1000'].map((n) => n + ' 通用积分'),
  );
  const sheet = document.createElement('div');
  sheet.innerHTML = challengePanel('voyage', 1, host);
  expect(sheet.querySelector('[data-level="1"]')?.textContent).toContain(
    '首通 已领取深潜 200 通用积分',
  );
  expect(sheet.querySelectorAll('button:enabled')).toHaveLength(3);
  expect(sheet.querySelectorAll('button:disabled')).toHaveLength(8);
});
it('survives a lost standard checkpoint response and retries only the remaining dive with its own bytes', async () => {
  const client = new VoyageRequests('test');
  client.reconcile(state);
  request.mockRejectedValueOnce(Error('offline')).mockRejectedValueOnce(Error('offline'));
  await expect(client.submit(sailing, 'checkpoint', voyage)).rejects.toThrow();
  request
    .mockResolvedValueOnce({ data: standard })
    .mockRejectedValueOnce(Error('offline'))
    .mockRejectedValueOnce(Error('offline'));
  await expect(client.submit(sailing, 'finish', dive, voyage)).rejects.toThrow();
  const restored = new VoyageRequests('test');
  restored.reconcile({ ...state, current: standard });
  const op = restored.pending;
  expect(op?.action).toBe('finish');
  if (!op || op.action !== 'finish') throw Error();
  request.mockResolvedValueOnce({ data: final });
  expect((await restored.retry(op)).standard?.reward).toBe('1000');
  expect(restored.pending).toBeNull();
  expect(request.mock.calls.map(([path]) => path.split('?')[0].split('/').pop())).toEqual([
    'checkpoint',
    'state',
    'checkpoint',
    'finish',
    'state',
    'finish',
  ]);
  expect(request.mock.calls[2][0]).toMatch(/checkpoint[?]segment=0$/);
  expect(request.mock.calls[5][0]).toMatch(/finish[?]segment=1$/);
  expect(request.mock.calls[2][1].json).toEqual(voyage);
  expect(request.mock.calls[5][1]).toEqual(request.mock.calls[3][1]);
  expect(request.mock.calls[5][1].json).toEqual(dive);
});
it('resolves a lost seal acknowledgement from the matching slot without another write', async () => {
  const client = new VoyageRequests('test');
  const other = {
    ...sailing,
    id: 'express-slot',
    status: 'sealed' as const,
    mode: 'express' as const,
  };
  client.reconcile({ ...state, sealed: [other] });
  const saved = { ...sailing, status: 'sealed' as const };
  request
    .mockRejectedValueOnce(Error('lost'))
    .mockResolvedValueOnce({ data: { ...state, current: null, sealed: [other, saved] } });
  expect(await client.submit(sailing, 'seal', voyage)).toEqual(saved);
  expect(client.pending).toBeNull();
  expect(client.state.sealed).toHaveLength(2);
  request.mockResolvedValueOnce({ data: { ...sailing, segment: 1 } });
  await client.submit(saved, 'resume');
  expect(client.state.sealed).toEqual([other]);
  expect(client.latest?.segment).toBe(1);
});

it('keeps the offline finish after the server confirms a lost checkpoint response', async () => {
  const client = new VoyageRequests('test');
  client.reconcile(state);
  request
    .mockRejectedValueOnce(Error('lost'))
    .mockResolvedValueOnce({ data: { ...state, current: standard } });
  await expect(client.submit(sailing, 'finish', dive, voyage)).rejects.toThrow('lost');
  const restored = new VoyageRequests('test');
  const op = restored.pending;
  if (!op || op.action !== 'finish') throw Error();
  expect(op.checkpoint).toBeUndefined();
  request.mockResolvedValueOnce({ data: final });
  expect(await restored.retry(op)).toEqual(final);
  expect(request.mock.calls[2][0]).toMatch(/finish[?]segment=1$/);
  expect(request.mock.calls[2][1].json).toEqual(dive);
  expect(request.mock.calls).toHaveLength(3);
});
it('does not present a different live segment as a successful seal', async () => {
  const client = new VoyageRequests('test');
  client.reconcile(state);
  const resumed = { ...sailing, segment: 1 };
  request
    .mockRejectedValueOnce(Error('stale'))
    .mockResolvedValueOnce({ data: { ...state, current: resumed } });
  await expect(client.submit(sailing, 'seal', voyage)).rejects.toMatchObject({
    name: 'VoyageChanged',
  });
  expect(client.pending).toBeNull();
  expect(client.latest).toEqual(resumed);
});

it('records a quick dive finish before a slow standard clear returns', async () => {
  const client = new VoyageRequests('test');
  client.reconcile(state);
  let respond!: (result: { data: Voyage }) => void;
  request
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          respond = resolve;
        }),
    )
    .mockResolvedValueOnce({ data: final });
  const flight = client.submit(sailing, 'checkpoint', voyage);
  const ending = client.submit(sailing, 'finish', dive, voyage, flight);
  const reloaded = new VoyageRequests('test');
  expect(reloaded.pending).toMatchObject({
    action: 'finish',
    body: dive,
    checkpoint: voyage,
    segment: 1,
  });
  expect(request).toHaveBeenCalledTimes(1);
  respond({ data: standard });
  expect(await ending).toEqual(final);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][0]).toMatch(/finish[?]segment=1$/);
  expect(new VoyageRequests('test').pending).toBeNull();
});

it('loads the normal harbor when a saved refund hint is malformed or oversized', async () => {
  const active = { ...sailing, challenge: 4 };
  const payload = { ...state, current: active };
  request.mockResolvedValue({ data: payload });
  for (const id of [
    'x'.repeat(9000),
    'bw_' + String.fromCharCode(0xd800) + 'A'.repeat(21),
    { invalid: true },
  ]) {
    sessionStorage.setItem('nb.bluewhale.request.test', JSON.stringify({ action: 'resume', id }));
    sessionStorage.setItem('nb.bluewhale.voyage', JSON.stringify({ id }));
    expect(new VoyageRequests('test').recoveryID()).toBeUndefined();
    expect(await harborState(undefined, typeof id === 'string' ? id : undefined)).toEqual(payload);
    expect(request.mock.lastCall?.[0]).toBe('/api/games/bluewhale/state');
  }
});

it.each(['returned', 'cancelled'] as const)(
  'recovers a %s closure without displacing a different voyage',
  async (status) => {
    const active = { ...sailing, id: 'active', challenge: 4 };
    const refund = {
      ...sailing,
      id: 'bw_' + 'A'.repeat(22),
      segment: 4,
      status,
      closure_reason: 'rules_changed',
    };
    const op = { id: refund.id, action: 'resume' as const, key: 'retained', segment: 2, body: {} };
    sessionStorage.setItem('nb.bluewhale.request.test', JSON.stringify(op));
    const client = new VoyageRequests('test');
    expect(client.recoveryID()).toBe(refund.id);
    request
      .mockRejectedValueOnce(Error('lost'))
      .mockResolvedValueOnce({ data: { ...state, current: active, pending_closure: refund } });
    expect(await client.retry(op)).toEqual(refund);
    expect(request.mock.calls[1][0]).toBe('/api/games/bluewhale/state?pending_id=' + refund.id);
    expect(client.latest).toEqual(active);
    expect(client.pending).toBeNull();

    request.mockResolvedValueOnce({ data: refund });
    expect(await client.submit(refund, 'finish', {})).toEqual(refund);
    expect(client.latest).toEqual(active);
    expect(client.state.pending_closure).toEqual(refund);
  },
);

it('uses the original start key if a different voyage is active when the tab returns', async () => {
  sessionStorage.setItem(
    'nb.bluewhale.request.test',
    JSON.stringify({ action: 'start', key: 'original-start-key', mode: 'express', challenge: 6 }),
  );
  const client = new VoyageRequests('test');
  client.reconcile(state);
  const refund = {
    ...sailing,
    id: 'old-start',
    status: 'cancelled',
    closure_reason: 'rules_changed',
  };
  request.mockResolvedValueOnce({ data: refund });
  expect(await client.start('voyage', 4)).toEqual(refund);
  expect(request.mock.calls[0][1]).toMatchObject({
    idempotencyKey: 'original-start-key',
    json: { mode: 'express', challenge: 6 },
  });
  expect(client.latest).toEqual(sailing);
  expect(client.pending).toBeNull();
});

it('keeps a new request when an older ticket returns after the new operation was sent', async () => {
  const client = new VoyageRequests('test');
  const old = {
    ...standard,
    id: 'old-voyage',
    status: 'returned' as const,
    closure_reason: 'rules_changed',
  };
  const active = { ...sailing, id: 'new-voyage' };
  client.reconcile({ ...state, current: active });
  let reply!: (value: { data: Voyage }) => void;
  let finish!: (value: { data: Voyage }) => void;
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      reply = resolve;
    }),
  );
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const late = client.submit(old, 'resume');
  const next = client.submit(active, 'finish');
  reply({ data: old });
  await late;
  expect(client.latest).toEqual(active);
  expect(new VoyageRequests('test').pending).toMatchObject({ id: active.id, action: 'finish' });
  finish({ data: { ...active, status: 'returned' } });
  await next;
  expect(client.pending).toBeNull();
});
