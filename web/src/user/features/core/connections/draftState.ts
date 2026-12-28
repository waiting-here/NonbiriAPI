import type { ConnectionOperation } from './OperationNotice';

export interface DraftReadback {
  error: unknown;
  isFetching: boolean;
  refetch: () => unknown;
}

export function draftReview(
  operation: ConnectionOperation,
  revision: string | undefined,
  expected: string,
  readback?: DraftReadback,
) {
  const locked =
    operation.isPending ||
    operation.outcome === 'unknown' ||
    operation.outcome === 'refresh-failed';
  const newer = revision !== undefined && BigInt(revision) > BigInt(expected);
  const required = newer || (revision !== undefined && operation.outcome === 'conflict');
  return {
    operation,
    readback,
    revision,
    locked,
    required,
    ready: newer && !locked && !readback?.isFetching && !readback?.error,
    blocked: locked || required || Boolean(readback?.error),
  };
}
