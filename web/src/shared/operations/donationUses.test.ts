import { describe, expect, it, vi } from 'vitest';
import {
  normalizeDonationUse,
  normalizeUseSummary,
  donationDisplayStatus,
  reviewDonationUses,
  addDonationUses,
  getDonationUses,
  mutateDonationUse,
  checkDonationUse,
} from './donationUses';
import { readDonationDiscovery, startDonationDiscovery } from './donationDiscovery';
const version = (number: string, status: string) => ({
  credential_id: '8',
  credential_version: number,
  grant_revision: number,
  status,
  review_note: 'Visible decision',
  reviewed_at: null,
  expected_review_revision: 'body-' + number,
  discovery_source_id: null,
  discovery_source_revision: null,
  display_head: 'head-' + number,
  display_tail: 'tail',
  review: { required: true, revision: 'body-' + number, material_available: true },
  discovery: null,
});
const use = {
  id: '6',
  donation_id: '3',
  donation_key_id: '4',
  endpoint_key_id: '5',
  native_service: 'responses',
  enabled: true,
  discovery_enabled: false,
  revision: '9',
  approved: version('1', 'approved'),
  pending: version('2', 'pending'),
  latest: version('2', 'pending'),
  health: {
    failure_streak: '2',
    failure_disabled: false,
    retry_after_until: null,
    backoff_retry_at: null,
  },
  capabilities: {
    can_review: true,
    can_manage: false,
    can_reset_failures: true,
    can_discover: false,
    can_bind: true,
    unavailable_reason: null,
  },
};
const response = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
describe('versioned donation uses', () => {
  it('preserves effective, default and donated snapshot URLs and independent override authority', () => {
    const row = normalizeDonationUse({
      ...use,
      native_service: 'rerank',
      rerank_path_override: '',
      effective_rerank_path: '',
      effective_rerank_url: 'https://api.example/v1/rerank',
      default_rerank_url: 'https://api.example/v1/rerank',
      approved: {
        ...version('1', 'approved'),
        rerank_path: '/donated/reranks',
        rerank_url: 'https://api.example/donated/reranks',
      },
      capabilities: { ...use.capabilities, can_edit_rerank_path: true },
    });
    expect(row).toMatchObject({
      rerank_path_override: '',
      effective_rerank_path: '',
      effective_rerank_url: 'https://api.example/v1/rerank',
      default_rerank_url: 'https://api.example/v1/rerank',
      approved: {
        rerank_path: '/donated/reranks',
        rerank_url: 'https://api.example/donated/reranks',
      },
      capabilities: { can_edit_rerank_path: true },
    });
    expect(
      normalizeDonationUse({ ...use, rerank_path_override: null }).rerank_path_override,
    ).toBeNull();
  });
  it.each([
    ['owner', 'patch', '/api/donations/3/uses/6/status'],
    ['admin', 'patch', '/admin/api/donations/3/uses/6/status'],
    ['steward', 'patch', '/api/steward/donations/3/uses/6/status'],
    ['owner', 'withdraw', '/api/donations/3/uses/6/pending/status'],
    ['steward', 'reset', '/api/steward/donations/3/uses/6/failure-streak-reset/status'],
    ['admin', 'release_rate_limit', '/admin/api/donations/3/uses/6/rate-limit-release/status'],
  ] as const)(
    'checks the original %s %s receipt without calling its write route',
    async (role, action, url) => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(response({ status: 'not_recorded' }));
      vi.stubGlobal('fetch', request);
      const key = 'Z'.repeat(22);
      const input = {
        expected_revision: '9',
        ...(action === 'patch'
          ? role === 'owner'
            ? { enabled: false }
            : { rerank_path_override: null }
          : {}),
      };
      const signal = new AbortController().signal;
      expect((await checkDonationUse(role, '3', '6', action, input, key, signal)).status).toBe(
        'not_recorded',
      );
      expect(request).toHaveBeenCalledTimes(1);
      const [path, options] = request.mock.calls[0]!;
      expect(path).toBe(url);
      expect(options?.method).toBe('POST');
      expect(JSON.parse(String(options?.body))).toEqual(input);
      expect(new Headers(options?.headers).get('Idempotency-Key')).toBe(key);
    },
  );

  it('requires an exact reset receipt before returning a recovered result', async () => {
    const details = {
      use_id: '6',
      native_service: 'responses',
      status: 'reset',
      failure_streak_before: '42',
    };
    const request = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', request);
    const check = () =>
      checkDonationUse('owner', '3', '6', 'reset', { expected_revision: '9' }, 'k'.repeat(22));
    for (const value of [
      { status: 'applied' },
      { status: 'bad' },
      null,
      { status: 'applied', failure_reset: { ...details, use_id: '7' } },
    ]) {
      request.mockResolvedValueOnce(response(value));
      await expect(check()).rejects.toMatchObject({ code: 'invalid_response' });
    }
    request.mockResolvedValueOnce(response({ status: 'applied', failure_reset: details }));
    expect((await check()).failure_reset).toMatchObject(details);
    request.mockResolvedValueOnce(response({ status: 'superseded', failure_reset: details }));
    expect((await check()).failure_reset).toBeUndefined();
  });
  it('preserves optional service recovery details through reads and reset receipts', async () => {
    const details = {
      use_id: '6',
      native_service: 'responses',
      status: 'reset',
      failure_streak_before: '12',
      failure_disabled_before: true,
      retry_after_until: 2000000000,
      backoff_retry_at: 2000000060,
      manually_disabled: true,
    };
    expect(normalizeDonationUse({ ...use, failure_reset: details }).failure_reset).toEqual(details);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ ...use, failure_reset: details })));
    const receipt = await mutateDonationUse(
      'admin',
      '3',
      '6',
      'reset',
      { expected_revision: '9' },
      'A'.repeat(22),
    );
    expect(receipt.failure_reset).toEqual(details);
  });
  it('keeps approved and pending material distinct without borrowing a missing version', () => {
    const row = normalizeDonationUse(use);
    expect(row.approved?.display_head).toBe('head-1');
    expect(row.pending?.display_head).toBe('head-2');
    expect(row.approved?.expected_review_revision).toBe('body-1');
    expect(normalizeDonationUse({ ...use, approved: null }).approved).toBeNull();
    expect(row.capabilities.can_manage).toBe(false);
  });
  it('accepts a hidden or removed endpoint key without borrowing owner information', () => {
    const row = normalizeDonationUse({ ...use, endpoint_key_id: null, health: null });
    expect(row.endpoint_key_id).toBeNull();
    expect(row.pending?.display_head).toBe('head-2');
  });
  it('sends stable use CAS and the pending body revision and preserves partial batch failures', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      response({
        results: [
          { use_id: '6', ok: true },
          { use_id: '7', ok: false, error: { code: 'conflict', message: 'Version changed' } },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const items = [
      {
        use_id: '6',
        expected_revision: '9',
        expected_review_revision: 'body-2',
        decision: 'approve' as const,
        review_note: 'Checked',
      },
    ];
    const result = await reviewDonationUses('admin', '3', items, 'ABCDEFGHIJKLMNOPQRSTUV');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ items });
    expect(result).toEqual([
      { use_id: '6', ok: true },
      { use_id: '7', ok: false, error: { code: 'conflict', message: 'Version changed' } },
    ]);
  });
  it('adds explicit services on the existing member with exact grant and use revisions and reads only that key', async () => {
    const input = {
      expected_revision: '2',
      donation_key_id: '4',
      credential_id: '8',
      credential_version: '3',
      grant_revision: '5',
      items: [
        { native_service: 'responses' as const, expected_revision: '9' },
        { native_service: 'embeddings' as const, expected_revision: null },
      ],
      discovery_source_id: null,
      discovery_source_revision: null,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response({
          donation_revision: '3',
          uses: [
            { id: '6', revision: '10', native_service: 'responses' },
            { id: '7', revision: '1', native_service: 'embeddings' },
          ],
        }),
      )
      .mockResolvedValueOnce(
        response({
          data: [],
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    await addDonationUses('3', input, 'ABCDEFGHIJKLMNOPQRSTUV');
    await getDonationUses('owner', '3', '1', 20, '', undefined, '4');
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/donations/3/uses');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual(input);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      '/api/donations/3/uses?page=1&page_size=20&donation_key_id=4',
    );
  });
  it.each(['owner', 'admin', 'steward'] as const)(
    'reads only the visible member group for %s',
    async (role) => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        response({
          data: [],
          next_cursor: null,
          pagination: { page: '1', page_size: 100, total_items: '0', total_pages: '1' },
        }),
      );
      vi.stubGlobal('fetch', fetchMock);
      await getDonationUses(role, '3', '1', 100, '', undefined, ['7', '14', '9']);
      const prefix = { owner: '/api', admin: '/admin/api', steward: '/api/steward' }[role];
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
        prefix + '/donations/3/uses?page=1&page_size=100&donation_key_ids=7%2C14%2C9',
      );
    },
  );
  it('pins discovery refresh and polling to one approved use without changing charity model scope', async () => {
    const checking = {
      state: 'checking',
      revision: '4',
      result: null,
      safe_class: 'none',
      observed_at: 1700000000,
      count: null,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({ operation_id: 'op_' + 'A'.repeat(22), evidence: checking }))
      .mockResolvedValue(response(checking));
    vi.stubGlobal('fetch', fetchMock);
    const ref = { donation_id: '3', key_id: '4', use_id: '6', expected_revision: '9' };
    await startDonationDiscovery('steward', ref, 'ABCDEFGHIJKLMNOPQRSTUV', '20');
    await readDonationDiscovery('steward', ref, '20');
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      '/api/steward/donations/3/keys/4/models/refresh?charity_model_id=20',
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      use_id: '6',
      expected_revision: '9',
    });
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      '/api/steward/donations/3/keys/4/models/discovery?use_id=6&expected_revision=9&charity_model_id=20',
    );
  });
});

it('keeps review summaries separate from actual terminal status and retains an approved version after replacement rejection', () => {
  const rejected = normalizeUseSummary({
    total: '2',
    pending: '0',
    approved: '0',
    rejected: '2',
    withdrawn: '0',
    review_status: 'rejected',
  });
  expect(donationDisplayStatus('pending', rejected)).toBe('rejected');
  expect(donationDisplayStatus('expired', rejected)).toBe('expired');
  const retained = normalizeUseSummary({
    total: '2',
    pending: '0',
    approved: '2',
    rejected: '1',
    withdrawn: '0',
    review_status: 'approved',
  });
  expect(donationDisplayStatus('pending', retained)).toBe('approved');
  expect(donationDisplayStatus('deleted', retained)).toBe('deleted');
  expect(
    donationDisplayStatus('approved', {
      ...retained,
      pending: '1',
      review_status: 'approved_pending',
    }),
  ).toBe('approved_pending');
});
