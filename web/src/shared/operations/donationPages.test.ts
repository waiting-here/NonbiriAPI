import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@shared/query/http';
import {
  getDonationSourceKeysPage,
  getDonationSourcesPage,
  getManagedDonationKeysPage,
  getManagedDonationsPage,
  normalizeDonationSourceKeysPage,
  normalizeDonationSourcesPage,
  normalizeManagedDonationKeysPage,
  normalizeManagedDonationsPage,
} from './donationPages';

const SOURCE_KEY = `dsg_${'_'.repeat(42)}8`;
const RULE_IDS = [
  `qlr_${'A'.repeat(21)}Q`,
  `qlr_${'A'.repeat(21)}g`,
  `qlr_${'A'.repeat(21)}w`,
  `qlr_${'A'.repeat(21)}A`,
];
const CHANNEL_ID = `mch_${'A'.repeat(21)}Q`;
const LARGE_AMOUNT = '170141183460469231731687303715884105.727';
const U128_MAX = '340282366920938463463374607431768211455';

it('sends exact site and Discord donor filters together with the current review filters', async () => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
    jsonResponse({
      data: [],
      next_cursor: null,
      pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
  await getManagedDonationsPage(
    'admin',
    {
      user_id: '7',
      discord_id: '840000000000000001',
      review_status: 'pending',
      handling: 'pending',
      q: 'description',
    },
    '1',
    10,
  );
  const url = new URL(String(fetchMock.mock.calls[0]![0]), 'https://example.test');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    user_id: '7',
    discord_id: '840000000000000001',
    review_status: 'pending',
    handling: 'pending',
    q: 'description',
    page: '1',
    page_size: '10',
  });
});

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function handling(overrides: Record<string, unknown> = {}) {
  return {
    state: 'pending',
    revision: '1',
    processed_at: null,
    processed_by_role: null,
    closed_at: null,
    closed_reason: null,
    ...overrides,
  };
}

function logicalExpiryHandling() {
  return handling({ state: 'closed', closed_reason: 'expired' });
}

function customSource(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'custom',
    connector_type: 'openai-compatible',
    base_url: 'https://charity.example.test/v1',
    ...overrides,
  };
}

function mainstreamSource(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'mainstream',
    connector_type: 'anthropic-compatible',
    base_url: 'https://channel.example.test/v1',
    channel_id: CHANNEL_ID,
    name: 'Stable channel',
    ...overrides,
  };
}

function zeroStateCounts() {
  return {
    available: '0',
    rate_limited: '0',
    pending: '0',
    disabled: '0',
    suspended: '0',
    exhausted: '0',
    expired: '0',
    ended: '0',
  };
}

function donation(overrides: Record<string, unknown> = {}) {
  return {
    id: '7',
    status: 'pending',
    revision: '1',
    description: 'Public donation description',
    review_result: null,
    created_at: 1_800_000_000,
    updated_at: 1_800_000_001,
    key_count: '1',
    state_counts: { ...zeroStateCounts(), available: '1' },
    source_count: '1',
    sources: [customSource()],
    handling: handling(),
    reviewer: null,
    owner: null,
    ...overrides,
  };
}

function approved(overrides: Record<string, unknown> = {}) {
  return donation({
    status: 'approved',
    review_result: { decision: 'approve', reason: '', reviewed_at: 1_800_000_002 },
    ...overrides,
  });
}

function rule(id = RULE_IDS[0], overrides: Record<string, unknown> = {}) {
  return {
    id,
    mode: 'reset',
    interval: 'day',
    alignment: 'first_success',
    time_zone: 'UTC',
    week_starts_on: null,
    metric: 'calls',
    limit: '100',
    used: '0',
    reserved: '0',
    remaining: '100',
    state: 'available',
    period_start: null,
    period_end: null,
    next_transition_at: null,
    ...overrides,
  };
}

