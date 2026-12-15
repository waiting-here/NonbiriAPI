import { Suspense, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '@shared/query/http';
import { Fold } from '@shared/components/ui/Fold';
import { isHeaderCapacity, type DiagnosticRole } from './api';
import { LoadingState } from '@shared/components/States';
import { LazyIndependentDiagnostics } from './LazyIndependentDiagnostics';
import { HeaderCapacitySummary } from './HeaderCapacitySummary';
import { Button } from '@shared/components/ui/Button';

interface Capacity {
  headers?: unknown;
  headers_unavailable?: boolean;
  budget_bytes: number;
  used_bytes: number;
  capacity_omissions: number;
  unavailable: number;
  current_missing: number;
}

export function RawStorageSummary({
  role,
  accountID,
}: {
  role: DiagnosticRole;
  accountID: string;
}) {
  const { t } = useTranslation();
  const [showRecords, setShowRecords] = useState(false);
  const root = role === 'admin' ? '/admin/api' : '/api/steward';
  const capacity = useQuery({
    queryKey: [role === 'admin' ? 'admin' : 'user', 'diagnostic-capacity', accountID],
    queryFn: ({ signal }) => apiFetch<Capacity>(`${root}/logs/diagnostic-capacity`, { signal }),
    retry: false,
  });
  const value = capacity.isError ? undefined : capacity.data;
  if (capacity.isPending) return null;
  return (
    <div className="nb-stack nb-stack--sm">
      <div className="nb-inline">
        {isHeaderCapacity(value?.headers) ? (
          <HeaderCapacitySummary role={role} value={value.headers} />
        ) : (
          (!value || value.headers_unavailable || value.headers != null) && (
            <span role="status">
              {t('common.operations.logs.presentation.capacityUnavailable')}
            </span>
          )
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={capacity.isFetching}
          onClick={() => void capacity.refetch()}
        >
          {t('common.operations.logs.presentation.refreshCapacity')}
        </Button>
      </div>
      {value && (
        <div className={value.current_missing ? 'log-storage log-storage--warn' : 'log-storage'}>
          <Fold
            title={t('common.operations.logs.presentation.storage')}
            summary={t('common.operations.logs.presentation.storageSummary', {
              used: (value.used_bytes / 1_048_576).toFixed(2),
              budget: (value.budget_bytes / 1_048_576).toFixed(0),
              count: value.capacity_omissions + value.unavailable,
            })}
          >
            <small>
              {t('common.operations.logs.presentation.storageFailures', {
                count: value.unavailable,
                capacity: value.capacity_omissions,
                current: value.current_missing ?? 0,
              })}
            </small>
            <p>{t('common.operations.logs.presentation.storageHistoryHelp')}</p>
            <button
              className="nb-btn nb-btn--secondary"
              type="button"
              aria-expanded={showRecords}
              onClick={() => setShowRecords(!showRecords)}
            >
              {t(
                showRecords
                  ? 'common.operations.logs.presentation.hideStorageRecords'
                  : 'common.operations.logs.presentation.storageRecords',
              )}
            </button>
            {showRecords ? (
              <Suspense fallback={<LoadingState />}>
                <LazyIndependentDiagnostics
                  role={role}
                  scopeReady
                  accountId={accountID}
                  storage
                  initialQuery={{
                    filter: { kind: 'all', storage: 'missing', lookback_hours: 720 },
                    position: { page: 1, cursors: [undefined] },
                  }}
                />
              </Suspense>
            ) : null}
          </Fold>
        </div>
      )}
    </div>
  );
}
