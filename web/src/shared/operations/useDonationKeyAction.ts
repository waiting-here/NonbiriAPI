import { useRef, useState } from 'react';
import { operationKey } from './api';
import {
  checkDonationUse,
  mutateDonationUse,
  type DonationUse,
  type UseAction,
  type UseRole,
} from './donationUses';
import type { ServiceFailureReset } from './failureReset';
import { useControlChange } from './useControlChange';
import type { OperationContext } from './useRetainedOperation';

export const keyActionLabels = {
  pause: 'common.connections.pauseSharedKey',
  resume: 'common.connections.resumeSharedKey',
  discoveryOn: 'common.connections.enableKeyDiscovery',
  discoveryOff: 'common.connections.disableKeyDiscovery',
  withdraw: 'common.connections.withdrawPendingContent',
  reset: 'common.governance.resetUses',
  release_rate_limit: 'common.connections.releaseKeyRateLimit',
} as const;
export type KeyAction = keyof typeof keyActionLabels;
interface Write {
  id: string;
  key: string;
  service: DonationUse['native_service'];
  action: UseAction;
  input: { expected_revision: string; enabled?: boolean; discovery_enabled?: boolean };
}
export interface KeyPlan {
  action: KeyAction;
  writes: Write[];
}
export function selectedUses(rows: DonationUse[], action: KeyAction) {
  return rows.filter((row) => {
    if (action === 'reset' || action === 'release_rate_limit')
      return row.capabilities.can_reset_failures && row.approved;
    if (!row.capabilities.can_manage || (!row.pending && !row.approved)) return false;
    if (action === 'withdraw') return row.pending;
    if (action === 'pause') return row.enabled;
    if (action === 'resume') return !row.enabled;
    const source = row.pending?.discovery_source_id || row.approved?.discovery_source_id;
    return source && row.discovery_enabled === (action === 'discoveryOff');
  });
}
export function keyPlan(rows: DonationUse[], action: KeyAction): KeyPlan {
  return {
    action,
    writes: selectedUses(rows, action).map((row) => ({
      id: row.id,
      service: row.native_service,
      key: operationKey(),
      action:
        action === 'withdraw' || action === 'reset' || action === 'release_rate_limit'
          ? action
          : 'patch',
      input: {
        expected_revision: row.revision,
        ...(action === 'pause' || action === 'resume'
          ? { enabled: action === 'resume' }
          : action === 'discoveryOn' || action === 'discoveryOff'
            ? { discovery_enabled: action === 'discoveryOn' }
            : {}),
      },
    })),
  };
}

export function selectionChanged(plan: KeyPlan, rows: DonationUse[]) {
  const selected = selectedUses(rows, plan.action);
  return (
    plan.writes.length !== selected.length ||
    plan.writes.some(
      (write) =>
        !selected.some(
          (row) =>
            row.id === write.id &&
            row.revision === write.input.expected_revision &&
            row.native_service === write.service,
        ),
    )
  );
}

type Progress = { done: number; sent: boolean; resets: ServiceFailureReset[] };
const initial: Progress = { done: 0, sent: false, resets: [] };

// Services run in order. The prefix is final and at most one service can
// have an unconfirmed result. Changing the visible page never adds more work.
export function useDonationKeyAction(
  role: UseRole,
  donationId: string,
  refresh: () => Promise<void>,
) {
  const cursor = useRef(initial);
  const [progress, show] = useState(initial);
  const update = (value: Progress) => {
    cursor.current = value;
    show(value);
  };
  const record = (result: { failure_reset?: ServiceFailureReset }, context: OperationContext) => {
    context.commit(() => {
      const { done, resets } = cursor.current;
      update({
        done: done + 1,
        sent: false,
        resets: result.failure_reset ? [...resets, result.failure_reset] : resets,
      });
    });
  };
  const operation = useControlChange({
    role,
    write: async (plan: KeyPlan, _key, context) => {
      for (const write of plan.writes.slice(cursor.current.done)) {
        context.assertCurrent();
        update({ ...cursor.current, sent: true });
        const result = await mutateDonationUse(
          role,
          donationId,
          write.id,
          write.action,
          write.input,
          write.key,
          context.signal,
        );
        record(result, context);
      }
    },
    check: async (plan, _key, context) => {
      const step = plan.writes[cursor.current.done];
      if (!step) return 'applied';
      const result = await checkDonationUse(
        role,
        donationId,
        step.id,
        step.action,
        step.input,
        step.key,
        context.signal,
      );
      if (result.status !== 'applied') return result.status;
      record(result, context);
      // The current read ends here. Starting the next item requires consent.
      return cursor.current.done === plan.writes.length ? 'applied' : 'partial';
    },
    refresh,
    onConflict: refresh,
    refreshOnRejection: true,
  });
  return {
    operation,
    progress,
    start: (plan: KeyPlan) => {
      if (!plan.writes.length || operation.isPending || operation.isChecking || operation.unknown)
        return;
      update(initial);
      operation.submit(plan);
    },
  };
}
