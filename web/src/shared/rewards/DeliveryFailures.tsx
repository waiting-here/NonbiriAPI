import { rejectionLabels } from '@shared/rewards/copy';
import { useState } from 'react';
import { adminCreditRequest } from './adminSession';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '@shared/query/http';
import { queryPath } from '@shared/operations/api';
import { CursorPagination } from '@shared/operations/CursorPagination';
import { ErrorState, EmptyState, LoadingState } from '@shared/components/States';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { rewardKeys, type Page } from './api';
interface Failure {
  id: number;
  user_id: string;
  reason: string;
  at: number;
}
export function DeliveryFailures({ account, campaign }: { account: string; campaign: string }) {
  const { t } = useTranslation();
  const time = useDateTimeFormatter();
  const [cursor, setCursor] = useState('');
  const [pages, setPages] = useState<string[]>([]);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: [...rewardKeys.list(account), 'failures', campaign, cursor],
    staleTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      adminCreditRequest(client, () =>
        apiFetch<Page<Failure>>(
          queryPath('/admin/api/rewards/failures', { campaign_id: campaign, cursor }),
          { signal },
        ),
      ),
  });
  if (query.isPending) return <LoadingState />;
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return (
    <div className="nb-stack nb-stack--sm">
      {query.data?.items.length === 0 ? (
        <EmptyState title={t('common.rewards.noFailures')} body={t('common.rewards.retryHelp')} />
      ) : (
        query.data?.items.map((f) => (
          <p key={f.id} className="nb-small">
            <span className="mono">{t('common.rewards.recipient', { id: f.user_id })}</span> ·{' '}
            {t(rejectionLabels[f.reason === 'capacity' ? 'capacity' : 'delivery'])} · {time(f.at)}
          </p>
        ))
      )}
      {(pages.length > 0 || query.data?.next_cursor) && (
        <CursorPagination
          page={pages.length + 1}
          nextCursor={query.data?.next_cursor}
          onPrevious={() => {
            setCursor(pages.at(-1) ?? '');
            setPages(pages.slice(0, -1));
          }}
          onNext={(next) => {
            setPages([...pages, cursor]);
            setCursor(next);
          }}
        />
      )}
    </div>
  );
}
