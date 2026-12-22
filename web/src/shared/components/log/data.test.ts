import { describe, expect, it } from 'vitest';
import {
  LOG_OPERATIONS,
  normalizeLogUsage,
  normalizeAdminLogAttempt,
  normalizeAdminLogRow,
  normalizeStewardLogAttempt,
  normalizeStewardLogDetail,
  normalizeStewardLogRow,
  normalizeUserLogAttempt,
  normalizeUserLogDetail,
  normalizeUserLogRow,
  roleLogExportPath,
  roleLogKeys,
  validLogDiscordID,
  validateLogFilter,
} from './data';

const syntheticDiscordID = '1'.repeat(18);

const usage = {
  uncached_input_tokens: '0',
  cache_write_input_tokens: '0',
  cache_read_input_tokens: '0',
  output_tokens: '0',
  total_tokens: '0',
  usage_unknown: false,
  charge: '0',
};

const commonRow = {
  id: `req_${'A'.repeat(22)}`,
  route_kind: 'openai_chat_completions',
  phase: 'handler' as const,
  rejection_stage: null,
  rejection_reason: null,
  request_method: null,
  request_path: null,
  caller_result_class: 'success',
  caller_status: 200,
  caller_error_code: null,
  started_at: 1,
  completed_at: 2,
  usage,
};

const row = {
  ...commonRow,
  usage_total_mismatch: false,
  user_id: '1',
  caller_identity: null,
  attempt_count: '1',
};

const userRow = {
  ...commonRow,
  model: 'model',
  attempt_count: '1',
};

const stewardRow = {
  ...commonRow,
  usage_total_mismatch: false,
  user_id: '1',
  caller_identity: null,
  attempt_count: '1',
};

const charityStewardRow = {
  ...stewardRow,
  route_kind: 'charity_chat_completions',
};

it('keeps retained origin identity distinct from the current account and rejects it in the personal projection', () => {
  const history = {
    ...row,
    user_id: null,
    caller_identity: null,
    origin_user_id: '7',
    origin_discord_id: '123456789012345678',
    origin_deleted: true,
    origin_unknown: false,
    history_record_id: '19',
  };
  expect(normalizeAdminLogRow(history)).toMatchObject({
    user_id: null,
    origin_user_id: '7',
    origin_discord_id: '123456789012345678',
    origin_deleted: true,
    history_record_id: '19',
  });
  expect(normalizeUserLogRow({ ...userRow, origin_user_id: '7' })).toEqual(
    normalizeUserLogRow(userRow),
  );
});

it('limits automatic omission facts to the six public names and validates the count', () => {
  const ignored_parameters = { count: 2, names: ['presence_penalty', 'seed'] };
  const record = { auto_ignore_unsupported_parameters: true, ignored_parameters };
  expect(normalizeUserLogRow({ ...userRow, ...record })).toMatchObject(record);
  for (const normalize of [normalizeAdminLogAttempt, normalizeStewardLogAttempt]) {
    expect(normalize({ ...attempt, ignored_parameters }).ignored_parameters).toEqual(
      ignored_parameters,
    );
  }
  expect(
    normalizeUserLogAttempt({ ...attempt, endpoint_note: '', key_note: '', ignored_parameters })
      .ignored_parameters,
  ).toEqual(ignored_parameters);
  expect(normalizeUserLogRow(userRow).ignored_parameters).toBeNull();
  for (const names of [
    ['top_k'],
    ['temperature', 'temperature'],
    ['presence_penalty', 'messages'],
    ['seed', 'PRIVATE'],
  ]) {
    expect(() =>
      normalizeUserLogRow({ ...userRow, ...record, ignored_parameters: { count: 2, names } }),
    ).toThrow();
  }
});

const attempt = {
  attempt_seq: '1',
  result_kind: 'response',
  endpoint_key_id: '2',
  endpoint_base_url: 'https://api.example.com/v1',
  connector_type: 'openai-compatible',
  upstream_model_id: 'model',
  status_code: 200,
  upstream_code: null,
  diag: null,
  usage,
  usage_total_mismatch: false,
  started_at: 1,
  completed_at: 2,
};

