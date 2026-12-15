import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, base, exchange, type Profile, type Quote } from './api';

const profile = { snapshot: { revision: 4 }, settings_revision: '3' } as Profile;
const updated = { snapshot: { revision: 7 }, settings_revision: '5' };
const quote = { profile_revision: '4', settings_revision: '3', quantity: '2' } as Quote;
const buy = { type: 'buy_feed', feedId: 'silver_fish', quantity: 3 } as const;
const lost = new TypeError('connection lost');
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

function transport() {
  const send = vi.fn<typeof fetch>().mockRejectedValueOnce(lost).mockRejectedValueOnce(lost);
  vi.stubGlobal('fetch', send);
  const original = (endpoints: string[]) => {
    const calls = send.mock.calls;
    expect(calls.map(([url]) => url)).toEqual(endpoints.map((path) => base + path));
    const keys = calls.map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'));
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
    expect(new Set(calls.map(([, init]) => init?.body)).size).toBe(1);
    return JSON.parse(String(calls[0][1]?.body));
  };
  return { send, original };
}

describe('Whale Haven lost confirmations', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('recovers an already paid order with a read-only lookup', async () => {
    const { send, original } = transport();
    send.mockResolvedValueOnce(reply({ receipt: updated }));
    const ask = vi.fn();
    await expect(act(profile, buy, ask)).resolves.toEqual(updated);
    expect(ask).not.toHaveBeenCalled();
    expect(original(['/actions', '/actions', '/actions/receipt'])).toEqual({
      ...buy,
      expected_profile_revision: '4',
      expected_settings_revision: '3',
    });
  });

  it('uses the same quote and key after a failed check and an explicit retry', async () => {
    const { send, original } = transport();
    send
      .mockRejectedValueOnce(lost)
      .mockResolvedValueOnce(reply({ receipt: null }))
      .mockResolvedValueOnce(reply(updated));
    const ask = vi.fn().mockResolvedValueOnce('check').mockResolvedValueOnce('retry');
    await expect(exchange(quote, ask)).resolves.toEqual(updated);
    expect(ask.mock.calls).toEqual([
      [{ status: 'offline', canRetry: true }],
      [{ status: 'missing', canRetry: true }],
    ]);
    expect(
      original(['/exchange', '/exchange', '/exchange/receipt', '/exchange/receipt', '/exchange']),
    ).toEqual({
      quantity: '2',
      expected_profile_revision: '4',
      expected_settings_revision: '3',
    });
  });

  it('only reads when the original operation is still in flight', async () => {
    const { send, original } = transport();
    send
      .mockResolvedValueOnce(reply({ receipt: null }))
      .mockResolvedValueOnce(reply({ receipt: updated }));
    const ask = vi.fn().mockResolvedValue('check');
    await expect(act(profile, buy, ask)).resolves.toEqual(updated);
    original(['/actions', '/actions', '/actions/receipt', '/actions/receipt']);
  });

  it('does not mark an empty or unrelated reply as success', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 200 }))
      .mockResolvedValueOnce(reply({}))
      .mockResolvedValueOnce(reply({ receipt: {} }));
    vi.stubGlobal('fetch', send);
    const ask = vi.fn().mockResolvedValue('leave');
    await expect(act(profile, buy, ask)).resolves.toBeNull();
    expect(ask).toHaveBeenCalledWith({ status: 'offline', canRetry: true });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('never posts a stale retry after a tab was left open overnight', async () => {
    vi.useFakeTimers();
    const { send, original } = transport();
    send.mockImplementation(async () => reply({ receipt: null }));
    const ask = vi
      .fn()
      .mockImplementationOnce(async () => {
        vi.advanceTimersByTime(24 * 3600 * 1000);
        return 'retry';
      })
      .mockResolvedValue('leave');
    await expect(act(profile, buy, ask)).resolves.toBeNull();
    expect(ask).toHaveBeenLastCalledWith({ status: 'missing', canRetry: false });
    original(['/actions', '/actions', '/actions/receipt', '/actions/receipt']);
  });

  it('keeps a confirmed rejection distinct from a missing receipt', async () => {
    const reject = () => reply({ error: { code: 'conflict', message: 'Changed' } }, 409);
    const send = vi.fn().mockResolvedValueOnce(reject());
    vi.stubGlobal('fetch', send);
    const ask = vi.fn();
    await expect(act(profile, buy, ask)).rejects.toMatchObject({ status: 409, code: 'conflict' });
    expect(ask).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
