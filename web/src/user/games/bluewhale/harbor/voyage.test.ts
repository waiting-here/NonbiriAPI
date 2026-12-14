import { ApiError } from '@shared/query/http';
import { afterEach, expect, it, vi } from 'vitest';
import {
  harborState,
  VoyageRequests,
  type Voyage,
  type HarborState,
  type HarborHost,
} from '../platform';
import {
  challengePanel,
  challengePageFor,
  challenges,
  districtOf,
  maxChallenge,
  reward,
  unlocked,
} from './challenge';
import { clockText, secondsLeft, tenthsLeft } from './content';
import { entryTerms, checkpointOptions } from './departure';
import { mailLabel } from './mail-art';
import { enemyDetails, enemyGuide } from './guide';
import { renderHonors } from './honors';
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
  progress: { clears: { voyage: [0, 1], express: [0] }, badges: [], claimed_badges: [] },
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
it('separates sealed rewards from a new challenge or changed pricing, including a saved dive', () => {
  const requests = new VoyageRequests('test');
  const saved = {
    ...sailing,
    challenge: 17,
    status: 'sealed' as const,
    first_clear_reward: '5000',
    endless_first_clear_reward: '1000',
  };
  requests.reconcile({ ...state, current: null, sealed: [saved] });
  const host = {
    requests,
    open: true,
    config: {
      price: '2.125',
      voyage_first_clear_reward_a17: '0',
      endless_first_clear_reward_a17: '0.001',
      voyage_first_clear_reward_a1: '123',
      endless_first_clear_reward_a1: '456',
    },
  } as HarborHost;
  const terms = entryTerms('voyage', 3, host, undefined, saved);
  expect(terms).toContain('标准航次 A17 可免费续玩');
  expect(terms).toContain('新开 A3 · 标准首通 123 通用积分 · 首次深潜达标 456 通用积分');
  const sheet = document.createElement('div');
  sheet.innerHTML = checkpointOptions(saved, 17, host);
  expect(sheet.firstElementChild?.textContent).toContain('标准航次 A17 · 免费续玩');
  expect(sheet.firstElementChild?.textContent).toContain(
    '本局已锁定 · 标准首通 5000 通用积分 · 首次深潜达标 1000 通用积分',
  );
  expect(sheet.lastElementChild?.textContent).toContain('新开标准航次 A17 · 门票 2.125 积分');
  expect(sheet.lastElementChild?.textContent).toContain(
    '标准首通 0 通用积分 · 首次深潜达标 0.001 通用积分',
  );
  const sealedDive = { ...saved, mode: 'endless' as const };
  sheet.innerHTML = checkpointOptions(sealedDive, 3, host);
  expect(sheet.firstElementChild?.textContent).toContain('无尽深潜 A17');
  expect(sheet.firstElementChild?.textContent).toContain('首次深潜达标 1000 通用积分');
  expect(sheet.firstElementChild?.textContent).not.toContain('标准首通');
  expect(sheet.lastElementChild?.textContent).toContain('新开标准航次 A3');
  expect(sheet.lastElementChild?.textContent).toContain('标准首通 123 通用积分');
  expect(entryTerms('voyage', 17, host, sealedDive)).not.toContain('标准首通');
  const closed = { ...host, open: false };
  expect(entryTerms('voyage', 3, closed, undefined, saved)).toContain(
    '存档奖励 · 标准首通 5000 通用积分',
  );
  sheet.innerHTML = checkpointOptions(saved, 3, closed);
  expect(sheet.querySelector('[data-action="discard-save"]')).toBeNull();
  requests.reconcile({
    ...state,
    current: null,
    sealed: [saved],
    progress: { clears: { voyage: [17] }, badges: [], claimed_badges: [] },
  });
  expect(checkpointOptions(saved, 17, host)).toContain(
    '标准首通 已领取 · 首次深潜达标 1000 通用积分',
  );
});
it('keeps each reward independent and maps all seven reward bands through A20', () => {
  const requests = new VoyageRequests('test');
  requests.reconcile(state);
  const host = {
    requests,
    config: {
      voyage_first_clear_reward: '5000',
      voyage_first_clear_reward_a1: '1000',
      voyage_first_clear_reward_a4: '3000',
      voyage_first_clear_reward_a8: '5000',
      voyage_first_clear_reward_a11: '5111',
      voyage_first_clear_reward_a14: '5114',
      voyage_first_clear_reward_a17: '5117',
      endless_first_clear_reward: '1000',
      endless_first_clear_reward_a1: '200',
      endless_first_clear_reward_a4: '600',
      endless_first_clear_reward_a8: '1000',
      endless_first_clear_reward_a11: '0',
      endless_first_clear_reward_a14: '0.001',
      endless_first_clear_reward_a17: '1017',
    },
  } as HarborHost;
  expect(unlocked('express', state.progress)).toBe(1);
  expect(unlocked('voyage', state.progress)).toBe(2);
  expect(unlocked('endless', state.progress)).toBe(2);
  expect(
    [0, 1, 3, 4, 7, 8, 10, 11, 13, 14, 16, 17, 20].map((i) => reward('endless', i, host)),
  ).toEqual(
    [
      '1000',
      '200',
      '200',
      '600',
      '600',
      '1000',
      '1000',
      '0',
      '0',
      '0.001',
      '0.001',
      '1017',
      '1017',
    ].map((n) => n + ' 通用积分'),
  );
  const sheet = document.createElement('div');
  sheet.innerHTML = challengePanel('voyage', 1, host);
  expect(sheet.querySelector('[data-level="1"]')?.textContent).toContain(
    '首通 已领取深潜 200 通用积分',
  );

  expect(sheet.querySelectorAll('[data-level]:enabled')).toHaveLength(3);
  expect(sheet.querySelectorAll('[data-level]:disabled')).toHaveLength(3);
  expect(challenges).toHaveLength(maxChallenge + 1);
  const ranges = [
    [0, 1, 2, 3, 4, 5],
    [6, 7, 8, 9, 10],
    [11, 12, 13, 14, 15],
    [16, 17, 18, 19, 20],
  ];
  for (const [page, levels] of ranges.entries()) {
    sheet.innerHTML = challengePanel('voyage', 1, host, page, true);
    expect(sheet.querySelectorAll('[data-challenge-page]')).toHaveLength(4);
    expect(
      Array.from(sheet.querySelectorAll('[data-level]'), (el) =>
        Number(el.getAttribute('data-level')),
      ),
    ).toEqual(levels);
    for (const level of levels) {
      expect(challengePageFor(level)).toBe(page);
      expect(sheet.querySelector('[data-rule-level="' + level + '"]')?.textContent).toBe(
        challenges[level],
      );
    }
  }
  expect(sheet.querySelector('[data-level="20"]')?.textContent).toContain(
    '首通 5117 通用积分深潜 1017 通用积分',
  );
  expect(sheet.querySelector('[data-level="20"]')?.hasAttribute('disabled')).toBe(true);
  expect(reward('voyage', 20, host, sailing)).toBe('1000 通用积分');
  expect(reward('endless', 20, host, sailing)).toBe('200 通用积分');
  const cleared = Array.from({ length: 20 }, (_, i) => i);
  requests.reconcile({
    ...state,
    progress: { clears: { voyage: cleared }, badges: [], claimed_badges: [] },
  });
  sheet.innerHTML = challengePanel('voyage', 20, host);
  expect(sheet.querySelector('[data-level="20"]:enabled')?.textContent).toContain('可挑战');
  expect(sheet.querySelector('[data-rule-level="20"]')?.textContent).not.toContain('0.2');
  expect(unlocked('voyage', requests.state.progress)).toBe(20);
  expect(unlocked('express', requests.state.progress)).toBe(0);
});
it('lights the earned A20 medal independently from A10 and the other mode', () => {
  const host = document.createElement('div');
  renderHonors(host, ['voyage_a20'], { claimed: [] });
  expect(host.querySelectorAll('.honor')).toHaveLength(6);
  expect(host.querySelectorAll('.is-earned')).toHaveLength(1);
  expect(host.querySelector('.is-earned')?.getAttribute('aria-label')).toContain(
    '标准航次 · 通关 A20',
  );
  renderHonors(host, ['express_a10', 'express_a20'], { claimed: ['express_a10'] });
  expect(Array.from(host.querySelectorAll('.is-earned'), (el) => el.textContent?.trim())).toEqual([
    '破晓流星',
    '一矢穿潮',
  ]);
});
it('keeps one receipt per badge, independent of a pending ticket and the other five rewards', async () => {
  const client = new VoyageRequests('test');
  const ticket = {
    action: 'start',
    mode: 'express',
    challenge: 0,
    key: 'unconfirmed-ticket',
    expectedPrice: '100',
  } as const;
  client.pending = ticket;
  client.state = {
    ...state,
    progress: { ...state.progress, badges: ['express_a10', 'voyage_a20'] },
  };
  request
    .mockResolvedValueOnce({ data: { badge: 'voyage_a20', donation_credit: '10' } })
    .mockResolvedValueOnce({ data: { badge: 'voyage_a20', donation_credit: '0' } })
    .mockResolvedValueOnce({ data: { badge: 'express_a10', donation_credit: '10' } });
  await expect(client.claimBadge('express_a10')).rejects.toMatchObject({
    code: 'invalid_response',
  });
  expect(client.state.progress.claimed_badges).toEqual([]);
  await expect(client.claimBadge('voyage_a20')).resolves.toBe('already');
  await expect(client.claimBadge('express_a10')).resolves.toBe('credited');
  expect(client.state.progress.claimed_badges).toEqual(['voyage_a20', 'express_a10']);
  const keys = request.mock.calls.map(([, options]) => options.idempotencyKey);
  expect(keys[0]).not.toBe(keys[1]);
  expect(keys[0]).toBe(keys[2]);
  expect(client.pending).toBe(ticket);
  expect(client.latest).toBe(sailing);
});