describe('role log wire', () => {
  it.each(['ai-sdk-gateway-v3', 'ai-sdk-gateway-v4'] as const)(
    'retains %s in administrator and steward attempts',
    (connector_type) => {
      for (const normalize of [normalizeAdminLogAttempt, normalizeStewardLogAttempt])
        expect(normalize({ ...attempt, connector_type }).connector_type).toBe(connector_type);
    },
  );

  it('keeps stable management targets separate from historical names and physical key IDs', () => {
    for (const normalize of [normalizeAdminLogRow, normalizeStewardLogRow]) {
      expect(
        normalize({
          ...charityStewardRow,
          charity_model: 'Historical name',
          charity_model_id: '31',
        }),
      ).toMatchObject({ charity_model: 'Historical name', charity_model_id: '31' });
      expect(normalize(charityStewardRow).charity_model_id).toBeNull();
      expect(() => normalize({ ...row, charity_model_id: '31' })).toThrow();
      expect(() => normalize({ ...charityStewardRow, charity_model_id: '03' })).toThrow();
    }
    for (const normalize of [normalizeAdminLogAttempt, normalizeStewardLogAttempt]) {
      expect(normalize({ ...attempt, donation_id: '7', donation_key_id: '11' })).toMatchObject({
        endpoint_key_id: '2',
        donation_id: '7',
        donation_key_id: '11',
      });
      expect(normalize(attempt)).toMatchObject({ donation_id: null, donation_key_id: null });
      expect(() => normalize({ ...attempt, donation_id: '7' })).toThrow();
      expect(() => normalize({ ...attempt, donation_id: '7', donation_key_id: '01' })).toThrow();
    }
    expect(normalizeUserLogRow({ ...userRow, charity_model_id: '31' })).not.toHaveProperty(
      'charity_model_id',
    );
    expect(
      normalizeUserLogAttempt({
        ...attempt,
        endpoint_note: '',
        key_note: '',
        donation_id: '7',
        donation_key_id: '11',
      }),
    ).not.toHaveProperty('donation_key_id');
  });
  it('rejects inconsistent pre-handler accounting and validates every role', () => {
    const refusal = {
      ...commonRow,
      phase: 'pre_handler',
      rejection_stage: 'preflight',
      rejection_reason: 'invalid_request',
      request_method: 'POST',
      request_path: '/v1/chat/completions',
      caller_result_class: 'failed',
      caller_status: 400,
      caller_error_code: 'invalid_request',
      attempt_count: '0',
    };
    expect(normalizeUserLogRow({ ...refusal, model: '' }).phase).toBe('pre_handler');
    for (const normalize of [normalizeAdminLogRow, normalizeStewardLogRow]) {
      const managed = {
        ...refusal,
        usage_total_mismatch: false,
        user_id: '1',
        caller_identity: null,
      };
      expect(normalize(managed).phase).toBe('pre_handler');
      for (const patch of [
        { attempt_count: '1' },
        { usage: { ...usage, charge: '1' } },
        { rejection_reason: 'raw_secret' },
        { request_path: '/unknown' },
        { request_method: 'GET' },
        { phase: 'handler' },
      ])
        expect(() => normalize({ ...managed, ...patch })).toThrow();
    }
    expect(roleLogExportPath('user', { phase: 'pre_handler', model: 'm' }, 'json')).toBe(
      '/api/logs/export.json?phase=pre_handler&model=m',
    );
  });
  it.each([
    'openai_embeddings',
    'charity_embeddings',
    'openai_images_generations',
    'charity_images_generations',
  ] as const)('keeps the ownership and privacy projection for %s', (route) => {
    const charity = route.startsWith('charity_');
    const request = {
      ...commonRow,
      route_kind: route,
      model: 'provider/model',
      ...(charity ? {} : { attempt_count: '1' }),
      usage: { ...usage, usage_unknown: true },
    };
    expect(normalizeUserLogRow(request)).toMatchObject({
      route_kind: route,
      kind: charity ? 'charity' : 'self',
      usage: { usage_unknown: true },
    });
    const detail = charity
      ? { request, caller_safe_result: { class: 'success' } }
      : { request, attempts: { data: [], next_cursor: null } };
    expect(normalizeUserLogDetail(detail).request.route_kind).toBe(route);
    if (charity) {
      expect(() => normalizeUserLogRow({ ...request, attempt_count: '1' })).toThrow(/charity/);
      expect(
        normalizeUserLogDetail({ ...detail, attempts: { data: [], next_cursor: null } }),
      ).toEqual(normalizeUserLogDetail(detail));
    }
    for (const normalize of [normalizeAdminLogRow, normalizeStewardLogRow]) {
      const management = { ...row, route_kind: route };
      expect(normalize(management).route_kind).toBe(route);
      const identity = { discord_nickname: 'Current caller', discord_id: syntheticDiscordID };
      if (charity)
        expect(normalize({ ...management, caller_identity: identity }).caller_identity).toEqual(
          identity,
        );
      else
        expect(() => normalize({ ...management, caller_identity: identity })).toThrow(
          /caller identity/,
        );
    }
    expect(() => normalizeUserLogRow({ ...request, route_kind: 'future_embeddings' })).toThrow(
      /route kind/,
    );
  });

  it('keeps every role under its station-owned cache root', () => {
    expect(roleLogKeys.root('admin')).toEqual(['admin', 'operations', 'logs']);
    expect(roleLogKeys.root('user')).toEqual(['user', 'operations', 'logs']);
    expect(roleLogKeys.root('steward')).toEqual(['user', 'operations', 'steward', 'logs']);
    expect(roleLogKeys.detail('admin', row.id, null, 50)).toEqual([
      'admin',
      'operations',
      'logs',
      'detail',
      row.id,
      null,
      50,
    ]);
  });

  it('builds management exports with the active role and filters', () => {
    expect(
      roleLogExportPath('admin', { user_id: '7', status: '500', from: 10, to: 20 }, 'csv'),
    ).toBe('/admin/api/logs/export.csv?user_id=7&status=500&from=10&to=20');
    expect(
      roleLogExportPath('steward', { user_id: '7', status: '500', from: 10, to: 20 }, 'json'),
    ).toBe('/api/steward/logs/export.json?user_id=7&status=500&from=10&to=20');
  });

  it('enforces the logical caller terminal matrix', () => {
    expect(normalizeAdminLogRow(row).caller_result_class).toBe('success');
    expect(() => normalizeAdminLogRow({ ...row, caller_status: 500 })).toThrow(/successful/i);
    expect(() => normalizeAdminLogRow({ ...row, caller_result_class: null })).toThrow(
      /nonterminal/i,
    );
    expect(() =>
      normalizeAdminLogRow({
        ...row,
        phase: 'handler' as const,
        rejection_stage: null,
        rejection_reason: null,
        request_method: null,
        request_path: null,
        caller_result_class: 'cancelled',
        caller_status: null,
        completed_at: null,
      }),
    ).toThrow(/cancelled/i);
  });

  it('keeps usage-total mismatch markers strict and management-only', () => {
    for (const normalize of [normalizeAdminLogRow, normalizeStewardLogRow]) {
      expect(
        normalize({
          ...row,
          usage_total_mismatch: true,
          usage: { ...usage, usage_unknown: true },
        }),
      ).toMatchObject({ usage_total_mismatch: true, usage: { usage_unknown: true } });
    }
    expect(normalizeUserLogRow({ ...userRow, usage_total_mismatch: true })).toEqual(
      normalizeUserLogRow(userRow),
    );

    for (const normalize of [normalizeAdminLogAttempt, normalizeStewardLogAttempt]) {
      expect(
        normalize({
          ...attempt,
          usage_total_mismatch: true,
          usage: { ...usage, usage_unknown: true },
        }),
      ).toMatchObject({ usage_total_mismatch: true, usage: { usage_unknown: true } });
    }
    expect(() => normalizeUserLogAttempt({ ...attempt, usage_total_mismatch: true })).toThrow();
  });

  it('accepts synthetic attempts without a status and discovery empty model ids', () => {
    expect(
      normalizeAdminLogAttempt({
        ...attempt,
        result_kind: 'synthetic',
        status_code: null,
        upstream_model_id: '',
      }).status_code,
    ).toBeNull();
    expect(() => normalizeAdminLogAttempt({ ...attempt, status_code: null })).toThrow(/status/i);
  });

  it('rejects noncanonical endpoint snapshots and unsafe diagnostics', () => {
    expect(() =>
      normalizeAdminLogAttempt({
        ...attempt,
        endpoint_base_url: 'https://api.example.com/v1?secret=x',
      }),
    ).toThrow(/base URL/i);
    expect(() => normalizeAdminLogAttempt({ ...attempt, diag: 'first\nsecond' })).toThrow(
      /diagnostic/i,
    );
  });

  it('accepts redacted personal display fields without changing management validation', () => {
    for (const endpointBaseURL of ['https://[redacted]/v1', '[redacted]']) {
      expect(
        normalizeUserLogAttempt({
          ...attempt,
          endpoint_base_url: endpointBaseURL,
          endpoint_note: '[redacted] endpoint',
          key_note: '[redacted] key',
          upstream_model_id: '[redacted]-model',
          upstream_code: '[redacted]_error',
        }),
      ).toMatchObject({ endpoint_base_url: endpointBaseURL, upstream_code: '[redacted]_error' });
      for (const normalize of [normalizeAdminLogAttempt, normalizeStewardLogAttempt])
        expect(() => normalize({ ...attempt, endpoint_base_url: endpointBaseURL })).toThrow(
          /base URL/i,
        );
    }
    const failed = {
      caller_result_class: 'failed',
      caller_status: 502,
      caller_error_code: '[redacted]_error',
    };
    expect(normalizeUserLogRow({ ...userRow, ...failed })).toMatchObject(failed);
    for (const normalize of [normalizeAdminLogRow, normalizeStewardLogRow])
      expect(() => normalize({ ...row, ...failed })).toThrow(/caller error code/i);
    expect(() =>
      normalizeUserLogRow({ ...userRow, ...failed, caller_error_code: '[unexpected]_error' }),
    ).toThrow(/caller error code/i);
  });

  it('normalizes the steward caller identity on rows and details', () => {
    const complete = normalizeStewardLogRow({
      ...charityStewardRow,
      caller_identity: {
        discord_nickname: 'Ada Example',
        discord_id: syntheticDiscordID,
      },
    });
    expect(complete.caller_identity).toEqual({
      discord_nickname: 'Ada Example',
      discord_id: syntheticDiscordID,
    });

    const partial = normalizeStewardLogRow({
      ...charityStewardRow,
      caller_identity: { discord_nickname: null, discord_id: syntheticDiscordID },
    });
    expect(partial.caller_identity?.discord_nickname).toBeNull();
    expect(partial.caller_identity?.discord_id).toBe(syntheticDiscordID);
    expect(normalizeStewardLogRow(stewardRow).caller_identity).toBeNull();

    const detail = normalizeStewardLogDetail({
      request: {
        ...charityStewardRow,
        caller_identity: {
          discord_nickname: 'Ada Example',
          discord_id: syntheticDiscordID,
        },
      },
      attempts: { data: [], next_cursor: null },
    });
    expect(detail.request.caller_identity?.discord_id).toBe(syntheticDiscordID);
  });

  it('keeps caller identity scoped to steward rows and requires explicit null', () => {
    expect(() => normalizeStewardLogRow({ ...stewardRow, caller_identity: undefined })).toThrow(
      /caller identity/i,
    );
    expect(() =>
      normalizeStewardLogRow({
        ...charityStewardRow,
        caller_identity: { discord_nickname: 'Ada Example' },
      }),
    ).toThrow(/caller identity/i);
    expect(() =>
      normalizeStewardLogRow({
        ...stewardRow,
        caller_identity: { discord_nickname: 'Ada Example', discord_id: syntheticDiscordID },
      }),
    ).toThrow(/steward caller identity/i);
    expect(normalizeAdminLogRow({ ...row, caller_identity: null, secret: 'never' })).toEqual(
      normalizeAdminLogRow(row),
    );
    expect(normalizeUserLogRow({ ...userRow, caller_identity: null })).toEqual(
      normalizeUserLogRow(userRow),
    );
  });

  it('preserves long caller display values from the server', () => {
    const nickname = 'N'.repeat(256);
    const discordID = '9'.repeat(128);
    expect(
      normalizeStewardLogRow({
        ...charityStewardRow,
        caller_identity: { discord_nickname: nickname, discord_id: discordID },
      }).caller_identity,
    ).toEqual({ discord_nickname: nickname, discord_id: discordID });
    const unicodeID = '界'.repeat(42);
    expect(
      normalizeStewardLogRow({
        ...charityStewardRow,
        caller_identity: { discord_nickname: 'Ada', discord_id: unicodeID },
      }).caller_identity?.discord_id,
    ).toBe(unicodeID);
  });
});

