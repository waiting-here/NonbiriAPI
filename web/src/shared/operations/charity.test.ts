import { defaultBindingServices } from '../nativeServices';
import { chatProjection, unboundCandidate } from '../../../test/fixtures/resourceScopes';
import { describe, expect, it, vi } from 'vitest';
import {
  addManagedBindings,
  getManagedBindings,
  normalizeAdminCharityModel,
  normalizeAdminDonation,
  normalizeManagedKey,
  normalizeCharityBindingCandidate,
  normalizeStewardCharityModel,
  normalizeStewardDonation,
  suggestedBindingServices,
} from './charity';

describe('managed key routing fields', () => {
  it('reads shared queue configuration while preserving legacy and deleted-key projections', () => {
    const current = { ...managedKey, max_concurrency: 2, max_rpm: 30 };
    expect(normalizeManagedKey(current, 'legacy receipt', 'admin')).toMatchObject({
      concurrency_overflow: 'reject',
      rpm_overflow: 'reject',
      concurrency_queue_limit: 0,
      rpm_queue_limit: 0,
    });
    expect(
      normalizeManagedKey(
        { ...current, rpm_overflow: 'queue', rpm_queue_limit: 8 },
        'key',
        'steward',
      ),
    ).toMatchObject({ concurrency_overflow: 'reject', rpm_overflow: 'queue', rpm_queue_limit: 8 });
    expect(
      normalizeManagedKey(
        {
          ...current,
          max_concurrency: null,
          max_rpm: null,
          concurrency_overflow: null,
          rpm_overflow: null,
          concurrency_queue_limit: null,
          rpm_queue_limit: null,
        },
        'deleted key',
        'admin',
      ),
    ).toMatchObject({
      max_concurrency: null,
      max_rpm: null,
      concurrency_overflow: null,
      rpm_queue_limit: null,
    });
  });
  it('preserves cooldown seconds and the current shared limit revision', () => {
    const key = normalizeManagedKey(
      {
        ...managedKey,
        charity_state: 'rate_limited',
        rate_limited_until: 1_900_000_000,
        key_limits_revision: '8',
      },
      'key',
      'admin',
    );
    expect(key).toMatchObject({
      charity_state: 'rate_limited',
      rate_limited_until: 1_900_000_000,
      key_limits_revision: '8',
    });
    expect(normalizeManagedKey(managedKey, 'legacy receipt', 'admin')).toMatchObject({
      rate_limited_until: null,
      key_limits_revision: null,
    });
    for (const value of ['1900000000', -1, 1.5])
      expect(() =>
        normalizeManagedKey({ ...managedKey, rate_limited_until: value }, 'key', 'admin'),
      ).toThrow();
    for (const value of ['0', 2, '-1'])
      expect(() =>
        normalizeManagedKey({ ...managedKey, key_limits_revision: value }, 'key', 'admin'),
      ).toThrow();
  });
});

const common = {
  id: '1',
  status: 'pending',
  revision: '1',
  handling: {
    state: 'pending',
    revision: '1',
    processed_at: null,
    processed_by_role: null,
    closed_at: null,
    closed_reason: null,
  },
  description: 'Donor-safe description',
  review_result: null,
  keys: [],
  reviewer: null,
  created_at: 1,
  updated_at: 1,
};

describe('historical terminal donation handling', () => {
  it('keeps closed details readable without inventing a timestamp or reason', () => {
    for (const [status, reason] of [
      ['rejected', 'rejected'],
      ['expired', 'expired'],
      ['deleted', null],
    ]) {
      const value = {
        ...common,
        status,
        owner: null,
        handling: { ...common.handling, state: 'closed', closed_reason: reason },
      };
      for (const normalize of [normalizeAdminDonation, normalizeStewardDonation]) {
        expect(normalize(value).handling).toMatchObject({
          state: 'closed',
          revision: '1',
          closed_at: null,
          closed_reason: reason,
        });
      }
    }
  });
});

const bindingSourceFixture = {
  connector_type: 'openai-compatible',
  canonical_base_url: 'https://example.test/v1',
  display_head: 'A'.repeat(16),
  display_tail: 'Z'.repeat(16),
};

