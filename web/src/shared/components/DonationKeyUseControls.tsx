import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isTemporaryReadError } from '@shared/query/http';
import {
  refreshKeyUses,
  useDonationUses,
  type KeyUseScope,
} from '@shared/operations/useDonationUses';
import { useTranslation } from 'react-i18next';
import { NATIVE_SERVICE_LABEL_KEYS } from '@shared/nativeServices';
import {
  keyActionLabels,
  keyPlan,
  selectedUses,
  selectionChanged,
  useDonationKeyAction,
  type KeyAction,
  type KeyPlan,
} from '@shared/operations/useDonationKeyAction';
import { DonationActionFeedback } from './DonationActionFeedback';
import { Button } from './ui';
import { charityKeys } from '@shared/operations/charity';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorState, LoadingState } from './States';
import { Note } from './ui';
import './DonationKeyUseControls.css';
import { FailureResetDetails } from './FailureResetDetails';
import { DonationRerankSettings } from './DonationRerankSettings';

export function DonationKeyUseControls(props: KeyUseScope) {
  const query = useDonationUses(props);
  return (
    <DonationKeyActions
      key={JSON.stringify([props.role, props.accountId, props.donationId, props.donationKeyId])}
      {...props}
      query={query}
    />
  );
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
  const [withdrawal, setWithdrawal] = useState<{ plan: KeyPlan; sent: boolean } | null>(null);
  const refresh = async () => {
    const queryKey =
      role === 'owner' ? ['user', 'economy', 'donations', accountId] : charityKeys.root(role);
    await Promise.all([
      refreshKeyUses(client, { role, accountId, donationId, donationKeyId }),
      client.invalidateQueries({ queryKey }, { throwOnError: true }),
    ]);
  };
  const { operation, progress, start } = useDonationKeyAction(role, donationId, refresh);
  const rows = !query.error || isTemporaryReadError(query.error) ? (query.data ?? []) : [];
  const unavailable = !query.isSuccess || query.isFetching;
  const busy = operation.isPending || operation.isChecking;
  const locked =
    unavailable || busy || operation.unknown || operation.needsRead || !!operation.refreshError;
  const plan = operation.variables?.input;
  const inDialog = !!withdrawal && (!withdrawal.sent || operation.isPending || operation.unknown);
  const changed =
    withdrawal && !withdrawal.sent && query.isSuccess && selectionChanged(withdrawal.plan, rows);
  const continuing = operation.unknown && !progress.sent;
  const begin = (action: KeyAction) => {
    if (locked) return;
    const next = keyPlan(rows, action);
    if (!next.writes.length) return;
    if (action === 'withdraw') {
      setWithdrawal({ plan: next, sent: false });
    } else {
      setWithdrawal(null);
      start(next);
    }
  };
  const button = (action: KeyAction) =>
    selectedUses(rows, action).length ? (
      <Button disabled={locked} onClick={() => begin(action)}>
        {t(keyActionLabels[action])}
      </Button>
    ) : null;
  const scope = <p>{t('common.connections.retryKey', { id: donationId, key: donationKeyId })}</p>;
  const serviceNames = (plan: KeyPlan, skip: number) => (
    <ul className="nb-small">
      {plan.writes.slice(skip).map((row) => (
        <li key={row.id}>{t(NATIVE_SERVICE_LABEL_KEYS[row.service])}</li>
      ))}
    </ul>
  );
  const state = (index: number) => {
    if (index < progress.done) return t('common.connections.serviceCompleted');
    if (index > progress.done || !progress.sent) return t('common.connections.serviceNotStarted');
    if (operation.unknown || operation.superseded) return t('common.connections.serviceUnknown');
    if (operation.isError) return t('common.connections.serviceNotApplied');
    return t('common.connections.serviceRunning');
  };
  const feedback = plan ? (
    <>
      {!operation.isSuccess && (
        <div className="nb-small">
          <strong>
            {t(keyActionLabels[plan.action])} ·{' '}
            {t('common.connections.servicesSaved', {
              done: progress.done,
              total: plan.writes.length,
            })}
          </strong>
          <ul>
            {plan.writes.map((row, index) => (
              <li key={row.id}>
                {t(NATIVE_SERVICE_LABEL_KEYS[row.service])} · {state(index)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <FailureResetDetails services={progress.resets} />
      <DonationActionFeedback
        operation={operation}
        inDialog={inDialog}
        title={t(keyActionLabels[plan.action])}
        disabled={unavailable}
        continuing={continuing}
        danger={plan.action === 'withdraw'}
        details={
          <>
            {scope}
            {serviceNames(plan, progress.done)}
          </>
        }
      />
    </>
  ) : null;
  return (
    <div className="donation-key-use-controls nb-stack nb-stack--sm">
      {query.isPending ? <LoadingState /> : null}
      {query.error && (!operation.refreshError || operation.unknown) ? (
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
            {button('pause')}
            {button('resume')}
            {button('discoveryOn')}
            {button('discoveryOff')}
            {button('withdraw')}
          </>
        ) : null}
        {button('reset')}
        {button('release_rate_limit')}
      </div>
      {!inDialog ? feedback : null}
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
        open={inDialog}
        title={t('common.connections.withdrawPendingContent')}
        description={t('common.connections.withdrawKeepsApproved')}
        confirmLabel={
          withdrawal?.sent
            ? t(
                continuing
                  ? 'common.connections.continueServices'
                  : 'common.connections.retryOriginal',
              )
            : t('common.connections.withdrawPendingContent')
        }
        busy={busy}
        confirmDisabled={
          unavailable || !!changed || (withdrawal?.sent ? !operation.retryable : locked)
        }
        onCancel={() => setWithdrawal(null)}
        onConfirm={() => {
          if (!withdrawal || busy || unavailable || changed) return;
          if (withdrawal.sent) {
            if (operation.retryable) void operation.retry();
          } else if (!locked) {
            setWithdrawal({ ...withdrawal, sent: true });
            start(withdrawal.plan);
          }
        }}
        danger
      >
        {scope}
        {changed ? <Note tone="warn">{t('common.connections.changedSelection')}</Note> : null}
        {withdrawal?.sent ? feedback : withdrawal ? serviceNames(withdrawal.plan, 0) : null}
      </ConfirmDialog>
    </div>
  );
}
