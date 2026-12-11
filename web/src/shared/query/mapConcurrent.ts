import { throwIfAborted } from '@shared/query/cancellation';
/** Read independent pages or targets in input order, with at most four requests in flight. */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  signal: AbortSignal,
  load: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  await Promise.all(
    Array.from({ length: Math.min(4, items.length) }, async () => {
      while (!failed && next < items.length) {
        throwIfAborted(signal);
        const index = next++;
        try {
          results[index] = await load(items[index]!);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
  throwIfAborted(signal);
  return results;
}
