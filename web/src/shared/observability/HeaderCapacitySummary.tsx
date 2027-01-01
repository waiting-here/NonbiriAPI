import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { withWordBreaks } from '@shared/components/messageText';
import { Note } from '@shared/components/ui/Note';
import type { DiagnosticRole, HeaderCapacity } from './api';
import './observability.css';

function size(bytes: number) {
  if (bytes < 1024) return `${bytes}\u00a0B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)}\u00a0KiB`;
  return `${Number((bytes / 1048576).toFixed(2))}\u00a0MiB`;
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
  const title = (
    <span className={value.near_limit ? 'header-capacity' : 'header-capacity nb-small'}>
      {withWordBreaks(summary, ['响应头', '已用', '剩余'])}
    </span>
  );
  if (!value.near_limit) return title;
  return (
    <Note tone="warn" title={title}>
      <div>
        <span className="header-capacity">
          {withWordBreaks(
            value.remaining_bytes === 0
              ? t('common.operations.logs.presentation.headersFull')
              : t('common.operations.logs.presentation.headersNearLimit'),
            ['已用', '剩余', '容量', '处理', '保存', '头信息'],
          )}
        </span>{' '}
        {role === 'admin' && (
          <Link to="/settings?group=limits">
            {t('common.operations.logs.presentation.headerSettings')}
          </Link>
        )}
      </div>
    </Note>
  );
}