function keySummary(overrides: Record<string, unknown> = {}) {
  return {
    id: '11',
    key_id: '11',
    donation_id: '7',
    donation_revision: '2',
    endpoint_key_id: '21',
    display_head: 'abcdefghijklmnop',
    display_tail: 'qrstuvwxyzABCDEF',
    safe_source: customSource(),
    physical_enabled: true,
    charity_state: 'available',
    limits: { price: LARGE_AMOUNT, calls: '1000', tokens: '2000' },
    usage: {
      price_used: '0',
      price_inflight: '0',
      calls_used: '0',
      calls_inflight: '0',
      tokens_used: '0',
      tokens_inflight: '0',
    },
    token_reserve: 0,
    expires_at: 1_900_000_000,
    authorized_expires_at: 1_900_000_100,
    failure_disable_threshold: '10',
    smart_backoff: null,
    streak: { generation: '1', count: '0', failure_disabled: false },
    ended_reason: null,
    safe_note: 'Reviewer-only safe note',
    max_concurrency: 4,
    max_rpm: 60,
    binding_count: '0',
    idle: true,
    rule_count: '1',
    rules: [rule()],
    handling: handling(),
    ...overrides,
  };
}

function sourceSummary(overrides: Record<string, unknown> = {}) {
  return {
    source_key: SOURCE_KEY,
    safe_source: customSource(),
    donation_count: '2',
    key_count: '3',
    usable_key_count: '2',
    pending_donation_count: '1',
    ...overrides,
  };
}