it('accepts requested charity models only on management charity projections', () => {
  for (const normalize of [normalizeAdminLogRow, normalizeStewardLogRow]) {
    expect(normalize({ ...charityStewardRow, charity_model: 'Public model' }).charity_model).toBe(
      'Public model',
    );
    expect(normalize(stewardRow).charity_model).toBeNull();
    expect(() => normalize({ ...stewardRow, charity_model: 'Private alias' })).toThrow();
  }
  expect(normalizeUserLogRow({ ...userRow, charity_model: 'Public model' })).toEqual(
    normalizeUserLogRow(userRow),
  );
});

it('keeps recorded call mode and actual penalties separate from unknown history', () => {
  for (const normalize of [normalizeAdminLogRow, normalizeStewardLogRow]) {
    expect(
      normalize({
        ...charityStewardRow,
        requested_streaming: true,
        automatic_actions: ['rpm_ban', 'context_penalty'],
      }),
    ).toMatchObject({
      requested_streaming: true,
      automatic_actions: ['rpm_ban', 'context_penalty'],
    });
    expect(
      normalize({ ...charityStewardRow, requested_streaming: false, automatic_actions: [] }),
    ).toMatchObject({ requested_streaming: false, automatic_actions: [] });
    expect(normalize(charityStewardRow)).toMatchObject({
      requested_streaming: null,
      automatic_actions: null,
    });
  }
  expect(
    normalizeUserLogRow({
      ...userRow,
      requested_streaming: true,
      automatic_actions: ['client_rule_ban'],
    }),
  ).toMatchObject({ requested_streaming: true, automatic_actions: ['client_rule_ban'] });
});

