/** Some embedded browsers support AbortController but lack the newer signal methods. */
export function abortReason(signal: AbortSignal) {
  return signal.reason === undefined
    ? new DOMException('The operation was aborted.', 'AbortError')
    : signal.reason;
}

export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortReason(signal);
}

/** Stop on the first cancellation or deadline. Detach even when the request succeeds. */
export async function withSignal<T>(
  sources: AbortSignal[],
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs?: number,
): Promise<T> {
  for (const source of sources) throwIfAborted(source);
  const controller = new AbortController();
  const cancel = (event: Event) => controller.abort(abortReason(event.target as AbortSignal));
  for (const source of sources) source.addEventListener('abort', cancel, { once: true });
  const timer =
    timeoutMs === undefined
      ? undefined
      : globalThis.setTimeout(
          () => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')),
          timeoutMs,
        );
  try {
    return await run(controller.signal);
  } finally {
    globalThis.clearTimeout(timer);
    for (const source of sources) source.removeEventListener('abort', cancel);
  }
}
