import { describe, expect, it } from 'vitest';
import { logResult, logResultCopyKey } from './LogResult';
import type { RoleLogRow } from './data';
const failure = {
  route_kind: 'openai_chat_completions',
  caller_result_class: 'failed',
  caller_status: 503,
  caller_error_code: 'upstream',
  phase: 'handler',
  rejection_reason: null,
} satisfies Parameters<typeof logResult>[0];
describe('caller-safe log result presentation', () => {
  it('uses the specific admission reason when the caller received a generic error', () => {
    expect(
      logResult({
        ...failure,
        phase: 'pre_handler',
        caller_error_code: 'service_unavailable',
        rejection_reason: 'unbound_model',
      }).key,
    ).toBe('noUsableKey');
    expect(
      logResult({
        ...failure,
        phase: 'pre_handler',
        caller_status: 402,
        caller_error_code: 'insufficient_credits',
        rejection_reason: 'invalid_request',
      }).key,
    ).toBe('rejected');
  });
  it('distinguishes accepted discovery tasks from successful model calls', () => {
    const accepted = { ...failure, caller_result_class: 'success' as const, caller_status: 202 };
    expect(logResult({ ...accepted, route_kind: 'model_discovery' })).toMatchObject({
      key: 'discoveryAccepted',
      tone: 'info',
      hint: 'discoveryAcceptedHint',
    });
    expect(logResult(accepted).key).toBe('success');
    expect(logResult({ ...accepted, route_kind: 'model_discovery', caller_status: 200 }).key).toBe(
      'success',
    );
    expect(logResult({ ...failure, route_kind: 'model_discovery' }).key).toBe('upstream');
    expect(
      logResult({ ...accepted, route_kind: 'model_discovery', caller_result_class: 'cancelled' })
        .key,
    ).toBe('cancelled');
    for (const role of ['user', 'admin', 'steward'] as const)
      expect(logResultCopyKey(role, 'discoveryAccepted')).toBe(
        'common.operations.logs.discoveryAccepted',
      );
  });
  it.each([
    [401, 'keyRejected'],
    [403, 'keyRejected'],
    [429, 'rateLimited'],
    [408, 'timeout'],
    [504, 'timeout'],
    [503, 'upstream'],
  ] as const)('explains provider status %i with %s', (status, key) => {
    expect(logResult({ ...failure, caller_status: status }).key).toBe(key);
  });
  const limited = {
    ...failure,
    caller_status: 429,
    caller_error_code: 'rate_limited',
    attempt_count: '0',
  };
  it.each([
    ['the model connection has reached its per-minute request limit', 'connectionRate'],
    ['the model connection has reached its concurrent request limit', 'connectionConcurrency'],
    [
      'the model connection has reached both its per-minute and concurrent request limits',
      'connectionBoth',
    ],
    ['the waiting queue for the model connection is full', 'connectionQueue'],
    ['the model usage budget could not cover this request', 'modelBudget'],
    ['the model connection is temporarily in cooldown', 'modelCooldown'],
    ['the model connections were unavailable for different reasons', 'modelMixed'],
    ['no usable model resource is available for this request', 'modelUnavailable'],
    ['shared model resources are temporarily at capacity', 'modelCapacity'],
  ] as const)('explains a confirmed model limit: %s', (reason, expected) => {
    const entry = { ...limited, rejection_detail: { field: 'model', reason } };
    const { key } = logResult(entry);
    expect(key).toBe(expected);
    for (const role of ['user', 'admin', 'steward'] as const)
      expect(logResultCopyKey(role, key)).toBe('logs.platformResult.' + expected);
    // The user charity view never receives the attempt count.
    expect(
      logResult({
        ...failure,
        route_kind: 'charity_chat_completions',
        caller_error_code: 'rate_limited',
        caller_status: 429,
        rejection_detail: entry.rejection_detail,
      }).key,
    ).toBe(expected);
    expect(
      logResult({ ...entry, phase: 'pre_handler', rejection_reason: 'resource_limit_exceeded' })
        .key,
    ).toBe(expected);
  });
  it('uses only confirmed model reasons without overriding other 429s or older records', () => {
    const reason = 'the model connection has reached its per-minute request limit';
    const entry = { ...limited, rejection_detail: { field: 'model', reason } };
    expect(logResult(limited).key).toBe('platformLimit');
    for (const rejection_detail of [
      { field: 'request', reason },
      { field: 'model', reason: reason + ' extra' },
      { field: 'model', reason: '__proto__' },
    ])
      expect(logResult({ ...limited, rejection_detail }).key).toBe('platformLimit');

    expect(logResult({ ...entry, caller_error_code: 'upstream' }).key).toBe('rateLimited');
    expect(logResult({ ...entry, caller_error_code: null }).key).toBe('failed');
    expect(logResult({ ...entry, attempt_count: '1' }).key).toBe('failed');
    expect(logResult({ ...entry, caller_status: 503 }).key).toBe('failed');
    expect(logResult({ ...entry, caller_result_class: 'cancelled' }).key).toBe('cancelled');
    expect(logResult({ ...entry, route_kind: 'model_discovery' }).key).toBe('failed');
    for (const [reason, label] of [
      ['user_rpm', 'userRate'],
      ['global_rpm', 'siteRate'],
      ['shared_rpm', 'sharedRate'],
      ['concurrency', 'concurrency'],
    ]) {
      const { key } = logResult({ ...entry, phase: 'pre_handler', rejection_reason: reason });
      expect(key).toBe('rejected');
      expect(logResultCopyKey('admin', key, reason)).toBe('logs.platformResult.' + label);
    }
    expect(
      logResult({ ...limited, phase: 'pre_handler', rejection_reason: 'resource_limit_exceeded' })
        .key,
    ).toBe('rejected');
  });
  const unavailable = {
    ...failure,
    caller_error_code: 'unbound_model',
    attempt_count: '0',
  };
  it.each([
    [
      'unbound_model',
      'model',
      'the model usage budget could not cover this request',
      'modelBudget',
    ],
    [
      'unbound_model',
      'model',
      'the model connections were unavailable for different reasons',
      'modelMixed',
    ],
    [
      'unbound_model',
      'model',
      'no usable model resource is available for this request',
      'modelUnavailable',
    ],
    [
      'service_unavailable',
      'model',
      'the request deadline expired while waiting for a model connection',
      'queueTimeout',
    ],
    [
      'service_unavailable',
      'request',
      'the platform could not reserve routing space for this request',
      'routingSpace',
    ],
    [
      'service_unavailable',
      'request',
      'the platform could not record a new usage reservation',
      'usageReservation',
    ],
    [
      'service_unavailable',
      'request',
      'the accounting service was busy while processing this request',
      'accountingBusy',
    ],
    [
      'service_unavailable',
      'request',
      'the accounting service has no room for a new reservation',
      'accountingSpace',
    ],
  ] as const)(
    'explains a recorded 503 before forwarding: %s %s %s',
    (caller_error_code, field, reason, expected) => {
      const entry = { ...unavailable, caller_error_code, rejection_detail: { field, reason } };
      const key = logResult(entry).key;
      expect(key).toBe(expected);
      for (const role of ['admin', 'steward', 'user'] as const)
        expect(logResultCopyKey(role, key)).toBe('logs.platformResult.' + expected);
      expect(
        logResult({ ...entry, phase: 'pre_handler', rejection_reason: caller_error_code }).key,
      ).toBe(expected);
      if (caller_error_code === 'unbound_model')
        expect(
          logResult({
            ...entry,
            phase: 'pre_handler',
            caller_error_code: 'service_unavailable',
            rejection_reason: 'unbound_model',
          }).key,
        ).toBe(expected);
      expect(
        logResult({ ...entry, route_kind: 'charity_chat_completions', attempt_count: undefined })
          .key,
      ).toBe(expected);
      for (const change of [
        { route_kind: 'model_discovery' },
        { attempt_count: '1' },
        { caller_status: 502 },
        { caller_status: 500 },
        { rejection_detail: { field: field === 'model' ? 'request' : 'model', reason } },
        { rejection_detail: { field, reason: reason + ' extra' } },
        {
          caller_error_code:
            caller_error_code === 'unbound_model' ? 'service_unavailable' : 'unbound_model',
        },
      ] as const)
        expect(logResult({ ...entry, ...change }).key).not.toBe(expected);
      expect(logResult({ ...entry, caller_error_code: 'upstream' }).key).toBe('upstream');
      expect(logResult({ ...entry, caller_result_class: 'success' }).key).toBe('success');
      expect(logResult({ ...entry, caller_result_class: 'cancelled' }).key).toBe('cancelled');
      expect(logResult({ ...entry, caller_result_class: null }).key).toBe('pending');
      expect(
        logResult({ ...entry, phase: 'pre_handler', rejection_reason: 'maintenance' }).key,
      ).toBe('rejected');
    },
  );
  it('keeps the recorded platform reason for an internal accounting failure only', () => {
    const entry = {
      ...failure,
      caller_status: 500,
      caller_error_code: 'internal',
      attempt_count: '0',
    };
    for (const [reason, key] of [
      ['the accounting service was busy while processing this request', 'accountingBusy'],
      ['the accounting service has no room for a new reservation', 'accountingSpace'],
    ] as const) {
      const rejection_detail = { field: 'request', reason };
      expect(logResult({ ...entry, rejection_detail }).key).toBe(key);
      expect(
        logResult({
          ...entry,
          rejection_detail,
          phase: 'pre_handler',
          rejection_reason: 'service_unavailable',
        }).key,
      ).toBe(key);
      expect(logResult({ ...entry, rejection_detail, attempt_count: '1' }).key).toBe('failed');
      expect(logResult({ ...entry, rejection_detail, caller_error_code: 'upstream' }).key).toBe(
        'upstream',
      );
    }
    expect(
      logResult({ ...entry, rejection_detail: { field: 'request', reason: '__proto__' } }).key,
    ).toBe('failed');
    expect(
      logResult({
        ...entry,
        rejection_detail: {
          field: 'model',
          reason: 'the model usage budget could not cover this request',
        },
      }).key,
    ).toBe('failed');
  });
  it('does not infer the reason for a missing binding from other admission details', () => {
    for (const reason of [
      '__proto__',
      'the model connection has reached its per-minute request limit',
      'the model connection is temporarily in cooldown',
    ]) {
      expect(logResult({ ...unavailable, rejection_detail: { field: 'model', reason } }).key).toBe(
        'noUsableKey',
      );
    }
  });
  it('keeps a gateway failure neutral when the provider may have returned 200', () => {
    for (const route_kind of [
      'openai_chat_completions',
      'charity_chat_completions',
      'model_discovery',
    ] as const)
      expect(logResult({ ...failure, route_kind, caller_status: 502 })).toEqual({
        key: 'failed',
        tone: 'bad',
        hint: 'retryHint',
      });
  });
  it('does not mistake platform authorization or unknown errors for provider key errors', () => {
    expect(
      logResult({ ...failure, caller_status: 401, caller_error_code: 'unauthorized' }).key,
    ).toBe('failed');
    expect(
      logResult({ ...failure, caller_status: 503, caller_error_code: 'service_unavailable' }).key,
    ).toBe('failed');
  });
  it.each(['handler', 'pre_handler'] as const)(
    'distinguishes missing models from unavailable bindings in %s',
    (phase) => {
      for (const [code, status, key] of [
        ['not_found', 404, 'missingModel'],
        ['unbound_model', 503, 'noUsableKey'],
      ] as const) {
        expect(
          logResult({ ...failure, phase, caller_status: status, caller_error_code: code }).key,
        ).toBe(key);
        expect(
          logResult({
            ...failure,
            phase,
            caller_status: status,
            caller_error_code: null,
            rejection_reason: code,
          }).key,
        ).toBe(key);
      }
    },
  );
  it.each(['user', 'admin', 'steward'] as const)('uses the %s translation namespace', (role) => {
    for (const key of ['missingModel', 'noUsableKey'] as const) {
      expect(logResultCopyKey(role, key)).toBe(
        role === 'user' && key === 'missingModel'
          ? 'user.logs.result.' + key
          : 'common.operations.logs.presentation.result.' + key,
      );
    }
  });
  it('keeps specific admission reasons while distinguishing cancellation and pending calls', () => {
    expect(
      logResult({ ...failure, phase: 'pre_handler', caller_error_code: 'insufficient_credits' })
        .key,
    ).toBe('credits');
    expect(
      logResult({ ...failure, phase: 'pre_handler', caller_error_code: 'concurrency' }).key,
    ).toBe('rejected');
    for (const [value, key] of [
      ['cancelled', 'cancelled'],
      [null, 'pending'],
      ['success', 'success'],
    ] as const)
      expect(
        logResult({ ...failure, caller_result_class: value as RoleLogRow['caller_result_class'] })
          .key,
      ).toBe(key);
  });
});