const bindingDTO = (sourceTypes: unknown) => ({
  targets: [],
  id: '31',
  ord: 0,
  donation_key_id: '21',
  donation_id: '11',
  source: bindingSourceFixture,
  upstream_model_id: 'model-without-sources',
  source_types: sourceTypes,
});

const candidateDTO = (sourceTypes: unknown) => ({
  ...chatProjection,
  ...unboundCandidate,
  donation_key_id: '21',
  donation_id: '11',
  source: bindingSourceFixture,
  upstream_model_id: 'model-without-sources',
  source_types: sourceTypes,
});

describe.each([normalizeAdminDonation, normalizeStewardDonation])(
  'terminal donation review',
  (normalize) => {
    it.each(['expired', 'deleted'])(
      'preserves absent, automatic and manual reviews for %s',
      (status) => {
        const review = { decision: 'approve', reason: '', reviewed_at: 1 };
        for (const fields of [
          { reviewer: null, review_result: null },
          { reviewer: null, review_result: review },
          {
            reviewer: { role: 'admin', user_id: '2' },
            review_result: { ...review, reason: 'accepted' },
          },
          { reviewer: { role: 'steward', user_id: null }, review_result: review },
        ]) {
          const out = normalize({ ...common, owner: null, status, ...fields });
          expect(out.review_result).toEqual(fields.review_result);
          expect(out.reviewer).toEqual(fields.reviewer);
        }
      },
    );

    it('preserves historical approval fields without promoting a pending receipt', () => {
      const review = {
        decision: 'approve',
        reason: 'Earlier approval\nOriginal receipt note',
        reviewed_at: 1,
      };
      const out = normalize({
        ...common,
        owner: null,
        status: 'pending',
        review_result: review,
        reviewer: { role: 'steward', user_id: null },
      });
      expect(out.status).toBe('pending');
      expect(out.review_result).toEqual(review);
      expect(out.reviewer).toEqual({ role: 'steward', user_id: null });
      expect(() =>
        normalize({ ...common, owner: null, review_result: { ...review, reason: 7 } }),
      ).toThrow();
    });
  },
);

const model = {
  recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
  effective_discount: { source: 'fixed', percent: 10, next_change_at: null },
  server_now: 1800000000,

  model_types: ['chat_completions', 'embeddings'],
  id: '1',
  provider: 'provider',
  model: 'model',
  full_name: '[公益]provider/model',
  enabled: true,
  allowed_levels: [1, 2, 3, 4, 5],
  public_description: '',
  token_reserve_credits: null,
  pricing: { mode: 'per_request', user_price: '1', donor_reward: '0' },
  discount: { enabled: true, percent: 10, start_at: null, end_at: null },
  transport_rule: 'passthrough',
  cloudflare_proxy_enabled: false,
  cloudflare_proxy_mode: 'direct',
  flatten_tool_calls: false,
  revision: '1',
  binding_revision: '0',
  binding_count: '0',
  rolling_success: { sample_count: '0', success_count: '0', percent: null },
  created_at: 1,
  updated_at: 1,
};

it('decodes historical model receipts without relabeling their recorded level mask', () => {
  const historical = normalizeAdminCharityModel({ ...model, allowed_levels: [5] });
  expect(historical.is_mainstream).toBe(false);
  expect(historical.excluded_request_fields).toEqual([]);
  expect(historical.allowed_levels).toEqual([5]);
});

const managedKey = {
  id: '11',
  binding_count: '0',
  idle: true,
  endpoint_key_id: '21',
  display_head: 'A'.repeat(16),
  display_tail: 'Z'.repeat(16),
  safe_source: {
    kind: 'mainstream',
    channel_id: `mch_${'A'.repeat(22)}`,
    name: 'Frozen channel',
    channel_revision: '1',
    category: 'subscription',
    connector_type: 'openai-compatible',
    base_url: 'https://example.test/v1',
  },
  physical_enabled: true,
  charity_state: 'available',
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
  authorized_expires_at: null,
  expires_at: 100,
  failure_disable_threshold: '10',
  smart_backoff: null,
  streak: { generation: '1', count: '0', failure_disabled: false },
  ended_reason: null,
  safe_note: '',
};