it('keeps the exact unsigned Discord ID in management filters and rejects invalid values', () => {
  const id = '18446744073709551615';
  for (const role of ['admin', 'steward'] as const) {
    expect(validateLogFilter(role, { discord_id: id, user_id: '7' })).toEqual({
      user_id: '7',
      discord_id: id,
    });
    expect(roleLogExportPath(role, { discord_id: id }, 'json')).toContain('discord_id=' + id);
    for (const invalid of ['0', '01', '1e18', '18446744073709551616']) {
      expect(validLogDiscordID(invalid)).toBe(false);
      expect(validateLogFilter(role, { discord_id: invalid })).not.toHaveProperty('discord_id');
    }
  }
  expect(validateLogFilter('user', { discord_id: id, model: 'personal' })).toEqual({
    model: 'personal',
  });
});

it('keeps precise search units and independent classification decisions', () => {
  const counts = { text: '0', image: '0', audio: '0', video: '0' };
  const value = {
    ...usage,
    usage_unknown: true,
    search_units: '9007199254740.123456',
    modalities: { input_fallback: 'cache_details_missing', output: counts },
    pricing: {
      mode: 'per_search_unit',
      input_mode: 'aggregate',
      output_mode: 'modality',
      input_fallback: 'missing_price',
    },
  };
  expect(normalizeLogUsage(value)).toEqual(value);
  expect(() => normalizeLogUsage({ ...value, search_units: '1.1234567' })).toThrow();
  expect(() =>
    normalizeLogUsage({
      ...value,
      pricing: { mode: 'per_token', input_fallback: 'raw provider error' },
    }),
  ).toThrow();
});

