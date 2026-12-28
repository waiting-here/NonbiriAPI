import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import {
  type OperationContext,
  useRetainedOperation,
} from '@shared/operations/useRetainedOperation';
import { isApiError, isNotFoundError } from '@shared/query/http';
import {
  coreKeys,
  coreSessionMatchesAccount,
  invalidateConnectionResources,
  storeConfirmedResource,
} from '../queries';
import { decimal, invalidResponse } from '@shared/operations/wire';
import { isOutcomeUnknown } from '../request';
import { connectionWrite } from './api';

export function useMetadataOperation<T extends object>(
  accountId: string,
  path: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  read: (signal: AbortSignal) => Promise<T>,
  onSaved: () => void,
  onConfirmed?: (saved: T) => void,
  result?:
    | {
        key: QueryKey;
        id: string;
        refetchConflict?: (() => unknown) | undefined;
        decode: (value: unknown) => T & { id: string; revision: string };
      }
    | { onReceipt: (value: unknown, input: Record<string, unknown>) => void },
) {
  const client = useQueryClient();
  const projection = result && 'key' in result ? result : undefined;
  const onReceipt = result && 'onReceipt' in result ? result.onReceipt : undefined;
  const cacheKey = projection?.key;
  const isDeletion = method === 'DELETE' || path.endsWith('/purge');
  const write = (input: Record<string, unknown>, key: string, context: OperationContext) =>
    connectionWrite(
      path,
      method,
      input,
      key,
      (value) => {
        if (onReceipt) context.commit(() => onReceipt(value, input));
        if (!projection) return undefined;
        const saved = projection.decode(value);
        if (
          saved.id !== projection.id ||
          BigInt(saved.revision) !==
            BigInt(decimal(input.expected_revision, 'expected revision')) + 1n
        )
          invalidResponse('saved resource receipt');
        return saved;
      },
      context.signal,
    );
  const operation = useRetainedOperation<Record<string, unknown>, void>(
    async (input, key, context) => {
      const saved = await write(input, key, context);
      if (saved && cacheKey) {
        context.commit(() => {
          storeConfirmedResource(client, cacheKey, saved);
          onConfirmed?.(saved);
        });
      }
    },
    async (input, error, context) => {
      const refetch = projection?.refetchConflict;
      if (refetch && isApiError(error) && error.status === 409) {
        // Nothing was written. Refetch the edited object without cancelling
        // reads for newly opened tabs or remounting its parent on a failure.
        context.commit(() => {
          if (!coreSessionMatchesAccount(client, accountId)) return;
          void client.invalidateQueries({
            queryKey: coreKeys.account(accountId),
            refetchType: 'none',
          });
          void refetch();
        });
        return;
      }
      let confirmed = !error;
      let replay: T | undefined;
      if (error && isOutcomeUnknown(error) && context.operationKey) {
        try {
          replay = await write(input, context.operationKey, context);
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
        confirmed && !isDeletion && !onReceipt && (error || (onConfirmed && !projection))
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
          // The current read can contain a later edit. It can update the cache
          // without lending its revision to the draft that was just saved.
          const own = replay ?? saved;
          if (own) onConfirmed?.(own);
          onSaved();
        });
      }
      void invalidateConnectionResources(client, accountId, { confirmedDetail });
      if (confirmed && error) return { operationConfirmed: true };
    },
    coreKeys.all,
  );
  // These writes are recovered by replaying the original request. Other
  // connection actions can read their receipt without resubmitting.
  return { ...operation, repeatsRequest: true };
}
