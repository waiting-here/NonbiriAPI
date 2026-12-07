import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Note } from '@shared/components/ui/Note';
import type { DiagnosticRole } from './api';

export interface HeaderCapacity {
  budget_bytes: number;
  used_bytes: number;
  remaining_bytes: number;
  near_limit: boolean;
}

export function isHeaderCapacity(value: unknown): value is HeaderCapacity {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<HeaderCapacity>;
  return (
    [item.budget_bytes, item.used_bytes, item.remaining_bytes].every(Number.isFinite) &&
    typeof item.near_limit === 'boolean'
  );
}

function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${Number((bytes / 1048576).toFixed(2))} MiB`;
}

export function HeaderCapacitySummary({
  value,
  role,
}: {
  value: HeaderCapacity;
  role: DiagnosticRole;
}) {
  const { t } = useTranslation();
  const summary = t('common.operations.logs.presentation.headerBudget', {
    used: size(value.used_bytes),
    budget: size(value.budget_bytes),
    remaining: size(value.remaining_bytes),
  });
  if (!value.near_limit) return <span className="nb-small">{summary}</span>;
  return (
    <Note tone="warn" title={summary}>
      <div>
        {value.remaining_bytes === 0
          ? t('common.operations.logs.presentation.headersFull')
          : t('common.operations.logs.presentation.headersNearLimit')}{' '}
        {role === 'admin' && (
          <Link to="/settings?group=limits">
            {t('common.operations.logs.presentation.headerSettings')}
          </Link>
        )}
      </div>
    </Note>
  );
}