describe('role-safe charity wire', () => {
  it.each(['admin', 'steward', 'level5'])(
    'accepts an optional manual review reason from %s',
    (role) => {
      const reviewed = {
        ...common,
        status: 'approved',
        review_result: { decision: 'approve', reason: '', reviewed_at: 2 },
        reviewer: { user_id: '2', role },
      };
      const expected = role === 'level5' ? 'steward' : role;
      expect(normalizeAdminDonation({ ...reviewed, owner: null }).reviewer?.role).toBe(expected);
      expect(
        normalizeStewardDonation({
          ...reviewed,
          owner: { user_id: '2', discord_id: 'steward-discord', display_name: 'Owner' },
        }).reviewer?.role,
      ).toBe(expected);
      expect(
        normalizeAdminDonation({ ...reviewed, owner: null, review_result: null }).review_result,
      ).toBeNull();
    },
  );

  it('accepts deidentified and full owner projections in management views', () => {
    expect(normalizeAdminDonation({ ...common, owner: null }).owner).toBeNull();
    expect(
      normalizeStewardDonation({
        ...common,
        owner: { user_id: '2', discord_id: 'steward-discord', display_name: 'Owner' },
      }).owner,
    ).toEqual({ user_id: '2', discord_id: 'steward-discord', display_name: 'Owner' });
    expect(normalizeStewardDonation({ ...common, owner: null }).owner).toBeNull();
  });

  it('projects only allowed donation fields and requires complete non-null owners', () => {
    expect(normalizeAdminDonation({ ...common, owner: null, secret: 'sk-never-project' })).toEqual(
      normalizeAdminDonation({ ...common, owner: null }),
    );
    expect(
      normalizeStewardDonation({
        ...common,
        owner: { user_id: '2', display_name: 'Owner', discord_id: 'private' },
      }).owner?.discord_id,
    ).toBe('private');
    expect(
      normalizeStewardDonation({
        ...common,
        owner: { user_id: '2', display_name: 'Owner', discord_id: 'private', email: 'secret' },
      }),
    ).not.toHaveProperty('owner.email');
    expect(() =>
      normalizeAdminDonation({ ...common, owner: { user_id: '2', display_name: 'Owner' } }),
    ).toThrow(/invalid managed donation owner/i);
    // Expiry belongs to each key; the donation itself has no expires_at field.
    expect(normalizeAdminDonation({ ...common, owner: null, expires_at: null })).toEqual(
      normalizeAdminDonation({ ...common, owner: null }),
    );
  });

  it('keeps full management provenance and enforces the donor expiry ceiling', () => {
    const adminSource = {
      ...managedKey.safe_source,
      channel_revision: '3',
      category: 'subscription',
    };
    const admin = normalizeAdminDonation({
      ...common,
      keys: [{ ...managedKey, safe_source: adminSource }],
      owner: null,
    });
    expect(admin.keys[0]).toMatchObject({
      display_head: 'A'.repeat(16),
      authorized_expires_at: null,
      expires_at: 100,
      safe_source: { kind: 'mainstream', channel_revision: '3', category: 'subscription' },
    });

    const stewardOwner = { user_id: '2', discord_id: 'steward-discord', display_name: 'Owner' };
    expect(
      normalizeStewardDonation({ ...common, keys: [managedKey], owner: stewardOwner }).keys[0]
        .safe_source,
    ).toMatchObject({ channel_revision: '1', category: 'subscription' });
    expect(
      normalizeStewardDonation({
        ...common,
        keys: [{ ...managedKey, safe_source: adminSource }],
        owner: stewardOwner,
      }).keys[0]?.safe_source,
    ).toMatchObject({ channel_revision: '3', category: 'subscription' });
    expect(() =>
      normalizeAdminDonation({
        ...common,
        keys: [
          {
            ...managedKey,
            safe_source: adminSource,
            authorized_expires_at: 99,
            expires_at: 100,
          },
        ],
        owner: null,
      }),
    ).toThrow(/expiry authorization/i);
    expect(() =>
      normalizeAdminDonation({
        ...common,
        keys: [{ ...managedKey, safe_source: adminSource, ended_reason: 'unknown' }],
        owner: null,
      }),
    ).toThrow(/ended reason/i);
  });

  it('preserves multiple steward keys and an absent endpoint snapshot', () => {
    const result = normalizeStewardDonation({
      ...common,
      keys: [
        managedKey,
        {
          ...managedKey,
          id: '12',
          endpoint_key_id: null,
          safe_source: {
            kind: 'custom',
            connector_type: 'anthropic-compatible',
            base_url: 'https://custom.example.test/v1',
          },
        },
      ],
      owner: { user_id: '2', discord_id: null, display_name: 'Owner' },
    });
    expect(result.keys.map((key) => [key.id, key.endpoint_key_id])).toEqual([
      ['11', '21'],
      ['12', null],
    ]);
  });

  it('accepts an automatic mainstream approval with an empty system review reason', () => {
    const adminSource = {
      ...managedKey.safe_source,
      channel_revision: '3',
      category: 'subscription',
    };
    const result = normalizeAdminDonation({
      ...common,
      status: 'approved',
      review_result: { decision: 'approve', reason: '', reviewed_at: 1 },
      reviewer: null,
      keys: [{ ...managedKey, safe_source: adminSource }],
      owner: null,
    });
    expect(result.review_result).toEqual({ decision: 'approve', reason: '', reviewed_at: 1 });
  });

  it('accepts a clock-expired key before lifecycle cleanup records its terminal reason', () => {
    const result = normalizeStewardDonation({
      ...common,
      status: 'approved',
      review_result: { decision: 'approve', reason: 'accepted', reviewed_at: 1 },
      reviewer: { user_id: '9', role: 'admin' },
      keys: [{ ...managedKey, charity_state: 'expired', ended_reason: null }],
      owner: { user_id: '2', discord_id: 'steward-discord', display_name: 'Owner' },
    });
    expect(result.keys[0]).toMatchObject({ charity_state: 'expired', ended_reason: null });
  });
});