function page(data: unknown[], pagination: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    data,
    next_cursor: null,
    pagination: {
      page: '1',
      page_size: 20,
      total_items: String(data.length),
      total_pages: '1',
      ...pagination,
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('donation page operations', () => {
  it('accepts an approved donation in the pending-use queue without merging its approval counts', () => {
    const value = normalizeManagedDonationsPage(
      page([approved({ use_summary: { total: '2', approved: '2', pending: '1' } })]),
      'steward',
      { status: 'pending' },
      '1',
      20,
    );
    expect(value.data[0]).toMatchObject({
      status: 'approved',
      use_summary: { total: '2', approved: '2', pending: '1' },
    });
  });

  it.each(['admin', 'steward'] as const)(
    'accepts mixed review histories and filtered terminal pages for %s',
    (role) => {
      const review = { decision: 'approve', reason: '', reviewed_at: 1_800_000_002 };
      const rows = ['expired', 'deleted'].flatMap((status, index) => [
        donation({ id: String(index * 4 + 1), status }),
        donation({ id: String(index * 4 + 2), status, review_result: review }),
        donation({
          id: String(index * 4 + 3),
          status,
          review_result: { ...review, reason: 'accepted' },
          reviewer: { user_id: '2', role: 'admin' },
        }),
        donation({
          id: String(index * 4 + 4),
          status,
          review_result: review,
          reviewer: { user_id: null, role: 'steward' },
        }),
      ]);
      const mixed = normalizeManagedDonationsPage(page(rows), role, {}, '1', 20);
      expect(
        mixed.data.map(({ review_result, reviewer }) => ({ review_result, reviewer })),
      ).toEqual(rows.map(({ review_result, reviewer }) => ({ review_result, reviewer })));
      const expired = normalizeManagedDonationsPage(
        page(rows.slice(0, 4)),
        role,
        { status: 'expired' },
        '1',
        20,
      );
      expect(expired.data).toHaveLength(4);
      expect(expired.data[0]?.review_result).toBeNull();
    },
  );

  it.each(['admin', 'steward'] as const)(
    'preserves pending lifecycle and earlier approval in %s pages',
    (role) => {
      const review = {
        decision: 'approve',
        reason: 'Prior approval\nCurrent submission unchanged',
        reviewed_at: 1,
      };
      const result = normalizeManagedDonationsPage(
        page([
          donation({
            status: 'pending',
            review_result: review,
            reviewer: { user_id: '2', role: 'admin' },
          }),
        ]),
        role,
        {},
        '1',
        20,
      );
      expect(result.data[0]?.status).toBe('pending');
      expect(result.data[0]?.review_result).toEqual(review);
    },
  );

  it('uses the admin donation path, encodes all filters, and forwards AbortSignal', async () => {
    const signal = new AbortController().signal;
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        page(
          [
            approved({
              handling: handling({
                state: 'processed',
                processed_at: 1_800_000_003,
                processed_by_role: 'admin',
              }),
              reviewer: { user_id: '2', role: 'admin' },
              key_count: '0',
              state_counts: zeroStateCounts(),
              source_count: '0',
              sources: [],
            }),
          ],
          { page: '2', page_size: 50, total_items: '51', total_pages: '2' },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await getManagedDonationsPage(
      'admin',
      { status: 'approved', handling: 'processed', q: '名字 +/?' },
      '2',
      50,
      signal,
    );

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      '/admin/api/donations?status=approved&handling=processed&q=%E5%90%8D%E5%AD%97+%2B%2F%3F&page=2&page_size=50',
    );
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(signal);
    expect(result.pagination).toMatchObject({ page: '2', page_size: 50, total_items: '51' });
    expect(result.data[0]).toMatchObject({ status: 'approved', owner: null });
  });

  it('preserves the same owner identity fields for admin and steward pages', () => {
    const owner = { user_id: '7', discord_id: 'donor-discord', display_name: 'Donor' };
    const admin = normalizeManagedDonationsPage(page([donation({ owner })]), 'admin', {}, '1', 20);
    const steward = normalizeManagedDonationsPage(
      page([donation({ owner })]),
      'steward',
      {},
      '1',
      20,
    );
    expect(admin.data[0]?.owner).toEqual(owner);
    expect(steward.data[0]?.owner).toEqual(owner);
    expect(
      normalizeManagedDonationsPage(
        page([donation({ owner: { ...owner, email: 'private' } })]),
        'steward',
        {},
        '1',
        20,
      ),
    ).toEqual(normalizeManagedDonationsPage(page([donation({ owner })]), 'steward', {}, '1', 20));
  });

  it.each(['admin', 'steward'] as const)(
    'keeps automated and deidentified approvals distinct on the %s page',
    (role) => {
      const { data } = normalizeManagedDonationsPage(
        page([
          approved({ sources: [mainstreamSource()] }),
          approved({ id: '8', reviewer: { user_id: null, role: 'level5' } }),
        ]),
        role,
        {},
        '1',
        20,
      );
      expect(data).toMatchObject([
        {
          owner: null,
          reviewer: null,
          review_result: { decision: 'approve', reason: '' },
          sources: [{ kind: 'mainstream', channel_id: CHANNEL_ID }],
        },
        { owner: null, reviewer: { user_id: null, role: 'steward' } },
      ]);
    },
  );

  it('keeps key history readable before expiry cleanup and after physical removal', () => {
    const read = (overrides: Record<string, unknown>) =>
      normalizeManagedDonationKeysPage(page([keySummary(overrides)]), '7', '1', 20).data[0];
    const expired = {
      authorized_expires_at: null,
      expires_at: 1_800_000_001,
      charity_state: 'expired',
      ended_reason: null,
    };
    expect(read(expired)).toMatchObject(expired);
    const removed = {
      endpoint_key_id: null,
      physical_enabled: false,
      max_concurrency: null,
      max_rpm: null,
      expires_at: null,
      authorized_expires_at: null,
      charity_state: 'ended',
      ended_reason: 'member_removed',
      display_head: 'A'.repeat(16),
      display_tail: 'Z'.repeat(16),
    };
    expect(read(removed)).toMatchObject(removed);
    expect(read({ binding_count: '1', idle: false })).toMatchObject({ idle: false });
    expect(() => read({ binding_count: '1', idle: true })).toThrow(/idle/i);
    expect(() => read({ handling: null })).toThrow(/handling/i);
    expect(() => read({ expires_at: null })).toThrow(/expiry/i);
    expect(() => read({ expires_at: 1_900_000_101 })).toThrow(/expiry/i);
    expect(() => read({ display_head: 'é' })).toThrow(/display head/i);
    expect(() => read({ display_tail: 'é' })).toThrow(/display tail/i);
  });

  it('reads old key summaries with queue defaults and forwards current or deleted-key settings', () => {
    const read = (overrides: Record<string, unknown> = {}) =>
      normalizeManagedDonationKeysPage(page([keySummary(overrides)]), '7', '1', 20).data[0];
    expect(read()).toMatchObject({
      concurrency_overflow: 'reject',
      rpm_overflow: 'reject',
      concurrency_queue_limit: 0,
      rpm_queue_limit: 0,
    });
    const current = {
      concurrency_overflow: 'queue',
      rpm_overflow: 'reject',
      concurrency_queue_limit: 9,
      rpm_queue_limit: 12,
    };
    expect(read(current)).toMatchObject(current);
    const deleted = {
      max_concurrency: null,
      max_rpm: null,
      concurrency_overflow: null,
      rpm_overflow: null,
      concurrency_queue_limit: null,
      rpm_queue_limit: null,
    };
    expect(read(deleted)).toMatchObject(deleted);
    expect(() => read({ concurrency_overflow: null })).toThrow();
  });

  it('uses the steward key path, preserves wide decimal fields, and matches donation id', async () => {
    const donationID = '123456789012345678901234567890';
    const keyID = '987654321098765432109876543210';
    const signal = new AbortController().signal;
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        page(
          [
            keySummary({
              id: keyID,
              key_id: keyID,
              donation_id: donationID,
              donation_revision: '340282366920938463463374607431768211455',
              limits: { price: LARGE_AMOUNT, calls: null, tokens: null },
            }),
          ],
          { page: '3', page_size: 100, total_items: '201', total_pages: '3' },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await getManagedDonationKeysPage('steward', donationID, '3', 100, signal);

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `/api/steward/donations/${donationID}/keys?page=3&page_size=100`,
    );
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(signal);
    expect(result.data[0]?.id).toBe(keyID);
    expect(result.data[0]?.key_id).toBe(keyID);
    expect(result.data[0]?.donation_id).toBe(donationID);
    expect(result.data[0]?.donation_revision).toBe('340282366920938463463374607431768211455');
  });

  it('uses both role-specific source paths and encodes q, scope, and handling', async () => {
    const signal = new AbortController().signal;
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(page([sourceSummary()])));
    vi.stubGlobal('fetch', fetchMock);

    await getDonationSourcesPage(
      'admin',
      { q: '渠道 +/?', scope: 'all', handling: 'pending' },
      '1',
      20,
      signal,
    );
    await getDonationSourcesPage(
      'steward',
      { q: '渠道 +/?', scope: 'all', handling: 'pending' },
      '1',
      20,
      signal,
    );

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      '/admin/api/donation-sources?q=%E6%B8%A0%E9%81%93+%2B%2F%3F&scope=all&handling=pending&page=1&page_size=20',
    );
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      '/api/steward/donation-sources?q=%E6%B8%A0%E9%81%93+%2B%2F%3F&scope=all&handling=pending&page=1&page_size=20',
    );
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(signal);
    expect(fetchMock.mock.calls[1]?.[1]?.signal).toBe(signal);
  });

  it('uses the source key path, accepts keys from different donations, and applies idle filter', async () => {
    const signal = new AbortController().signal;
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        page(
          [
            keySummary({
              id: '11',
              key_id: '11',
              donation_id: '7',
              idle: false,
              binding_count: '1',
            }),
            keySummary({
              id: '12',
              key_id: '12',
              donation_id: '8',
              idle: false,
              binding_count: '1',
            }),
          ],
          { total_items: '2' },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await getDonationSourceKeysPage(
      'admin',
      SOURCE_KEY,
      { q: 'source', scope: 'active', handling: 'pending', idle: 'no' },
      '1',
      20,
      signal,
    );

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `/admin/api/donation-sources/${SOURCE_KEY}/keys?q=source&scope=active&handling=pending&idle=no&page=1&page_size=20`,
    );
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(signal);
    expect(result.data.map((item) => item.donation_id)).toEqual(['7', '8']);
  });

  it('accepts a valid clamped final page and wide source counters', () => {
    const result = normalizeDonationSourcesPage(
      page(
        [
          sourceSummary({
            donation_count: U128_MAX,
            key_count: U128_MAX,
            usable_key_count: U128_MAX,
            pending_donation_count: U128_MAX,
          }),
        ],
        { page: '2', page_size: 20, total_items: '21', total_pages: '2' },
      ),
      'admin',
      {},
      '99',
      20,
    );
    expect(result.pagination.page).toBe('2');
    expect(result.data[0]?.key_count).toBe(U128_MAX);
  });

  it('accepts closed handling without a recorded closing time', () => {
    const expired = approved({
      status: 'expired',
      handling: logicalExpiryHandling(),
      key_count: '0',
      state_counts: zeroStateCounts(),
      source_count: '0',
      sources: [],
    });
    const result = normalizeManagedDonationsPage(page([expired]), 'admin', {}, '1', 20);
    expect(result.data[0]?.handling).toMatchObject({
      state: 'closed',
      closed_at: null,
      closed_reason: 'expired',
    });

    const key = keySummary({ charity_state: 'expired', handling: logicalExpiryHandling() });
    const keyResult = normalizeManagedDonationKeysPage(page([key]), '7', '1', 20);
    expect(keyResult.data[0]?.handling.closed_at).toBeNull();
    for (const [status, reason] of [
      ['rejected', 'rejected'],
      ['deleted', null],
    ]) {
      const historical = normalizeManagedDonationsPage(
        page([
          { ...expired, status, handling: handling({ state: 'closed', closed_reason: reason }) },
        ]),
        'admin',
        {},
        '1',
        20,
      );
      expect(historical.data[0]?.handling).toMatchObject({
        state: 'closed',
        closed_at: null,
        closed_reason: reason,
      });
    }
  });

  it('keeps rule_count above the visible three-rule cap and retains limited priority', () => {
    const result = normalizeManagedDonationKeysPage(
      page([
        keySummary({
          rule_count: '4',
          rules: [
            rule(RULE_IDS[0], { state: 'limited', remaining: '0' }),
            rule(RULE_IDS[1]),
            rule(RULE_IDS[2]),
          ],
        }),
      ]),
      '7',
      '1',
      20,
    );
    expect(result.data[0]?.rule_count).toBe('4');
    expect(result.data[0]?.rules).toHaveLength(3);
    expect(result.data[0]?.rules[0]?.state).toBe('limited');
  });

  it('keeps source context and rejects duplicate IDs, cursor mixing and wrong windows', () => {
    expect(
      normalizeManagedDonationsPage(
        page([
          donation({
            sources: [
              mainstreamSource({
                channel_revision: '2',
                category: 'subscription',
                endpoint_tags: ['mainstream'],
              }),
            ],
          }),
        ]),
        'admin',
        {},
        '1',
        20,
      ).data[0]?.sources[0],
    ).toMatchObject({ category: 'subscription', endpoint_tags: ['mainstream'] });
    expect(
      normalizeManagedDonationsPage(page([donation({ keys: [] })]), 'admin', {}, '1', 20),
    ).toEqual(normalizeManagedDonationsPage(page([donation()]), 'admin', {}, '1', 20));
    expect(
      normalizeManagedDonationKeysPage(
        page([
          keySummary({
            safe_source: mainstreamSource({
              channel_revision: '2',
              category: 'api_platform',
              endpoint_tags: ['user_gateway'],
            }),
          }),
        ]),
        '7',
        '1',
        20,
      ).data[0]?.safe_source,
    ).toMatchObject({ category: 'api_platform', endpoint_tags: ['user_gateway'] });
    expect(() =>
      normalizeManagedDonationsPage(page([donation(), donation()]), 'admin', {}, '1', 20),
    ).toThrow(ApiError);
    expect(() =>
      normalizeManagedDonationsPage(
        { ...page([donation()]), next_cursor: 'opaque' },
        'admin',
        {},
        '1',
        20,
      ),
    ).toThrow(ApiError);
    expect(
      normalizeManagedDonationsPage(
        page([
          donation({
            state_counts: { ...zeroStateCounts(), available: '2' },
            source_count: '4',
            sources: [mainstreamSource()],
          }),
        ]),
        'admin',
        {},
        '1',
        20,
      ).data[0],
    ).toMatchObject({ state_counts: { available: '2' }, source_count: '4' });
    expect(() =>
      normalizeManagedDonationsPage(
        page([donation()], { page: '1', page_size: 20, total_items: '21', total_pages: '2' }),
        'admin',
        {},
        '2',
        20,
      ),
    ).toThrow(ApiError);
    expect(
      normalizeManagedDonationKeysPage(
        page([
          keySummary({
            rule_count: '4',
            rules: [rule(RULE_IDS[0]), rule(RULE_IDS[1], { state: 'limited', remaining: '0' })],
          }),
        ]),
        '7',
        '1',
        20,
      ).data[0]?.rules,
    ).toHaveLength(2);
  });

  it('rejects malformed filters, page windows, roles, source keys, and private source filters before fetch', () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(page([])));
    vi.stubGlobal('fetch', fetchMock);
    const validSourceKey = SOURCE_KEY;

    expect(() => getManagedDonationsPage('admin', { cursor: 'bad' } as never, '1', 20)).toThrow(
      ApiError,
    );
    expect(() => getManagedDonationsPage('admin', {}, '01', 20)).toThrow(ApiError);
    expect(() => getManagedDonationsPage('admin', {}, '1', 40 as never)).toThrow(ApiError);
    expect(() => getManagedDonationsPage('owner' as never, {}, '1', 20)).toThrow(ApiError);
    expect(() => getManagedDonationsPage('admin', { q: 'x'.repeat(513) }, '1', 20)).toThrow(
      ApiError,
    );
    expect(() => getDonationSourcesPage('admin', { idle: 'yes' } as never, '1', 20)).toThrow(
      ApiError,
    );
    expect(() => getDonationSourcesPage('admin', { scope: '' } as never, '1', 20)).toThrow(
      ApiError,
    );
    expect(() =>
      getDonationSourceKeysPage('admin', validSourceKey, { idle: '' } as never, '1', 20),
    ).toThrow(ApiError);
    expect(() => getDonationSourceKeysPage('admin', 'mch_' + 'A'.repeat(22), {}, '1', 20)).toThrow(
      ApiError,
    );
    expect(() => getDonationSourceKeysPage('admin', `${validSourceKey}=`, {}, '1', 20)).toThrow(
      ApiError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the returned source state without reapplying request filters', () => {
    expect(
      normalizeDonationSourceKeysPage(
        page([keySummary({ idle: true })]),
        SOURCE_KEY,
        { idle: 'no' },
        '1',
        20,
      ).data[0]?.idle,
    ).toBe(true);
  });

  it('preserves ordinary API errors from the shared HTTP boundary', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ error: { code: 'forbidden', message: 'not allowed' } }, 403),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(getDonationSourcesPage('steward', {}, '1', 20)).rejects.toMatchObject({
      code: 'forbidden',
      status: 403,
    });
  });
});

it('filters the display review summary without changing the real donation lifecycle status', async () => {
  const use_summary = {
    total: '2',
    approved: '0',
    pending: '0',
    rejected: '2',
    withdrawn: '0',
    review_status: 'rejected',
  };
  const payload = page([donation({ use_summary })]);
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(payload));
  vi.stubGlobal('fetch', fetchMock);
  const result = await getManagedDonationsPage('admin', { review_status: 'rejected' }, '1', 20);
  expect(String(fetchMock.mock.calls[0]![0])).toContain('review_status=rejected');
  expect(result.data[0]!.status).toBe('pending');
  expect(result.data[0]!.use_summary?.review_status).toBe('rejected');
});
