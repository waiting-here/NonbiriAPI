import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { isNotFoundError } from '@shared/query/http';
import { coreKeys, storeConfirmedResource } from '../queries';
import { invalidResponse } from '@shared/operations/wire';
import { isOutcomeUnknown } from '../request';
import { connectionWrite } from './api';

export function useMetadataOperation<T extends object>(
  accountId: string,
  path: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  read: (signal: AbortSignal) => Promise<T>,
  onSaved: () => void,
  onConfirmedRead?: (saved: T) => void,
  projection?: {
    key: QueryKey;
    id: string;
    decode: (value: unknown) => T & { id: string };
  },
) {
  const client = useQueryClient();
  const cacheKey = projection?.key;
  const isDeletion = method === 'DELETE' || path.endsWith('/purge');
  const operation = useRetainedOperation<Record<string, unknown>, void>(
    async (input, key, context) => {
      const saved = await connectionWrite(
        path,
        method,
        input,
        key,
        (value) => projection?.decode(value),
        context.signal,
      );
      if (saved && projection && cacheKey) {
        if (saved.id !== projection.id) invalidResponse('saved resource identity');
        context.commit(() => {
          storeConfirmedResource(client, cacheKey, saved);
          onConfirmedRead?.(client.getQueryData<T>(cacheKey) ?? saved);
        });
      }
    },
    async (input, error, context) => {
      let confirmed = !error;
      if (error && isOutcomeUnknown(error) && context.operationKey) {
        try {
          await connectionWrite(
            path,
            method,
            input,
            context.operationKey,
            () => undefined,
            context.signal,
          );
          confirmed = true;
        } catch (caught) {
          if (!isDeletion || !isNotFoundError(caught)) throw caught;
          try {
            await read(context.signal);
          } catch (readError) {
            if (isNotFoundError(readError)) confirmed = true;
            else throw readError;
          }
        }
      }
      const saved =
        confirmed && !isDeletion && (error || (onConfirmedRead && !projection))
          ? await read(context.signal)
          : undefined;
      context.assertCurrent();
      if (error && saved && cacheKey && projection) {
        if (!('id' in saved) || saved.id !== projection.id)
          invalidResponse('current resource identity');
        storeConfirmedResource(client, cacheKey, saved);
      }
      const confirmedDetail =
        confirmed && cacheKey
          ? client.getQueryCache().find({ queryKey: cacheKey, exact: true })
          : undefined;
      if (confirmed) {
        context.commit(() => {
          if (saved) onConfirmedRead?.(saved);
          onSaved();
        });
      }
      void client.invalidateQueries({
        queryKey: coreKeys.account(accountId),
        predicate: (query) => query !== confirmedDetail,
      });
      void client.invalidateQueries({
        queryKey: ['user', 'economy', 'endpoint-choices', accountId],
      });
      if (confirmed && error) return { operationConfirmed: true };
    },
    coreKeys.all,
  );
  // These writes are recovered by replaying the original request. Other
  // connection actions can read their receipt without resubmitting.
  return { ...operation, repeatsRequest: true };
}
