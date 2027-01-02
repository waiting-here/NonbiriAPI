import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@shared/query/http';
import { loanActivity } from '../../../../test/fixtures/loans';
import { normalizeDonationKey } from './normalize';
import {
  getActivities,
  editDonation,
  withdrawDonation,
  terminateDonation,
  createDonation,
  contributeThursday,
  checkThursdayContribution,
  checkWelfareClaim,
  claimWelfare,
  getDonation,
  isResponseUnknown,
} from './api';

const DONATION_RESPONSE = {
  id: '41',
  status: 'pending',
  revision: '1',
  description: 'Existing resources only',
  review_result: null,
  keys: [
    {
      id: '51',
      endpoint_key_id: '61',
      display_head: 'sk-head',
      display_tail: 'tail',
      safe_source: {
        kind: 'custom',
        base_url: 'https://api.example.test/v1',
        connector_type: 'openai-compatible',
      },
      physical_enabled: false,
      charity_state: 'pending',
      limits: { price: null, calls: null, tokens: null },
      usage: {
        price_used: '0',
        price_inflight: '0',
        calls_used: '0',
        calls_inflight: '0',
        tokens_used: '0',
        tokens_inflight: '0',
      },
      token_reserve: 0,
      expires_at: null,
      failure_disable_threshold: '10',
      smart_backoff: null,
      streak: { generation: '1', count: '0', failure_disabled: false },
      ended_reason: null,
    },
  ],
  created_at: 1_788_100_000,
  updated_at: 1_788_100_000,
};

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('permanent activity read failures', () => {
  it.each(['headers', 'body', 'denied'] as const)(
    'ends a stalled read at %s without losing the known HTTP outcome',
    async (stage) => {
      vi.useFakeTimers();
      try {
        let request: AbortSignal | null = null;
        const fetchMock = vi.fn<typeof fetch>(async (_, init) => {
          const signal = init!.signal!;
          request = signal;
          const pending = () =>
            new Promise<never>((_, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
          if (stage === 'headers') return pending();
          const response = new Response(null, {
            status: stage === 'body' ? 206 : 403,
            headers: { 'Content-Type': 'application/json' },
          });
          vi.spyOn(response, 'json').mockImplementation(pending);
          return response;
        });
        vi.stubGlobal('fetch', fetchMock);
        const caller = new AbortController();
        const error = getActivities('7', caller.signal).catch((reason: unknown) => reason);
        await vi.advanceTimersByTimeAsync(14_999);
        expect(request).toMatchObject({ aborted: false });
        await vi.advanceTimersByTimeAsync(1);
        expect(request).toMatchObject({ aborted: true });
        expect(caller.signal.aborted).toBe(false);
        if (stage === 'denied') {
          await expect(error).resolves.toMatchObject({ status: 403 });
        } else {
          await expect(error).resolves.toMatchObject({
            code: stage === 'headers' ? 'network_error' : 'invalid_response',
            status: stage === 'headers' ? 0 : 206,
            section: 'timeout',
          });
        }
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('keeps caller cancellation distinct from an incomplete response', async () => {
    const controller = new AbortController();
    const response = jsonResponse(loanActivity());
    vi.spyOn(response, 'json').mockImplementation(async () => {
      controller.abort();
      throw controller.signal.reason;
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    await expect(getActivities('7', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it.each([
    ['application/json', '{"master":', 'body'],
    ['text/plain', '', 'body'],
    ['Text/HTML; charset=UTF-8', '<p>private-marker</p>', 'document'],
    ['application/xhtml+xml', '<html>private-marker</html>', 'document'],
  ])('recognizes unreadable %s without returning its contents', async (type, body, section) => {
    const response = new Response(body, { headers: { 'Content-Type': type } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    const result = getActivities('7');
    await expect(result).rejects.toMatchObject({ code: 'invalid_response', status: 200, section });
    await expect(result).rejects.not.toThrow(/private-marker/);
  });

  it('keeps the response status when a partial activity reply cannot be read', async () => {
    const response = new Response('{"master":', {
      status: 206,
      headers: { 'Content-Type': 'application/json' },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    await expect(getActivities('7')).rejects.toMatchObject({
      code: 'invalid_response',
      status: 206,
      section: 'body',
    });
  });

  it('accepts valid activity data regardless of a mislabeled media type', async () => {
    const response = new Response(JSON.stringify(loanActivity()), {
      headers: { 'Content-Type': 'text/html' },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    await expect(getActivities('7')).resolves.toMatchObject({ loan: { available: true } });
  });

  it('keeps the activity section when JSON is readable and leaves non-success statuses alone', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ...loanActivity(), loan: null }))
      .mockResolvedValueOnce(
        new Response('private-marker', { status: 503, headers: { 'Content-Type': 'text/html' } }),
      );
    vi.stubGlobal('fetch', fetchMock);
    await expect(getActivities('7')).rejects.toMatchObject({
      code: 'invalid_response',
      status: 200,
      section: 'loan',
    });
    await expect(getActivities('7')).rejects.toMatchObject({ status: 503 });
  });
});

describe('economy mutation boundary', () => {
  it('uses the supplied id and original version for all three owner actions', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ ...DONATION_RESPONSE, revision: '2' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const identity = 'same-original-operation-11';
    await editDonation('41', 'Changed', '1', identity);
    await withdrawDonation('41', '1', identity);
    await terminateDonation('41', '1', identity);
    expect(
      fetchMock.mock.calls.map(([url, opts]) => [
        url,
        opts?.method,
        new Headers(opts?.headers).get('Idempotency-Key'),
        JSON.parse(String(opts?.body)),
      ]),
    ).toEqual([
      ['/api/donations/41', 'PATCH', identity, { description: 'Changed', expected_revision: '1' }],
      ['/api/donations/41/withdraw', 'POST', identity, { expected_revision: '1' }],
      [
        '/api/donations/41/terminate',
        'POST',
        identity,
        { expected_revision: '1', confirmation: 'terminate' },
      ],
    ]);
  });
  it('preserves legacy unsplit totals and accepts the full split-token range', () => {
    const original = DONATION_RESPONSE.keys[0];
    const value = {
      ...original,
      limits: { ...original.limits, input_tokens: '9223372036854775807', output_tokens: null },
      input_token_reserve: '9223372036854775807',
      output_token_reserve: '0',
      usage: { ...original.usage, tokens_used: '42' },
    };
    const result = normalizeDonationKey(value);
    expect(result.limits.inputTokens).toBe('9223372036854775807');
    expect(result.inputTokenReserve).toBe('9223372036854775807');
    expect(result.usage.unattributedTotalTokens).toBe('42');
    expect(result.usage.inputTokensUsed).toBe('0');
    expect(() =>
      normalizeDonationKey({ ...value, input_token_reserve: '9223372036854775808' }),
    ).toThrow();
  });
  it('rejects a donation detail returned for a different requested identity', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(DONATION_RESPONSE));
    vi.stubGlobal('fetch', fetchMock);
    await expect(getDonation('42')).rejects.toMatchObject({
      code: 'invalid_response',
      status: 200,
    });
    expect(fetchMock).toHaveBeenCalledWith('/api/donations/42', expect.anything());
    await expect(getDonation('41')).resolves.toMatchObject({ id: '41' });
  });

  it('distinguishes an explicit server rejection from a genuinely unknown response', () => {
    expect(isResponseUnknown(new ApiError('service_unavailable', 'try later', 503))).toBe(false);
    expect(isResponseUnknown(new ApiError('network_error', 'response lost', 0))).toBe(true);
    expect(isResponseUnknown(new ApiError('invalid_response', 'malformed 2xx', 200))).toBe(true);
  });

  it('submits only existing EndpointKey ids and explicit ownership authorization', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => '12345678-1234-4234-8234-123456789abc' });
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse(DONATION_RESPONSE)));
    vi.stubGlobal('fetch', fetchMock);
    await createDonation({
      description: 'Existing resources only',
      keys: [
        { endpointKeyId: '61', expiresAt: null },
        {
          endpointKeyId: '62',
          expiresAt: 1_900_000_000,
        },
      ],
      ownershipAuthorized: true,
      discordPublicThanks: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/donations');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      description: 'Existing resources only',
      keys: [
        { endpoint_key_id: '61', expires_at: null },
        {
          endpoint_key_id: '62',
          expires_at: 1_900_000_000,
        },
      ],
      ownership_authorized: true,
      discord_public_thanks: false,
    });
    expect(String(init?.body)).not.toMatch(/secret|base_url|connector_type/i);
    expect(new Headers(init?.headers).get('Idempotency-Key')).toBe(
      '12345678123442348234123456789abc',
    );
  });

  it('never retries a response-unknown mutation inside the request layer', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('network lost')));
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      createDonation({
        description: 'One intent',
        keys: [{ endpointKeyId: '61', expiresAt: null }],
        ownershipAuthorized: true,
        discordPublicThanks: false,
      }),
    ).rejects.toMatchObject({ code: 'network_error', status: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('explains duplicate selections before sending a donation', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        jsonResponse({ data: [DONATION_RESPONSE, DONATION_RESPONSE], next_cursor: null }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      createDonation({
        description: 'Duplicate intent',
        keys: [
          { endpointKeyId: '61', expiresAt: null },
          { endpointKeyId: '61', expiresAt: null },
        ],
        ownershipAuthorized: true,
        discordPublicThanks: false,
      }),
    ).rejects.toMatchObject({ code: 'invalid_request', status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('pins a welfare request and its read-only check to one site day and key', async () => {
    const siteDay = '2026-12-17';
    const key = 'activity-same-claim-0123456';
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          asset_type: 'game',
          pool_asset_type: 'general',
          game_balance: '5',
          awarded: '0',
          balance: '100',
          pool_balance: '0',
          site_day: siteDay,
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ status: 'applied', awarded: '0', site_day: siteDay }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(claimWelfare('9007199254740993', siteDay, key)).resolves.toMatchObject({
      siteDay,
      awarded: '0',
    });
    await expect(checkWelfareClaim('9007199254740993', siteDay, key)).resolves.toEqual({
      siteDay,
      awarded: '0',
    });
    expect(fetchMock.mock.calls.map(([path]) => String(path))).toEqual([
      '/api/activities/welfare/claims',
      '/api/activities/welfare/claims/status',
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init?.headers).get('Idempotency-Key')).toBe(key);
      expect(new Headers(init?.headers).get('X-Expected-User-ID')).toBe('9007199254740993');
      expect(JSON.parse(String(init?.body))).toEqual({ expected_site_day: siteDay });
    }
  });

  it('reads the contribution receipt without rewriting the original contribution', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ status: 'not_recorded' }))
      .mockResolvedValueOnce(jsonResponse({ status: 'applied', count: '1' }));
    vi.stubGlobal('fetch', fetchMock);
    const read = () =>
      checkThursdayContribution(
        '9007199254740993',
        'thu_abcdefghijklmnopqrstuA',
        '7',
        'activity-contribution-01234',
      );
    await expect(read()).resolves.toBeNull();
    await expect(read()).resolves.toEqual({ count: '1' });
    for (const [path, init] of fetchMock.mock.calls) {
      expect(path).toBe('/api/activities/thursday/contributions/status');
      expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('activity-contribution-01234');
      expect(new Headers(init?.headers).get('X-Expected-User-ID')).toBe('9007199254740993');
      expect(JSON.parse(String(init?.body))).toEqual({
        period_id: 'thu_abcdefghijklmnopqrstuA',
        expected_revision: '7',
      });
    }
  });

  it.each([
    { status: 'applied', site_day: '2026-12-18', awarded: '1' },
    { status: 'applied', site_day: '2026-12-17' },
    { status: 'not_recorded', awarded: '1' },
    { status: 'applied', count: '0' },
    { status: 'not_recorded', count: '1' },
    { status: 'pending' },
  ])('does not infer a retry decision from an inconsistent receipt %j', async (value) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(value)),
    );
    const key = 'activity-contribution-01234';
    const check =
      'count' in value
        ? checkThursdayContribution('9007199254740993', 'thu_abcdefghijklmnopqrstuA', '7', key)
        : checkWelfareClaim('9007199254740993', '2026-12-17', key);
    await expect(check).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('sends one fixed Thursday contribution without a client-side quantity', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        jsonResponse({
          count: '2',
          balance: '100.001',
          pool_balance: '250.002',
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    await contributeThursday('9007199254740993', 'thu_abcdefghijklmnopqrstuA', '7');
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(String(init?.body))).toEqual({
      period_id: 'thu_abcdefghijklmnopqrstuA',
      expected_revision: '7',
    });
    expect(String(init?.body)).not.toMatch(/quantity|remaining|times/i);
    expect(new Headers(init?.headers).get('X-Expected-User-ID')).toBe('9007199254740993');
  });
});