it('accepts direct-inference routes and safe rejected request paths', () => {
  const row = { ...userRow, route_kind: 'openai_audio_speech' };
  expect(normalizeUserLogRow(row).route_kind).toBe('openai_audio_speech');
  const rejected = {
    ...row,
    phase: 'pre_handler',
    rejection_stage: 'authorization',
    rejection_reason: 'unauthorized',
    request_method: 'POST',
    request_path: '/v1/audio/speech',
    caller_status: 401,
    caller_error_code: 'unauthorized',
    caller_result_class: 'failed',
    attempt_count: '0',
  };
  expect(normalizeUserLogRow(rejected).request_path).toBe('/v1/audio/speech');
});

it('keeps optional failure observations without rejecting readable attempts or exposing charity attempts', () => {
  const error_diagnostics = {
    category: 'network',
    phase: 'read_response',
    code: 'connection_reset',
    upstream_status: 200,
    protocol_complete: false,
    causes: [null, { type: '*net.OpError', code: 'connection_reset' }],
  };
  const decoded = normalizeAdminLogAttempt({ ...attempt, error_diagnostics });
  expect(decoded.error_diagnostics).toMatchObject({
    upstream_status: 200,
    protocol_complete: false,
    incomplete: true,
    causes: [{ type: '*net.OpError', code: 'connection_reset' }],
  });
  expect(
    normalizeStewardLogAttempt({ ...attempt, error_diagnostics: [] }).error_diagnostics,
  ).toBeNull();
  expect(
    normalizeUserLogAttempt({ ...attempt, endpoint_note: '', key_note: '', error_diagnostics })
      .error_diagnostics,
  ).toMatchObject({ code: 'connection_reset' });
  const charityRow = { ...userRow } as Partial<typeof userRow>;
  delete charityRow.attempt_count;
  const charity = normalizeUserLogDetail({
    request: { ...charityRow, route_kind: 'charity_chat_completions' },
    caller_safe_result: { class: 'success' },
    delivery: { http_status: 200, bytes: 14, failed: false },
    attempts: { data: [attempt], next_cursor: null },
  });
  expect(charity).not.toHaveProperty('attempts');
  expect(charity.delivery).toMatchObject({ http_status: 200, bytes: 14, failed: false });
});

