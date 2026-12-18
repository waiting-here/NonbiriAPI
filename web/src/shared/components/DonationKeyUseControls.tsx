import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isTemporaryReadError } from '@shared/query/http';
import {
  refreshKeyUses,
  useDonationUses,
  type KeyUseScope,
} from '@shared/operations/useDonationUses';
import { useTranslation } from 'react-i18next';
import { operationKey, responseOutcomeUnknown } from '@shared/operations/api';
import { mutateDonationUse, type DonationUse } from '@shared/operations/donationUses';
import {
  useRetainedOperation,
  type OperationContext,
} from '@shared/operations/useRetainedOperation';
import { charityKeys } from '@shared/operations/charity';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorState, LoadingState } from './States';
import { Note } from './ui';
import './DonationKeyUseControls.css';
import { FailureResetDetails } from './FailureResetDetails';
import type { ServiceFailureReset } from '@shared/operations/failureReset';
import { DonationRerankSettings } from './DonationRerankSettings';

type Write = {
  id: string;
  key: string;
  action: 'patch' | 'withdraw' | 'reset' | 'release_rate_limit';
  input: Record<string, unknown>;
};
type Action =
  'pause' | 'resume' | 'discoveryOn' | 'discoveryOff' | 'withdraw' | 'reset' | 'release_rate_limit';

export function DonationKeyUseControls(props: KeyUseScope) {
  const query = useDonationUses(props);
  return <DonationKeyActions {...props} query={query} />;
}

export function DonationKeyActions({
  role,
  accountId,
  donationId,
  donationKeyId,
  query,
}: KeyUseScope & {
  query: ReturnType<typeof useDonationUses>;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const root = role === 'admin' ? ['admin', 'operations'] : ['user'];
  const receipts = useRef(new Set<string>());
  const [resets, setResets] = useState<ServiceFailureReset[]>([]);
  const [confirm, setConfirm] = useState<Write[] | null>(null);
  const refresh = async () => {
    const queryKey =
      role === 'owner' ? ['user', 'economy', 'donations', accountId] : charityKeys.root(role);
    await Promise.all([
      refreshKeyUses(client, { role, accountId, donationId, donationKeyId }),
      client.invalidateQueries({ queryKey }, { throwOnError: true }),
    ]);
  };
  const run = async (writes: Write[], context: OperationContext) => {
    for (const write of writes) {
      context.assertCurrent();
      if (receipts.current.has(write.key)) continue;
      const result = await mutateDonationUse(
        role,
        donationId,
        write.id,
        write.action,
        write.input,
        write.key,
        context.signal,
      );
      context.commit(() => {
        receipts.current.add(write.key);
        if (result.failure_reset) setResets((previous) => [...previous, result.failure_reset!]);
      });
    }
  };
  const operation = useRetainedOperation<Write[], void>(
    (writes, _key, context) => run(writes, context),
    async (writes, error, context) => {
      if (error && responseOutcomeUnknown(error)) await run(writes, context);
      if (!error || responseOutcomeUnknown(error)) context.commit(() => setConfirm(null));
      await refresh();
      if (error && responseOutcomeUnknown(error)) return { operationConfirmed: true };
    },
    root,
  );
  const rows = !query.error || isTemporaryReadError(query.error) ? (query.data ?? []) : [];
  const hasSource = (row: DonationUse) =>
    Boolean(row.pending?.discovery_source_id || row.approved?.discovery_source_id);
  const applicable = (action: Action) =>
    rows.filter((row) => {
      if (action === 'reset' || action === 'release_rate_limit')
        return row.capabilities.can_reset_failures && row.approved;
      if (!row.capabilities.can_manage || (!row.pending && !row.approved)) return false;
      if (action === 'withdraw') return row.pending;
      if (action === 'pause') return row.enabled;
      if (action === 'resume') return !row.enabled;
      return hasSource(row) && row.discovery_enabled === (action === 'discoveryOff');
    });
  const locked =
    !query.isSuccess ||
    query.isFetching ||
    operation.isPending ||
    operation.outcome === 'unknown' ||
    Boolean(operation.refreshError);
  const begin = (action: Action) => {
    operation.reset();
    receipts.current.clear();
    setResets([]);
    const writes = applicable(action).map((row): Write => ({
      id: row.id,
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
    }));
    if (action === 'withdraw') setConfirm(writes);
    else operation.mutate(writes);
  };
  const button = (action: Action, key: string) =>
    applicable(action).length ? (
      <button
        type="button"
        className="nb-btn nb-btn--secondary"
        disabled={locked}
        onClick={() => begin(action)}
      >
        {t(key)}
      </button>
    ) : null;
  const feedback = (
    <>
      {operation.error ? <ErrorState error={operation.error} /> : null}
      {operation.outcome === 'unknown' ? (
        <Note tone="warn">
          <p>{t('common.connections.unknownResult')}</p>
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={operation.isPending}
            onClick={() => void operation.check()}
          >
            {t('common.connections.checkResult')}
          </button>
        </Note>
      ) : null}
      {operation.refreshError ? (
        <ErrorState
          error={operation.refreshError}
          onRetry={operation.isSuccess ? () => void operation.refresh() : undefined}
        />
      ) : null}
    </>
  );
  return (
    <div className="donation-key-use-controls nb-stack nb-stack--sm">
      {query.isPending ? <LoadingState /> : null}
      {query.error && !operation.refreshError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : null}
      {query.isSuccess &&
        (rows.length === 0 ? (
          <p>{t('common.governance.noUses')}</p>
        ) : !rows.some(
            (row) => row.capabilities.can_manage || row.capabilities.can_reset_failures,
          ) ? (
          <p>{t('common.governance.readOnlyUses')}</p>
        ) : null)}
      <div className="nb-actions">
        {role === 'owner' ? (
          <>
            {button('pause', 'common.connections.pauseSharedKey')}
            {button('resume', 'common.connections.resumeSharedKey')}
            {button('discoveryOn', 'common.connections.enableKeyDiscovery')}
            {button('discoveryOff', 'common.connections.disableKeyDiscovery')}
            {button('withdraw', 'common.connections.withdrawPendingContent')}
          </>
        ) : null}
        {button('reset', 'common.governance.resetUses')}
        {button('release_rate_limit', 'common.connections.releaseKeyRateLimit')}
      </div>
      {operation.isSuccess ? <Note tone="ok">{t('common.outcome.saved')}</Note> : null}
      <FailureResetDetails services={resets} />
      {!confirm ? feedback : null}
      {rows
        .filter((row) => row.native_service === 'rerank')
        .map((row) => (
          <DonationRerankSettings
            key={row.id}
            role={role}
            donationId={donationId}
            use={row}
            refresh={refresh}
            disabled={locked}
          />
        ))}
      <ConfirmDialog
        open={Boolean(confirm)}
        title={t('common.connections.withdrawPendingContent')}
        description={t('common.connections.withdrawKeepsApproved')}
        confirmLabel={t('common.connections.withdrawPendingContent')}
        busy={operation.isPending}
        confirmDisabled={locked}
        onCancel={() => setConfirm(null)}
        onConfirm={() => confirm && operation.mutate(confirm)}
        danger
      >
        {feedback}
      </ConfirmDialog>
    </div>
  );
}
