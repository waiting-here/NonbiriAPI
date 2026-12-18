import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { isNotFoundError, isTemporaryReadError } from '@shared/query/http';
import { Button } from '../ui';
import { EmptyState, ErrorState, LoadingState } from '../States';

export function DonationDetailState<T>({
  query,
  children,
}: {
  query: UseQueryResult<T>;
  children: (value: T) => ReactNode;
}) {
  const { t } = useTranslation();
  if (query.isPending) return <LoadingState />;
  const { data, error } = query;
  if (isNotFoundError(error)) {
    return (
      <EmptyState
        title={t('common.operations.charity.donationUnavailable')}
        body={t('common.operations.charity.checkDonationList')}
        action={
          <Button disabled={query.isFetching} onClick={() => void query.refetch()}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  }
  // Keep the same mounted editors on a failed refresh. Only the retry control
  // outside the fieldset should remain active until the detail is current.
  return (
    <>
      {error ? <ErrorState error={error} onRetry={() => void query.refetch()} /> : null}
      {data !== undefined && !query.isPlaceholderData && (!error || isTemporaryReadError(error)) ? (
        <fieldset className="nb-unframed nb-stack" disabled={Boolean(error)}>
          {children(data)}
        </fieldset>
      ) : null}
    </>
  );
}