it('keeps independent health observations when optional attempt fields are unreadable', () => {
  const decoded = normalizeAdminLogAttempt({
    ...attempt,
    status_code: 429,
    native_service: 'gemini_generate_content',
    health_impact: {
      streak_effect: 'unchanged',
      streak_before: '01',
      streak_after: '0',
      backoff: {
        reason: 'google_minute_input_tokens',
        scope: 'model',
        retry_at: 'expired',
        period: 'future',
      },
    },
  });
  expect(decoded.status_code).toBe(429);
  expect(decoded.native_service).toBe('gemini_generate_content');
  expect(decoded.health_impact).toMatchObject({
    streak_effect: 'unchanged',
    streak_before: undefined,
    streak_after: '0',
    backoff: {
      reason: 'google_minute_input_tokens',
      scope: 'model',
      retry_at: undefined,
      period: undefined,
    },
  });
  expect(
    normalizeStewardLogAttempt({ ...attempt, health_impact: [] }).health_impact,
  ).toBeUndefined();
});

it('keeps diagnostic filters and exports within management roles', () => {
  const filters = { error_category: 'network', error_phase: 'read_response' };
  expect(validateLogFilter('admin', filters)).toMatchObject(filters);
  expect(validateLogFilter('steward', filters)).toMatchObject(filters);
  expect(validateLogFilter('user', filters)).toEqual({});
  expect(roleLogExportPath('admin', filters, 'json')).toContain('error_category=network');
  expect(roleLogExportPath('steward', filters, 'csv')).toContain('error_phase=read_response');
  expect(roleLogExportPath('user', filters, 'json')).not.toContain('error_');
});

describe('log operation filter', () => {
  it.each(['user', 'admin', 'steward'] as const)(
    'preserves all service types in %s lists and exports',
    (role) => {
      for (const operation of LOG_OPERATIONS) {
        const filter = validateLogFilter(role, { operation, charity_model: 'shared' });
        expect(filter.operation).toBe(operation);
        for (const format of ['csv', 'json'] as const) {
          const query = new URL(roleLogExportPath(role, filter, format), 'https://fixture.invalid')
            .searchParams;
          expect(query.get('operation')).toBe(operation);
          if (role !== 'user') expect(query.get('charity_model')).toBe('shared');
        }
      }
      for (const operation of ['', 'unknown', 'CHAT_COMPLETIONS', ' chat_completions']) {
        const filter = validateLogFilter(role, { operation });
        expect(filter).not.toHaveProperty('operation');
        expect(roleLogExportPath(role, filter, 'csv')).not.toContain('operation=');
      }
    },
  );
});
