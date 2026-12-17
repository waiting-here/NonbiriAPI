import { decoded, idempotentOptions } from '@shared/operations/api';
import { oneOf, opaqueID, record } from '@shared/operations/wire';
import { useControlChange } from '@shared/operations/useControlChange';
import {
  normalizeActivitiesConfig,
  normalizePeriod,
  type ActivitiesConfig,
  type Period,
} from '../operations/economy';
import { percentBP } from '../games/config';
import type { PeriodMutation } from './periodDraft';

interface ActivityAction<Input, Result> {
  method: 'PATCH' | 'PUT' | 'POST';
  request: (input: Input) => { path: string; body: unknown };
  decode: (value: unknown) => Result;
}

export const configChange: ActivityAction<ActivitiesConfig, ActivitiesConfig> = {
  method: 'PATCH',
  request: (input) => ({
    path: '/admin/api/activities/config',
    body: {
      expected_revision: input.revision,
      master_enabled: input.master_enabled,
      welfare: input.welfare,
      thursday: input.thursday,
      loan_enabled: input.loan_enabled,
      loan_tiers: input.loan_tiers,
      loan_a: input.loan_a,
      loan_b: input.loan_b,
    },
  }),
  decode: normalizeActivitiesConfig,
};

export const periodChange: ActivityAction<PeriodMutation, Period> = {
  method: 'PUT',
  request: (input) => ({
    path: '/admin/api/activities/thursday/next',
    body: {
      expected_revision: input.expected_revision,
      ...(input.expected_period_id ? { expected_period_id: input.expected_period_id } : {}),
      period_key: input.period_key,
      opens_at: input.opens_at,
      literature: input.literature,
      entry: input.entry,
      per_user_limit: Number(input.per_user_limit),
      pumps_bp: {
        platform: percentBP(input.platform),
        welfare: percentBP(input.welfare),
        next_pool: percentBP(input.next_pool),
      },
    },
  }),
  decode: normalizePeriod,
};

export type SettlementCheckpoint = Pick<Period, 'id' | 'revision' | 'period_key' | 'settlement'>;
export const resumeChange: ActivityAction<SettlementCheckpoint, Period> = {
  method: 'POST',
  request: (input) => ({
    path: `/admin/api/activities/thursday/${encodeURIComponent(opaqueID(input.id, 'thu_', 'Thursday period id'))}/resume`,
    body: { expected_revision: input.revision },
  }),
  decode: normalizePeriod,
};

function receiptStatus(value: unknown) {
  const receipt = record(value, ['status'], 'activity receipt');
  return oneOf(receipt.status, ['applied', 'not_recorded'] as const, 'activity receipt status');
}

export function useActivityChange<Input, Result>(
  action: ActivityAction<Input, Result>,
  {
    refresh,
    canRetry,
    onSaved,
  }: {
    refresh: () => Promise<void>;
    canRetry: (input: Input) => Promise<boolean>;
    onSaved?: () => void;
  },
) {
  return useControlChange({
    role: 'admin',
    write: (input: Input, key, { signal }) => {
      const { path, body } = action.request(input);
      return decoded(
        path,
        action.decode,
        idempotentOptions(key, { method: action.method, json: body, signal }),
      );
    },
    check: async (input, key, context) => {
      const { path, body } = action.request(input);
      const receipt = () =>
        decoded(
          path + '/status',
          receiptStatus,
          idempotentOptions(key, { method: 'POST', json: body, signal: context.signal }),
        );
      if ((await receipt()) === 'applied') return 'applied';
      context.assertCurrent();
      if (await canRetry(input)) return 'not_recorded';
      context.assertCurrent();
      // A write can finish in between the receipt and the current revision read.
      // Never treat that as permission to reapply the old draft.
      return (await receipt()) === 'applied' ? 'applied' : 'superseded';
    },
    refresh,
    onConflict: refresh,
    onSaved,
  });
}
