import { useTranslation } from 'react-i18next';
import { asRecord } from '@shared/query/normalize';
import type { CharityState, ManagedDonationKey } from '@shared/operations/charity';
import type { KeyManagementReceipt } from '@shared/operations/keyManagementReceipt';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { charityStateKey } from './managementFields';
import { charityControlCopy } from '../charityControlCopy';
import { DataTable, type DataColumn } from '../ui/DataTable';

function fieldValue(value: unknown, path: string): unknown {
  for (const key of path.split('.')) value = asRecord(value)?.[key];
  return value;
}

export function KeyManagementReceiptView({
  receipt,
  item,
  revision,
  loading,
  refreshFailed,
}: {
  receipt: KeyManagementReceipt;
  item: ManagedDonationKey;
  revision: string;
  loading: boolean;
  refreshFailed: boolean;
}) {
  const { t, i18n } = useTranslation();
  const formatDateTime = useDateTimeFormatter();
  const copy = charityControlCopy(i18n.language);
  const labels: Record<string, string> = {
    safe_note: t('common.operations.charity.safeNote'),
    charity_state: t('common.operations.charity.state'),
    expires_at: t('common.operations.charity.effectiveExpiry'),
    'limits.price': t('common.operations.charity.priceLimitCredits'),
    'limits.calls': t('common.operations.charity.callLimit'),
    'limits.tokens': copy.totalTokens,
    'limits.input_tokens': copy.inputTokens,
    'limits.output_tokens': copy.outputTokens,
    token_reserve: t('common.operations.charity.tokenReserve'),
    input_token_reserve: copy.inputReserve,
    output_token_reserve: copy.outputReserve,
    max_concurrency: t('common.keyLimits.concurrency'),
    max_rpm: t('common.keyLimits.rpm'),
    concurrency_overflow: t('common.keyLimits.concurrencyOverflow'),
    rpm_overflow: t('common.keyLimits.rpmOverflow'),
    concurrency_queue_limit: t('common.keyLimits.concurrencyQueueLimit'),
    rpm_queue_limit: t('common.keyLimits.rpmQueueLimit'),
    key_limits_revision: t('common.operations.charity.keyReceipt.limitsRevision'),
    'streak.generation': t('common.operations.charity.keyReceipt.streakGeneration'),
    'streak.count': t('common.operations.charity.keyReceipt.streakCount'),
    'streak.failure_disabled': t('common.operations.charity.keyReceipt.streakDisabled'),
  };
  const display = (field: string, value: unknown) => {
    if (value === null) {
      if (field === 'expires_at') return t('common.operations.charity.noExpiry');
      if (field.startsWith('limits.')) return t('common.operations.charity.noLimit');
      return t('common.none');
    }
    if (typeof value === 'boolean') return t(value ? 'common.yes' : 'common.no');
    if (field === 'expires_at' && typeof value === 'number') return formatDateTime(value);
    if (typeof value === 'number') return String(value);
    if (typeof value !== 'string') return t('common.notAvailable');
    if (field === 'charity_state')
      return t(charityStateKey(value as CharityState), { defaultValue: value });
    if (field.endsWith('_overflow') && (value === 'queue' || value === 'reject'))
      return t(value === 'queue' ? 'common.keyLimits.queue' : 'common.keyLimits.reject');
    return value || t('common.none');
  };
  const rows = Object.entries(labels).flatMap(([field, label]) => {
    const saved = fieldValue(receipt.result, field);
    return saved === undefined ? [] : [{ field, label, saved, current: fieldValue(item, field) }];
  });
  if (receipt.revision !== undefined)
    rows.unshift({
      field: 'revision',
      label: t('common.operations.charity.keyReceipt.revision'),
      saved: receipt.revision,
      current: revision,
    });
  const columns: DataColumn<(typeof rows)[number]>[] = [
    {
      key: 'field',
      cell: 'title',
      header: t('common.operations.charity.keyReceipt.field'),
      render: (row) => row.label,
    },
    {
      key: 'saved',
      cell: 'meta',
      header: t('common.operations.charity.keyReceipt.saved'),
      render: (row) => display(row.field, row.saved),
    },
  ];
  if (!loading && !refreshFailed) {
    columns.push({
      key: 'current',
      cell: 'meta',
      header: t('common.operations.charity.keyReceipt.current'),
      render: (row) => display(row.field, row.current),
    });
  }
  return (
    <section className="nb-stack">
      <h5>{t('common.operations.charity.keyReceipt.title')}</h5>
      {rows.length > 0 ? (
        <DataTable
          dense
          caption={t('common.operations.charity.keyReceipt.title')}
          rows={rows}
          rowKey={(row) => row.field}
          columns={columns}
        />
      ) : (
        <p>{t('common.operations.charity.keyReceipt.noFields')}</p>
      )}
      {loading && <p role="status">{t('common.operations.charity.keyReceipt.loading')}</p>}
    </section>
  );
}
