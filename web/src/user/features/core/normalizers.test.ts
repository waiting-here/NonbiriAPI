import { channelPreset } from '../../../../test/fixtures/resourceScopes';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canonicalCandidateFilters,
  normalizeBindingsResponse,
  normalizeBindingTarget,
  normalizeCallerKeyAuthority,
  normalizeCallerKeySecret,
  normalizeCatalogView,
  normalizeDiscoveryAccepted,
  normalizeEndpoint,
  normalizeEndpointCreateOptions,
  normalizeEndpointOrigin,
  normalizeEndpointKey,
  normalizeHomeAnnouncementPage,
  normalizeHomeCheckinResult,
  normalizeHomeCheckinStatus,
  normalizeHomeGameSummary,
  normalizeManualUpdateResponse,
  normalizeModel,
  normalizeUserEnvelope,
  validateEndpointSecret,
  validateLogicalName,
  validateManualValue,
  validatePersonalProviderName,
  validateResourceId,
} from './normalizers';

function jsonFixture(path: string): unknown {
  return JSON.parse(readFileSync(resolve(process.cwd(), '..', path), 'utf8')) as unknown;
}

describe('core wire normalizers', () => {
  it('reads queue settings and keeps old key receipts readable with rejection defaults', () => {
    const key = jsonFixture('internal/resources/testdata/endpoint_key.json') as Record<
      string,
      unknown
    >;
    const legacy = { ...key };
    for (const field of [
      'concurrency_overflow',
      'rpm_overflow',
      'concurrency_queue_limit',
      'rpm_queue_limit',
    ])
      delete legacy[field];
    expect(normalizeEndpointKey(legacy)).toMatchObject({
      concurrency_overflow: 'reject',
      rpm_overflow: 'reject',
      concurrency_queue_limit: 0,
      rpm_queue_limit: 0,
    });
    expect(
      normalizeEndpointKey({
        ...key,
        concurrency_overflow: 'queue',
        concurrency_queue_limit: 2_147_483_647,
        rpm_overflow: 'reject',
        rpm_queue_limit: 0,
      }),
    ).toMatchObject({ concurrency_overflow: 'queue', concurrency_queue_limit: 2_147_483_647 });
  });
  it.each(['ai-sdk-gateway-v3', 'ai-sdk-gateway-v4'] as const)(
    'preserves %s and the complete native base URL',
    (connector_type) => {
      const endpoint = jsonFixture('internal/resources/testdata/endpoint.json') as Record<
        string,
        unknown
      >;
      const base_url = 'https://gateway.example.test/custom/native';
      expect(normalizeEndpoint({ ...endpoint, connector_type, base_url })).toMatchObject({
        connector_type,
        base_url,
      });
      expect(
        normalizeEndpointCreateOptions({
          native_service_options: [],
          base_connector_types: [connector_type],
          mainstream_channels: [],
        }).base_connector_types,
      ).toEqual([connector_type]);
    },
  );

  it('preserves the optional server role policy in models and affected-model projections', () => {
    const raw = jsonFixture('internal/resources/testdata/manual_update.json') as {
      affected_models: { model: Record<string, unknown> }[];
    };
    const role_policy = {
      default_action: 'native',
      rules: { developer: 'system', custom: 'reject' },
    };
    const model = { ...raw.affected_models[0].model, role_policy };
    expect(normalizeModel(model).role_policy).toEqual(role_policy);
    raw.affected_models[0].model = model;
    expect(normalizeManualUpdateResponse(raw).affected_models[0].model.role_policy).toEqual(
      role_policy,
    );
  });

  it('keeps charity visibility independent and strips private restriction details', () => {
    const raw = jsonFixture('internal/auth/testdata/user_envelope.json') as {
      user: Record<string, unknown>;
    };
    const restriction = {
      kind: 'ban',
      reason_code: 'charity_rpm',
      reason: 'Rate limit exceeded.',
      started_at: 1_700_000_000,
      ends_at: null,
    };
    const user = {
      ...raw.user,
      charity_profile_public: true,
      automatic_restrictions: [restriction],
    };
    const parsed = normalizeUserEnvelope({ user }).user;
    expect(parsed.charity_profile_public).toBe(true);
    expect(parsed.game_profile_public).toBe(false);
    expect(parsed.automatic_restrictions).toEqual([restriction]);
    // The account DTO exposes restriction state; evidence is never part of this projection.
    const projected = normalizeUserEnvelope({
      user: {
        ...user,
        automatic_restrictions: [{ ...restriction, evidence: [] }],
      },
    }).user.automatic_restrictions;
    expect(projected).toEqual([restriction]);
    expect(projected[0]).not.toHaveProperty('evidence');
    for (const automatic_restrictions of [
      [restriction, restriction],
      [{ ...restriction, kind: 'deduction' }],
    ]) {
      expect(() => normalizeUserEnvelope({ user: { ...user, automatic_restrictions } })).toThrow(
        /restriction/i,
      );
    }
  });

  it.each(Array.from({ length: 16 }, (_, value) => value))(
    'accepts a 32-byte CallerKey with final data nibble %i',
    (value) => {
      const bytes = Buffer.alloc(32, 255);
      bytes[31] = value;
      const body = bytes.toString('base64url');
      const secret = `nbk_${body}`;
      const metadata = {
        display: `nbk_${body.slice(0, 4)}…${body.slice(-4)}`,
        created_at: 1_700_000_000,
        updated_at: 1_700_000_000,
        generation: '2',
      };
      expect(normalizeCallerKeySecret({ secret, metadata }, '1')).toEqual({ secret, metadata });
    },
  );

  it.each(['frozen', 'unavailable'])(
    'exposes a %s Discord session to the account shell',
    (discord_access) => {
      const raw = jsonFixture('internal/auth/testdata/user_envelope.json') as {
        user: Record<string, unknown>;
      };
      const result = normalizeUserEnvelope({ user: { ...raw.user, discord_access } });
      expect(result.user.discord_access).toBe(discord_access);
    },
  );

  it('keeps fractional negative balances valid in both wallets', () => {
    const raw = jsonFixture('internal/auth/testdata/user_envelope.json') as {
      user: Record<string, unknown>;
    };
    const value = normalizeUserEnvelope({
      user: { ...raw.user, balance: '-0.001', game_balance: '-0.007' },
    });
    expect(value.user.balance).toBe('-0.001');
    expect(value.user.game_balance).toBe('-0.007');
  });

  it('accepts the backend canonical fixtures without converting exact decimals', () => {
    const endpoint = normalizeEndpoint(jsonFixture('internal/resources/testdata/endpoint.json'));
    const key = normalizeEndpointKey(jsonFixture('internal/resources/testdata/endpoint_key.json'));
    const user = normalizeUserEnvelope(jsonFixture('internal/auth/testdata/user_envelope.json'));

    const source = jsonFixture('internal/resources/testdata/bindings.json') as {
      bindings: Record<string, unknown>[];
      binding_revision: string;
    };
    const group = normalizeBindingsResponse({
      ...source,
      bindings: source.bindings.map((binding) => ({
        ...binding,
        native_services: 'irrelevant group extension',
      })),
    }).bindings[0]!;
    expect(group).not.toHaveProperty('native_services');
    expect(group.targets[0]).toMatchObject({
      native_services: ['chat_completions', 'responses'],
      credential_id: '7',
    });
    expect(endpoint).toMatchObject({ id: '11', revision: '3', key_count: '2' });
    expect(normalizeEndpoint({ ...endpoint, rerank_url: undefined })).toMatchObject({
      id: '11',
      rerank_path_configurable: true,
    });
    expect(endpoint.origin).toEqual({ kind: 'custom' });
    expect(key).toMatchObject({ id: '21', endpoint_id: '11', revision: '4' });
    expect(user.user.usage.total_requests).toBe('340282366920938463463374607431768211455');
    expect(user.user).toMatchObject({
      global_rpm_limit: null,
      effective_global_rpm_limit: '60',
      light_rpm_limit: null,
      effective_light_rpm_limit: '30',
      light_concurrency_limit: null,
      effective_light_concurrency_limit: '15',
    });
  });

  it('decodes home check-in fields without numeric conversion', () => {
    const maximum = '340282366920938463463374607431768211.455';
    expect(normalizeHomeCheckinStatus({ enabled: false })).toEqual({
      enabled: false,
      mutually_exclusive: false,
      blocked_by_other_checkin: false,
    });
    expect(normalizeHomeCheckinStatus({ enabled: false, mutually_exclusive: true })).toEqual({
      enabled: false,
      mutually_exclusive: true,
      blocked_by_other_checkin: false,
    });
    expect(
      normalizeHomeCheckinStatus({
        enabled: true,
        asset_type: 'general',
        checked_in_today: false,
        balance: '-1.5',
        award_min: '0',
        award_max: maximum,
        balance_cap: maximum,
      }),
    ).toMatchObject({
      award_max: maximum,
      balance_cap: maximum,
      mutually_exclusive: false,
      blocked_by_other_checkin: false,
    });
    expect(
      normalizeHomeCheckinStatus({
        enabled: true,
        asset_type: 'game',
        checked_in_today: false,
        balance: '1',
        award_min: '0',
        award_max: '2',
        balance_cap: '0',
        mutually_exclusive: true,
        blocked_by_other_checkin: true,
      }),
    ).toMatchObject({ mutually_exclusive: true, blocked_by_other_checkin: true });
    expect(
      normalizeHomeCheckinResult({ asset_type: 'general', award: maximum, balance: '-1.5' }),
    ).toEqual({
      asset_type: 'general',
      award: maximum,
      balance: '-1.5',
    });

    expect(normalizeHomeCheckinStatus({ enabled: false, reason: 'hidden' })).toEqual(
      normalizeHomeCheckinStatus({ enabled: false }),
    );
    expect(() =>
      normalizeHomeCheckinStatus({ enabled: false, mutually_exclusive: 'true' }),
    ).toThrow(/mutual exclusion/i);
    expect(() =>
      normalizeHomeCheckinStatus({ enabled: false, blocked_by_other_checkin: 1 }),
    ).toThrow(/other check-in block/i);
    expect(() =>
      normalizeHomeCheckinStatus({
        enabled: true,
        asset_type: 'general',
        checked_in_today: false,
        credits: '1',
        award_min_milli: '1',
        award_max_milli: '2',
        credits_cap_milli: '3',
      }),
    ).toThrow(/check-in status/i);
    expect(() =>
      normalizeHomeCheckinStatus({
        enabled: true,
        asset_type: 'general',
        checked_in_today: false,
        balance: '1',
        award_min: '2',
        award_max: '1',
        balance_cap: '3',
      }),
    ).toThrow(/award range/i);
    expect(
      normalizeHomeCheckinResult({ asset_type: 'general', award: '1', balance: '2', extra: true }),
    ).toEqual({ asset_type: 'general', award: '1', balance: '2' });
  });

  it('enforces the closed game-route-state tuples in the home summary', () => {
    const suffix = 'A'.repeat(22);
    const valid = {
      continue: [
        {
          game: 'fishing',
          resource_id: `fb_${suffix}`,
          state: 'recovery_required',
          route_id: 'game-fishing',
        },
        {
          game: 'linklink',
          resource_id: `ll_${suffix}`,
          state: 'active',
          route_id: 'game-linklink',
        },
        {
          game: 'rps',
          resource_id: `rps_${suffix}`,
          state: 'terminal_processing',
          route_id: 'game-rps',
        },
      ],
      pending_results: [
        {
          game: 'fishing',
          resource_id: `fb_${'B'.repeat(21)}A`,
          created_at: 1_700_000_000,
          route_id: 'game-fishing',
        },
        {
          game: 'rps',
          resource_id: `rps_${'C'.repeat(21)}A`,
          created_at: 1_700_000_001,
          route_id: 'game-rps',
        },
      ],
    };
    const added = [
      ['bidding', 'game-bidding', 'bidq_', 'waiting'],
      ['bidding', 'game-bidding', 'bidc_', 'active'],
      ['likes', 'game-likes', 'lik_', 'active'],
      ['likes', 'game-likes', 'likc_', 'active'],
      ['blackjack', 'game-blackjack', 'bjt_', 'active'],
      ['gwent', 'game-gwent', 'gwtq_', 'waiting'],
      ['gwent', 'game-gwent', 'gwtc_', 'active'],
      ['gwent', 'game-gwent', 'gwt_', 'active'],
      ['lakenotes', 'game-lake-notes', 'lnc_', 'active'],
      ['steadycatch', 'game-steady-catch', 'sc_', 'active'],
      ['bluewhale', 'game-bluewhale', 'bw_', 'active'],
    ].map(([game, route_id, prefix, state]) => ({
      game,
      route_id,
      state,
      resource_id: prefix + suffix,
    }));
    expect(
      normalizeHomeGameSummary({ ...valid, continue: [...valid.continue, ...added] }),
    ).toHaveLength(16);
    for (const item of added) {
      expect(() =>
        normalizeHomeGameSummary({
          continue: [{ ...item, resource_id: 'll_' + suffix }],
          pending_results: [],
        }),
      ).toThrow();
    }
    const result = normalizeHomeGameSummary(valid);
    expect(result).toHaveLength(5);
    expect(result[0]).toMatchObject({ kind: 'continue', state: 'recovery_required' });
    expect(result[4]).toMatchObject({ kind: 'view', created_at: 1_700_000_001 });

    expect(() =>
      normalizeHomeGameSummary({
        ...valid,
        continue: [{ ...valid.continue[0], route_id: 'game-rps' }],
      }),
    ).toThrow(/home game continuation/i);
    expect(
      normalizeHomeGameSummary({
        ...valid,
        pending_results: [{ ...valid.pending_results[0], state: 'committed' }],
      }),
    ).toEqual(normalizeHomeGameSummary({ ...valid, pending_results: [valid.pending_results[0]] }));
    expect(normalizeHomeGameSummary({ ...valid, href: '/games' })).toEqual(
      normalizeHomeGameSummary(valid),
    );
  });

  it('retains the complete announcement summary for the home card', () => {
    const suffix = 'A'.repeat(22);
    const announcement = {
      epoch: `b1e_${suffix}`,
      id: `ann_${suffix}`,
      revision: '1',
      severity: 'important',
      pinned: true,
      dismissible: false,
      published_at: 1_700_000_000,
      expires_at: null,
      effective_language: 'en',
      fallback_from: null,
      title: 'Long-lived authority',
      excerpt: 'A strict projection.',
    };
    expect(normalizeHomeAnnouncementPage({ data: [announcement], next_cursor: 'next' })).toEqual({
      data: [announcement],
      next_cursor: 'next',
    });
    expect(
      normalizeHomeAnnouncementPage({
        data: [{ ...announcement, rendered_body: 'not a summary field' }],
        next_cursor: null,
      }),
    ).toEqual(normalizeHomeAnnouncementPage({ data: [announcement], next_cursor: null }));
    expect(
      normalizeHomeAnnouncementPage({ data: [announcement], next_cursor: null, extra: true }),
    ).toEqual(normalizeHomeAnnouncementPage({ data: [announcement], next_cursor: null }));
  });

  it('strips extensions and rejects unsafe ID widths, controls and out-of-range times', () => {
    const endpoint = jsonFixture('internal/resources/testdata/endpoint.json') as Record<
      string,
      unknown
    >;
    expect(normalizeEndpoint({ ...endpoint, extra: true })).toEqual(normalizeEndpoint(endpoint));
    expect(() => normalizeEndpoint({ ...endpoint, id: '9223372036854775808' })).toThrow(
      /endpoint id/i,
    );
    expect(() => normalizeEndpoint({ ...endpoint, note: 'bad\u0085note' })).toThrow(
      /endpoint note/i,
    );
    expect(normalizeEndpoint({ ...endpoint, origin: { kind: 'custom', name: 'leak' } })).toEqual(
      normalizeEndpoint({ ...endpoint, origin: { kind: 'custom' } }),
    );
    expect(() => normalizeEndpoint({ ...endpoint, updated_at: 253_402_300_800 })).toThrow(
      /update time/i,
    );
    expect(() =>
      normalizeEndpoint({ ...endpoint, updated_at: Number(endpoint.created_at) - 1 }),
    ).toThrow(/update time/i);
    expect(() => validateResourceId('01', 'endpoint id')).toThrow(/invalid endpoint id/i);
    const user = jsonFixture('internal/auth/testdata/user_envelope.json') as {
      user: { usage: Record<string, unknown> };
    };
    expect(
      normalizeUserEnvelope({
        user: { ...user.user, usage: { ...user.user.usage, total_prompt_tokens: '3703' } },
      }).user.usage.total_prompt_tokens,
    ).toBe('3703');
  });

  it('projects mainstream provenance and safe creation options', () => {
    const channelID = `mch_${'A'.repeat(22)}`;
    expect(
      normalizeEndpointOrigin({ kind: 'mainstream', channel_id: channelID, name: 'Main channel' }),
    ).toEqual({ kind: 'mainstream', channel_id: channelID, name: 'Main channel' });
    expect(() =>
      normalizeEndpointOrigin({
        kind: 'mainstream',
        channel_id: channelID,
        name: ' '.repeat(128),
      }),
    ).toThrow(/channel name/i);
    expect(
      normalizeEndpointOrigin({
        kind: 'mainstream',
        channel_id: channelID,
        name: 'Main channel',
        category: 'subscription',
      }),
    ).toEqual(
      normalizeEndpointOrigin({ kind: 'mainstream', channel_id: channelID, name: 'Main channel' }),
    );

    expect(
      normalizeEndpointCreateOptions({
        native_service_options: [],
        base_connector_types: ['anthropic-compatible', 'openai-compatible'],
        mainstream_channels: [],
      }),
    ).toEqual({
      native_service_options: [],
      base_connector_types: ['anthropic-compatible', 'openai-compatible'],
      mainstream_channels: [],
    });
    expect(
      normalizeEndpointCreateOptions({
        native_service_options: [],
        base_connector_types: ['openai-compatible', 'anthropic-compatible'],
        mainstream_channels: [],
      }),
    ).toEqual({
      native_service_options: [],
      base_connector_types: ['openai-compatible', 'anthropic-compatible'],
      mainstream_channels: [],
    });
    expect(() =>
      normalizeEndpointCreateOptions({
        native_service_options: [],
        base_connector_types: ['openai-compatible', 'openai-compatible'],
        mainstream_channels: [],
      }),
    ).toThrow(/base connector types/i);
    expect(
      normalizeEndpointCreateOptions({
        native_service_options: [],
        base_connector_types: ['openai-compatible'],
        mainstream_channels: [
          {
            ...channelPreset,
            id: channelID,
            name: 'x'.repeat(129),
            connector_type: 'openai-compatible',
            base_url: 'https://example.com/v1',
          },
        ],
      }).mainstream_channels[0].name,
    ).toBe('x'.repeat(129));
  });

  it('enforces the complete discovery evidence matrix', () => {
    expect(
      normalizeCatalogView(jsonFixture('internal/resources/testdata/catalog_unknown.json')).evidence
        .state,
    ).toBe('unknown');
    expect(
      normalizeCatalogView(jsonFixture('internal/resources/testdata/catalog_succeeded_empty.json'))
        .evidence.result,
    ).toBe('empty');

    const invalid = jsonFixture('internal/resources/testdata/catalog_succeeded_empty.json') as {
      evidence: Record<string, unknown>;
    };
    expect(() =>
      normalizeCatalogView({
        ...invalid,
        evidence: { ...invalid.evidence, count: '1' },
      }),
    ).toThrow(/discovery result count/i);
    expect(() =>
      normalizeCatalogView({
        ...invalid,
        evidence: { ...invalid.evidence, safe_class: 'timeout' },
      }),
    ).toThrow(/successful discovery evidence/i);
    expect(() =>
      normalizeCatalogView({
        ...invalid,
        automatic_entries: [
          {
            id: '31',
            source_type: 'automatic',
            upstream_model_id: 'Vendor/Exact',
            provider: 'Vendor',
            source_revision: '7',
            pair_revision: '2',
            created_at: 1_700_000_003,
            updated_at: 1_700_000_013,
          },
        ],
      }),
    ).toThrow(/empty discovery catalog/i);

    const catalog = jsonFixture('internal/resources/testdata/catalog_unknown.json') as Record<
      string,
      unknown
    >;
    const entries = (source_type: 'automatic' | 'manual', count: number, offset: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: String(offset + index + 1),
        source_type,
        upstream_model_id: `Vendor/Model-${offset + index}`,
        provider: 'Vendor',
        source_revision: '1',
        pair_revision: '1',
        created_at: 1_700_000_003,
        updated_at: 1_700_000_003,
      }));
    expect(() =>
      normalizeCatalogView({
        ...catalog,
        automatic_entries: entries('automatic', 51, 0),
        manual_entries: entries('manual', 50, 100),
      }),
    ).toThrow(/catalog page/i);
  });

  it('requires the compact manual update receipt to contain exactly one entry', () => {
    expect(() => normalizeManualUpdateResponse({ entries: [], affected_models: [] })).toThrow(
      /manual catalog update response/i,
    );
    expect(() =>
      normalizeManualUpdateResponse({
        entries: [
          ...(
            jsonFixture('internal/resources/testdata/manual_create.json') as { entries: unknown[] }
          ).entries,
          ...(
            jsonFixture('internal/resources/testdata/manual_create.json') as { entries: unknown[] }
          ).entries,
        ],
        affected_models: [],
      }),
    ).toThrow(/manual catalog update response/i);
  });

  it('accepts only canonical operation IDs and CallerKey plaintext transitions', () => {
    const evidence = {
      state: 'checking',
      revision: '2',
      result: null,
      safe_class: 'none',
      observed_at: 1_700_000_000,
      count: null,
    };
    expect(
      normalizeDiscoveryAccepted({ operation_id: `op_${'A'.repeat(22)}`, evidence }).operation_id,
    ).toHaveLength(25);
    expect(() =>
      normalizeDiscoveryAccepted({ operation_id: `op_${'A'.repeat(21)}B`, evidence }),
    ).toThrow(/operation id/i);

    const metadata = {
      display: 'nbk_AAAA…AAAA',
      created_at: 1_700_000_000,
      updated_at: 1_700_000_000,
      generation: '1',
    };
    expect(normalizeCallerKeyAuthority(metadata, '1').generation).toBe('1');
    expect(
      normalizeCallerKeySecret({ secret: `nbk_${'A'.repeat(43)}`, metadata }, '0').secret,
    ).toHaveLength(47);
    expect(() =>
      normalizeCallerKeySecret({ secret: `nbk_${'A'.repeat(42)}B`, metadata }, '0'),
    ).toThrow(/CallerKey secret/);
    expect(() => normalizeCallerKeyAuthority(metadata, '2')).toThrow(/generation projection/i);
  });

  it('keeps saved binding services separate from optional editing choices', () => {
    const { bindings } = normalizeBindingsResponse(
      jsonFixture('internal/resources/testdata/bindings.json'),
    );
    const target = { ...bindings[0]!.targets[0]!, native_services: ['chat_completions'] };
    const options = ['responses', 'chat_completions'];
    const editable = normalizeBindingTarget({ ...target, available_native_services: options });
    expect(editable.native_services).toEqual(['chat_completions']);
    expect(editable.available_native_services).toEqual(['chat_completions', 'responses']);
    for (const invalid of [
      undefined,
      null,
      'responses',
      [],
      ['responses'],
      [...options, 'other'],
      [...options, 'responses'],
    ]) {
      const row = normalizeBindingTarget({ ...target, available_native_services: invalid });
      expect(row.native_services).toEqual(['chat_completions']);
      expect(row.available_native_services).toBeUndefined();
    }
    const blocked = normalizeBindingTarget({
      ...target,
      capabilities: { can_bind: false, unavailable_reason: 'resource_unavailable' },
      available_native_services: options,
    });
    expect(blocked.available_native_services).toBeUndefined();
  });

  it('requires a complete, contiguous binding set', () => {
    const binding = (id: string, ord: number) => ({
      targets: [],
      id,
      endpoint_key_id: '21',
      endpoint_base_url: 'https://example.com/v1',
      connector_type: 'openai-compatible',
      endpoint_note: '',
      endpoint_key_display_head: 'head',
      endpoint_key_display_tail: 'tail',
      endpoint_key_note: '',
      upstream_model_id: `model-${id}`,
      ord,
    });
    expect(
      normalizeBindingsResponse({
        bindings: [binding('1', 0), binding('2', 1)],
        binding_revision: '2',
      }).bindings,
    ).toHaveLength(2);
    expect(() =>
      normalizeBindingsResponse({
        bindings: [binding('1', 0), binding('2', 2)],
        binding_revision: '2',
      }),
    ).toThrow(/binding order/i);
  });

  it('preserves exact manual text while rejecting edge whitespace and oversized secrets', () => {
    expect(validateManualValue('Vendor/Exact', 512, false)).toBe('Vendor/Exact');
    expect(validateManualValue('界'.repeat(512), 512, false)).toHaveLength(512);
    expect(() => validateManualValue('界'.repeat(513), 512, false)).toThrow(
      /manual catalog value/i,
    );
    expect(() => validateManualValue(' Vendor/Exact', 512, false)).toThrow(/manual catalog value/i);
    expect(validateEndpointSecret('sk-valid')).toBe('sk-valid');
    expect(() => validateEndpointSecret('界'.repeat(22_000))).toThrow(/endpoint key secret/i);
  });

  it('counts astral input by Unicode scalar rather than UTF-16 code units', () => {
    expect(validateLogicalName('🧭'.repeat(64))).toBe('🧭'.repeat(64));
    expect(validatePersonalProviderName('😀'.repeat(64))).toBe('😀'.repeat(64));
    expect(validateManualValue('🛰️'.repeat(256), 512, false)).toBe('🛰️'.repeat(256));
    expect(validateManualValue('😀'.repeat(512), 512, false)).toBe('😀'.repeat(512));
    expect(() => validateLogicalName('😀'.repeat(65))).toThrow(/logical model name/i);
    expect(() => validateManualValue('😀'.repeat(513), 512, false)).toThrow(
      /manual catalog value/i,
    );
  });

  it('canonicalizes candidate filters so semantically identical requests share identity', () => {
    expect(canonicalCandidateFilters({ endpointId: '11', keyId: '21', source: 'manual' })).toEqual({
      endpointId: '11',
      keyId: '21',
      source: 'manual',
      query: '',
      cursor: '',
      limit: 50,
    });
    expect(
      canonicalCandidateFilters({ endpointId: '11', keyId: '21', source: 'manual', limit: 50 }),
    ).toEqual(canonicalCandidateFilters({ endpointId: '11', keyId: '21', source: 'manual' }));
    expect(() => canonicalCandidateFilters({ endpointId: '0' })).toThrow(/endpoint id/i);
    expect(() => canonicalCandidateFilters({ query: 'bad\u0085query' })).toThrow(
      /candidate query/i,
    );
  });
});
