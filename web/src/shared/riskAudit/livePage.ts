import { ApiError } from '@shared/query/http';
import type { Filters, Page, TaskKind } from './api';
import type { UsageSignal } from './auditWindow';

export const livePageSize = 20;
export const automaticReads = 32;

export interface ReviewTime {
  from: number;
  to: number;
  watermark?: string;
  revision?: string;
}
export interface Cursor {
  after: string;
  after_at?: number;
}
export interface ReadStep {
  time?: ReviewTime;
  cursor?: Cursor;
  count: number;
}

export class ReviewChanged extends Error {}

export function liveFilters(
  kind: TaskKind,
  filters: Filters,
  signal: UsageSignal,
  step: ReadStep,
): Filters {
  return {
    view: kind === 'shared_ips' ? undefined : 'matches',
    limit: Math.max(1, livePageSize - step.count),
    kind: filters.kind,
    from: step.time?.from ?? filters.from,
    to: step.time?.to ?? filters.to,
    lookback_hours: step.time ? undefined : filters.lookback_hours,
    model: kind === 'client_hits' ? filters.model : undefined,
    signal: kind === 'users' ? signal : undefined,
    watermark: step.time?.watermark,
    ...step.cursor,
  };
}

function progresses(kind: TaskKind, next: Cursor, previous?: Cursor) {
  if (!next.after) return false;
  if (kind === 'shared_ips') return next.after !== previous?.after;
  if (!/^[1-9][0-9]{0,18}$/.test(next.after)) return false;
  if (kind === 'client_hits') {
    if (next.after_at === undefined) return false;
    if (previous?.after_at !== undefined && next.after_at !== previous.after_at)
      return next.after_at > previous.after_at;
  }
  return !previous || BigInt(next.after) > BigInt(previous.after);
}

// Only the current page is retained. A full page of filtered results is
// followed by a one-hit read. Keep its starting cursor, not the hit itself,
// so the next page is read again with current grants and retained records.
export function livePart<T>(page: Page<T>, step: ReadStep, kind: TaskKind, signal: UsageSignal) {
  const { from, to, watermark, revision, coverage, scanned } = page;
  const time = { from, to, watermark, revision };
  if (
    step.time &&
    (from !== step.time.from ||
      to !== step.time.to ||
      watermark !== step.time.watermark ||
      revision !== step.time.revision)
  ) {
    throw new ReviewChanged();
  }
  const probing = step.count === livePageSize;
  const firstHit = probing && page.items.length > 0;
  const cursor = { after: page.next, after_at: page.next_at };
  if (
    from >= to ||
    page.items.length > Math.max(1, livePageSize - step.count) ||
    (page.has_more && !progresses(kind, cursor, step.cursor))
  ) {
    throw new ApiError('invalid_response', 'The review could not advance.', 0);
  }
  const count = step.count + page.items.length;
  const alreadyFiltered = kind === 'shared_ips' || (kind === 'users' && !signal);
  const canTurn = alreadyFiltered && count === livePageSize;
  const more = page.has_more && coverage !== 'bounded_scan';
  return {
    time,
    scanned,
    coverage,
    items: probing ? [] : page.items,
    next: firstHit ? step.cursor : more && canTurn ? cursor : undefined,
    resume: more && !firstHit && !canTurn ? { time, cursor, count } : undefined,
  };
}
