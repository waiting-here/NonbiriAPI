import { apiFetch } from './http';
import { MAX_UNIX_SECOND } from '@shared/operations/wire';

/** Keep the HTTP clock with this read, including when a different page is in
 * the query cache. No response data or clock is shared between requests. */
export type Snapshot<T> = T & { serverNow?: number; refreshAt?: number };

export async function readSnapshot<T extends object>(
  path: string,
  decode: (value: unknown) => T,
  { signal }: { signal?: AbortSignal },
): Promise<Snapshot<T>> {
  let serverNow: number | undefined;
  const value = await apiFetch<unknown>(path, {
    signal,
    readHeaders(headers) {
      const date = Date.parse(headers.get('Date') ?? '');
      if (Number.isFinite(date) && date > 0) serverNow = Math.floor(date / 1000);
    },
  });
  const data = decode(value);
  const next =
    value && typeof value === 'object' && 'refresh_at' in value ? value.refresh_at : undefined;
  const refreshAt =
    typeof next === 'number' && Number.isSafeInteger(next) && next > 0 && next <= MAX_UNIX_SECOND
      ? next
      : undefined;
  return {
    ...data,
    ...(serverNow === undefined ? {} : { serverNow }),
    ...(refreshAt === undefined ? {} : { refreshAt }),
  };
}
