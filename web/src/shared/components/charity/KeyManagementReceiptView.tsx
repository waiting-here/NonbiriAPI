import { useTranslation } from 'react-i18next';
import { asRecord } from '@shared/query/normalize';
import type { ManagedDonationKey } from '@shared/operations/charity';
import type { KeyManagementReceipt } from '@shared/operations/keyManagementReceipt';
import { useDateTimeFormatter } from '@shared/utils/datetime';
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
  const charity = 'common.operations.charity.';
  const prefix = charity + 'keyReceipt.';
  const labels: Record<string, string> = {
    safe_note: t(charity + 'safeNote'),
    charity_state: t(charity + 'state'),
    expires_at: t(charity + 'effectiveExpiry'),
    'limits.price': t(charity + 'priceLimitCredits'),
    'limits.calls': t(charity + 'callLimit'),
    'limits.tokens': copy.totalTokens,
    'limits.input_tokens': copy.inputTokens,
    'limits.output_tokens': copy.outputTokens,
    token_reserve: t(charity + 'tokenReserve'),
    input_token_reserve: copy.inputReserve,
    output_token_reserve: copy.outputReserve,
    max_concurrency: t('common.keyLimits.concurrency'),
    max_rpm: t('common.keyLimits.rpm'),
    concurrency_overflow: t('common.keyLimits.concurrencyOverflow'),
    rpm_overflow: t('common.keyLimits.rpmOverflow'),
    concurrency_queue_limit: t('common.keyLimits.concurrencyQueueLimit'),
    rpm_queue_limit: t('common.keyLimits.rpmQueueLimit'),
    key_limits_revision: t(prefix + 'limitsRevision'),
    'streak.generation': t(prefix + 'streakGeneration'),
    'streak.count': t(prefix + 'streakCount'),
    'streak.failure_disabled': t(prefix + 'streakDisabled'),
  };
  const display = (field: string, value: unknown) => {
    if (value === null) {
      if (field === 'expires_at') return t(charity + 'noExpiry');
      if (field.startsWith('limits.')) return t(charity + 'noLimit');
      return t('common.none');
    }
    if (typeof value === 'boolean') return t(value ? 'common.yes' : 'common.no');
    if (field === 'expires_at' && typeof value === 'number') return formatDateTime(value);
    if (typeof value === 'number') return String(value);
    if (typeof value !== 'string') return t('common.notAvailable');
    if (field === 'charity_state')
      return t(charity + 'charityState.' + value, { defaultValue: value });
    if (field.endsWith('_overflow') && (value === 'queue' || value === 'reject'))
      return t('common.keyLimits.' + value);
    return value || t('common.none');
  };
  const rows = Object.entries(labels).flatMap(([field, label]) => {
    const saved = fieldValue(receipt.result, field);
    return saved === undefined ? [] : [{ field, label, saved, current: fieldValue(item, field) }];
  });
  if (receipt.revision !== undefined)
    rows.unshift({
      field: 'revision',
      label: t(prefix + 'revision'),
      saved: receipt.revision,
      current: revision,
    });
  const columns: DataColumn<(typeof rows)[number]>[] = [
    { key: 'field', cell: 'title', header: t(prefix + 'field'), render: (row) => row.label },
    {
      key: 'saved',
      cell: 'meta',
      header: t(prefix + 'saved'),
      render: (row) => display(row.field, row.saved),
    },
  ];
  if (!loading && !refreshFailed) {
    columns.push({
      key: 'current',
      cell: 'meta',
      header: t(prefix + 'current'),
      render: (row) => display(row.field, row.current),
    });
  }
  return (
    <section className="nb-stack">
      <h5>{t(prefix + 'title')}</h5>
      {rows.length > 0 ? (
        <DataTable
          dense
          caption={t(prefix + 'title')}
          rows={rows}
          rowKey={(row) => row.field}
          columns={columns}
        />
      ) : (
        <p>{t(prefix + 'noFields')}</p>
      )}
      {loading && <p role="status">{t(prefix + 'loading')}</p>}
    </section>
  );
}
