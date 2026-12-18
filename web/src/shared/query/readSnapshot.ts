import { apiFetch } from './http';

/** Keep the HTTP clock with this read, including when a different page is in
 * the query cache. No response data or clock is shared between requests. */
export type Snapshot<T> = T & { serverNow?: number };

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
  return serverNow === undefined ? data : { ...data, serverNow };
}