it('matches live enemy tiers, courier counters and deep-water attacks to the same roster', () => {
  const holder = document.createElement('div');
  holder.innerHTML = enemyGuide('返回');
  expect(holder.querySelectorAll('option')).toHaveLength(30);
  holder.innerHTML = enemyDetails('packet');
  expect(holder.textContent).toContain('35 枚晶片');
  expect(holder.querySelectorAll('dt')).toHaveLength(4);
  holder.innerHTML = enemyDetails('boss');
  expect(holder.textContent).toContain('整页退稿');
});
it('uses the same boundary for the deck, clocks and courier as the last simulation tick', () => {
  expect(districtOf({ x: 1500 - 1e-10, y: 600 })).toBe(1);
  expect(districtOf({ x: 1500 - 1e-4, y: 600 })).toBe(0);
  expect(districtOf({ x: 1648 + 1e-10, y: 980 })).toBe(-1);
  expect(clockText(30 - 1e-12)).toBe('00:30');
  expect(secondsLeft(3 + 1e-12)).toBe(3);
  expect(tenthsLeft(1 / 60)).toBe('0.1');
  const bag = {
    piles: [
      { tier: 6, value: 180 },
      { tier: 3, value: 15 },
    ],
  };
  expect(mailLabel(bag, 6, 0)).toBe('邮袋 35/35');
  expect(mailLabel({ ...bag, uploadUntil: 4 }, 6, 4 - 1 / 60)).toBe('上传 0.1s');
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
  expect(request.mock.calls[2][0]).toMatch(/checkpoint[?]segment=0&rules=3$/);
  expect(request.mock.calls[5][0]).toMatch(/finish[?]segment=1&rules=3$/);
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
  expect(request.mock.calls[2][0]).toMatch(/finish[?]segment=1&rules=3$/);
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
  expect(request.mock.calls[1][0]).toMatch(/finish[?]segment=1&rules=3$/);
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
  expect(await client.start('voyage', 4, '100')).toEqual(refund);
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

it('restores the quoted price and exact replacement after a lost launch response', async () => {
  const prior = { ...standard, id: 'prior', segment: 7, status: 'sealed' as const };
  const other = { ...prior, id: 'other', mode: 'express' as const };
  const launch = { ...sailing, id: 'paid', challenge: 18 };
  const client = new VoyageRequests('test');
  client.reconcile({ ...state, current: null, sealed: [prior, other] });
  sessionStorage.setItem('nb.bluewhale.voyage', JSON.stringify({ id: prior.id }));
  request.mockRejectedValueOnce(new TypeError('Connection lost'));
  await expect(client.start('voyage', 18, '4.125', prior)).rejects.toThrow('Connection lost');
  expect(client.state.sealed).toEqual([prior, other]);
  expect(sessionStorage.getItem('nb.bluewhale.voyage')).toContain('prior');
  const [url, opts] = request.mock.calls[0];
  expect(url).toBe('/api/games/bluewhale/sessions?rules=3');
  expect(opts.json).toEqual({
    mode: 'voyage',
    challenge: 18,
    expected_price: '4.125',
    replace: { id: 'prior', segment: 7 },
  });
  const next = new VoyageRequests('test');
  next.reconcile(client.state);
  request.mockResolvedValueOnce({ data: launch });
  expect(await next.start('express', 1, '9.999', other)).toEqual(launch);
  expect(request.mock.calls[1][1]).toEqual(opts);
  expect(next.state.sealed).toEqual([other]);
  expect(next.pending).toBeNull();
  expect(sessionStorage.getItem('nb.bluewhale.voyage')).toBeNull();
});

it('does not resume a different voyage or reuse an old quote after a rejected purchase', async () => {
  const prior = { ...standard, status: 'sealed' as const };
  const refresh = vi.fn(async () => {});
  const client = new VoyageRequests('test', refresh);
  client.reconcile({ ...state, current: null, sealed: [prior] });
  for (const [code, name] of [
    ['ticket_price_increased', 'TicketPriceIncreased'],
    ['refresh_required', 'GameRulesChanged'],
  ] as const) {
    request.mockRejectedValueOnce(new ApiError(code, 'reload', 409));
    await expect(client.start('voyage', 7, '4', prior)).rejects.toMatchObject({ name });
    expect(client.pending).toBeNull();
    expect(client.state.sealed).toEqual([prior]);
  }
  expect(refresh).toHaveBeenCalledTimes(1);
  const updated = { ...state, current: { ...sailing, id: 'elsewhere' } };
  request
    .mockRejectedValueOnce(new ApiError('conflict', 'changed', 409))
    .mockResolvedValueOnce({ data: updated });
  await expect(client.start('voyage', 7, '9', prior)).rejects.toMatchObject({
    name: 'VoyageChanged',
  });
  expect(client.latest?.id).toBe('elsewhere');
  expect(client.pending).toBeNull();
  expect(request.mock.calls[2][1].json.expected_price).toBe('9');
  expect(request.mock.calls[2][1].idempotencyKey).not.toEqual(
    request.mock.calls[0][1].idempotencyKey,
  );
});
