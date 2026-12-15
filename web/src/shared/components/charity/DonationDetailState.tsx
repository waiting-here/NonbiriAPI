import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { isTemporaryReadError } from '@shared/query/http';
import { ErrorState, LoadingState } from '../States';

export function DonationDetailState<T>({
  query,
  children,
}: {
  query: UseQueryResult<T>;
  children: (value: T) => ReactNode;
}) {
  if (query.isPending) return <LoadingState />;
  const { data, error } = query;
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