describe('charity model wire', () => {
  it('validates sorted level access and canonicalizes public description line endings', () => {
    expect(
      normalizeAdminCharityModel({
        ...model,
        allowed_levels: [1, 3, 5],
        public_description: 'First\r\nSecond\t<b>literal</b>',
      }),
    ).toMatchObject({
      allowed_levels: [1, 3, 5],
      public_description: 'First\nSecond\t<b>literal</b>',
    });
    for (const allowed_levels of [[0], [7], [1, 1], [2, 1]]) {
      expect(() => normalizeAdminCharityModel({ ...model, allowed_levels })).toThrow(
        /allowed levels/i,
      );
    }
    expect(() => normalizeAdminCharityModel({ ...model, allowed_levels: null })).toThrow(
      /allowed levels/i,
    );
    expect(() => normalizeAdminCharityModel({ ...model, allowed_levels: undefined })).toThrow(
      /allowed levels/i,
    );
  });

  it('enforces public description code point, byte, and control character limits', () => {
    expect(
      normalizeAdminCharityModel({ ...model, public_description: '😀'.repeat(1_024) })
        .public_description,
    ).toHaveLength(2_048);
    expect(() =>
      normalizeAdminCharityModel({ ...model, public_description: 'a'.repeat(1_025) }),
    ).toThrow(/public description/i);
    expect(() =>
      normalizeAdminCharityModel({ ...model, public_description: '😀'.repeat(1_025) }),
    ).toThrow(/public description/i);
    for (const control of ['\0', '\r', '\u000b', '\u007f', '\u0085']) {
      expect(() =>
        normalizeAdminCharityModel({ ...model, public_description: `safe${control}text` }),
      ).toThrow(/public description/i);
    }
    expect(() => normalizeAdminCharityModel({ ...model, public_description: null })).toThrow(
      /public description/i,
    );
    expect(() => normalizeAdminCharityModel({ ...model, public_description: undefined })).toThrow(
      /public description/i,
    );
  });

  it('strips private model fields while accepting an empty public description', () => {
    expect(normalizeStewardCharityModel(model).public_description).toBe('');
    expect(normalizeAdminCharityModel({ ...model, secret: 'upstream-key' })).toEqual(
      normalizeAdminCharityModel(model),
    );
  });

  it('accepts the prefixed 133-rune model name and initial binding revision', () => {
    const provider = '😀'.repeat(64);
    const modelName = '🧪'.repeat(64);
    const fullName = `[公益]${provider}/${modelName}`;

    expect(Array.from(fullName)).toHaveLength(133);
    expect(new TextEncoder().encode(fullName)).toHaveLength(521);
    expect(
      normalizeAdminCharityModel({
        ...model,
        provider,
        model: modelName,
        full_name: fullName,
      }),
    ).toMatchObject({
      model_types: ['chat_completions', 'embeddings'],
      full_name: fullName,
      binding_revision: '0',
    });
    expect(normalizeStewardCharityModel(model)).toMatchObject({
      model_types: ['chat_completions', 'embeddings'],
      full_name: '[公益]provider/model',
      binding_revision: '0',
    });
    expect(() => normalizeAdminCharityModel({ ...model, full_name: 'provider/model' })).toThrow(
      /full name/i,
    );
  });

  it('accepts independent and equal discount bounds but rejects a reversed window', () => {
    for (const [start_at, end_at] of [
      [10, null],
      [null, 10],
      [10, 10],
      [null, null],
    ] as const) {
      expect(
        normalizeAdminCharityModel({
          ...model,
          discount: { ...model.discount, start_at, end_at },
        }).discount,
      ).toMatchObject({ start_at, end_at });
    }

    expect(() =>
      normalizeAdminCharityModel({
        ...model,
        discount: { ...model.discount, start_at: 11, end_at: 10 },
      }),
    ).toThrow(/discount window/i);
  });

  it('normalizes an optional per-token reserve without losing decimal precision', () => {
    for (const token_reserve_credits of [
      '9000000000000.001',
      '0',
      '0.000',
      '1.000',
      '1e3',
      '-1',
      1,
      '9000000000001',
    ]) {
      expect(() => normalizeAdminCharityModel({ ...model, token_reserve_credits })).toThrow(
        /token reserve credits/i,
      );
    }
    for (const token_reserve_credits of ['0.001', '0.01', '1.234']) {
      expect(
        normalizeAdminCharityModel({ ...model, token_reserve_credits }).token_reserve_credits,
      ).toBe(token_reserve_credits);
    }
    expect(
      normalizeAdminCharityModel({ ...model, token_reserve_credits: '9000000000000' })
        .token_reserve_credits,
    ).toBe('9000000000000');
    expect(
      normalizeStewardCharityModel({ ...model, token_reserve_credits: '1.234' })
        .token_reserve_credits,
    ).toBe('1.234');
    const legacyModel = Object.fromEntries(
      Object.entries(model).filter(([key]) => key !== 'token_reserve_credits'),
    );
    expect(normalizeAdminCharityModel(legacyModel).token_reserve_credits).toBeNull();
  });

  it('reads a stored binding write response before live health and routing guidance are attached', async () => {
    const binding = bindingDTO(['manual']);
    const target = {
      ...chatProjection,
      id: '51',
      revision: '1',
      donation_id: binding.donation_id,
      donation_key_id: binding.donation_key_id,
      upstream_model_id: binding.upstream_model_id,
      endpoint_id: '11',
      connector_type: 'openai-compatible',
      configuration_type: 'openai-compatible',
      base_url: binding.source.canonical_base_url,
      uses: [],
    };
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json(
        { bindings: [{ ...binding, targets: [target] }], binding_revision: '2' },
        { status: 201 },
      ),
    );
    vi.stubGlobal('fetch', fetch);
    const selection = {
      donation_key_id: binding.donation_key_id,
      upstream_model_id: binding.upstream_model_id,
    };
    const result = await addManagedBindings(
      'steward',
      '7',
      '1',
      [selection],
      'abcdefghijklmnopqrstuv',
    );
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      expected_binding_revision: '1',
      selections: [selection],
    });
    expect(result.bindings[0]?.targets[0]).toMatchObject({
      id: '51',
      native_services: ['chat_completions'],
    });
    expect(result.bindings[0]?.targets[0]?.availability).toBeUndefined();
    expect(result.bindings[0]?.targets[0]?.binding_guide).toBeUndefined();
  });

  it('accepts binding revision zero from the bindings API', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ bindings: [], binding_revision: '0' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(getManagedBindings('admin', '1')).resolves.toEqual({
      bindings: [],
      binding_revision: '0',
    });
  });

  it.each(['admin', 'steward'] as const)(
    'accepts an existing %s binding with no remaining catalogue sources',
    async (role) => {
      const binding = bindingDTO([]);
      const fetchMock = vi.fn<typeof fetch>(
        async () =>
          new Response(JSON.stringify({ bindings: [binding], binding_revision: '2' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      );
      vi.stubGlobal('fetch', fetchMock);

      await expect(getManagedBindings(role, '1')).resolves.toMatchObject({
        bindings: [{ id: '31', ord: 0, source_types: [] }],
        binding_revision: '2',
      });
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
        role === 'admin'
          ? '/admin/api/charity-models/1/bindings'
          : '/api/steward/charity-models/1/bindings',
      );
    },
  );

  it.each(['admin', 'steward'] as const)(
    'accepts absent, null and declared Gateway policies through %s binding reads',
    async (role) => {
      const policy = {
        adapter: 'anthropic_always_adaptive',
        efforts: ['low', 'max'],
        max_output_tokens: 128000,
        storage: 'omit_false',
        cache: 'anthropic',
      };
      const binding = bindingDTO([]);
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(
          async () =>
            new Response(
              JSON.stringify({
                bindings: [
                  binding,
                  { ...binding, id: '32', ord: 1, gateway_capabilities: null },
                  {
                    ...binding,
                    id: '33',
                    ord: 2,
                    source: { ...bindingSourceFixture, connector_type: 'ai-sdk-gateway-v3' },
                    gateway_capabilities: policy,
                  },
                ],
                binding_revision: '2',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        ),
      );
      const result = await getManagedBindings(role, '1');
      expect(result.bindings[0]).not.toHaveProperty('gateway_capabilities');
      expect(result.bindings[1]?.gateway_capabilities).toBeNull();
      expect(result.bindings[2]?.gateway_capabilities).toEqual(policy);
    },
  );

  it.each(['admin', 'steward'] as const)(
    'continues to reject unknown source types in %s bindings',
    async (role) => {
      const binding = bindingDTO(['catalogue-v3']);
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(
          async () =>
            new Response(JSON.stringify({ bindings: [binding], binding_revision: '2' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
        ),
      );

      await expect(getManagedBindings(role, '1')).rejects.toThrow(/source types/i);
    },
  );

  it('keeps candidate source lists nonempty and rejects unknown source types', () => {
    const candidate = candidateDTO([]);

    expect(() => normalizeCharityBindingCandidate(candidate, 'candidate')).toThrow(
      /candidate source types/i,
    );
    expect(() =>
      normalizeCharityBindingCandidate(candidateDTO(['catalogue-v3']), 'candidate'),
    ).toThrow(/candidate source types/i);
  });

  it('renders authorized bindings when another position is outside the steward scope', async () => {
    const binding = bindingDTO([]);
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({
              bindings: [binding, { ...bindingDTO(['manual']), id: '32', ord: 2 }],
              binding_revision: '2',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    );

    expect((await getManagedBindings('steward', '1')).bindings.map((row) => row.ord)).toEqual([
      0, 2,
    ]);
  });
});

it.each([
  'openai-compatible',
  'openai-chat-completions',
  'openai-responses',
  'openai-decisions',
] as const)('preselects only compatible Chat for a new %s binding', (connector_type) => {
  const native_services = ['chat_completions', 'responses', 'embeddings'] as const;
  const routes = [
    { operation: 'chat_completions', native_service: 'chat_completions', mode: 'native' },
    { operation: 'responses', native_service: 'responses', mode: 'native' },
  ];
  const candidate = normalizeCharityBindingCandidate(
    {
      ...candidateDTO(['automatic']),
      source: { ...candidateDTO(['automatic']).source, connector_type },
      native_services,
      binding_guide: {
        interfaces: ['chat_completions', 'responses'],
        routes,
        services: native_services.map((native_service) => ({ native_service })),
      },
    },
    'candidate',
  );
  expect(suggestedBindingServices(candidate)).toEqual(['chat_completions']);
  expect(
    suggestedBindingServices({
      ...candidate,
      binding_guide: {
        ...candidate.binding_guide!,
        routes: candidate.binding_guide!.routes.slice(1),
      },
    }),
  ).toEqual([]);
  expect(defaultBindingServices(connector_type, ['responses'])).toEqual([]);
  expect(candidate.native_services).toEqual(native_services);
});

it('preserves native service defaults on other connectors', () => {
  expect(defaultBindingServices('anthropic-compatible', ['anthropic_messages'])).toEqual([
    'anthropic_messages',
  ]);
});
