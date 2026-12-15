import {
  keyLimitChanges,
  keyQueueDraft,
  parseKeyLimit,
  type KeyLimitsDraft,
  type KeyLimitsProjection,
} from './keyQueue';

export const reviewGroups = ['note', 'concurrency', 'rpm'] as const;
export type ReviewGroup = (typeof reviewGroups)[number];
export type ReviewChoice = 'latest' | 'mine';

interface SavedLimits {
  limits: KeyLimitsProjection;
  note?: string;
}

export interface LimitFields extends KeyLimitsDraft {
  note: string;
}

export interface LimitsEdit<T extends SavedLimits = SavedLimits> extends LimitFields {
  baseline: T;
  conflicts: Partial<Record<ReviewGroup, LimitFields>>;
}

export function savedFields(value: SavedLimits): LimitFields {
  return {
    note: value.note ?? '',
    concurrency: value.limits.max_concurrency?.toString() ?? '',
    rpm: value.limits.max_rpm?.toString() ?? '',
    queue: keyQueueDraft(value.limits),
  };
}

export function editLimits<T extends SavedLimits>(baseline: T): LimitsEdit<T> {
  return { ...savedFields(baseline), baseline, conflicts: {} };
}

function sameSettings(a: LimitFields, b: LimitFields, group: ReviewGroup) {
  if (group === 'note') return a.note === b.note;
  const mode = `${group}_overflow` as const,
    cap = `${group}_queue_limit` as const;
  return (
    parseKeyLimit(a[group]) === parseKeyLimit(b[group]) &&
    a.queue[mode] === b.queue[mode] &&
    (a.queue[mode] === 'reject' ||
      parseKeyLimit(a.queue[cap], true) === parseKeyLimit(b.queue[cap], true))
  );
}

function copyGroup(target: LimitFields, source: LimitFields, group: ReviewGroup) {
  target[group] = source[group];
  if (group === 'note') return;
  const mode = `${group}_overflow` as const,
    cap = `${group}_queue_limit` as const;
  target.queue[mode] = source.queue[mode];
  target.queue[cap] = source.queue[cap];
}

export const needsReview = (edit: LimitsEdit) => Object.keys(edit.conflicts).length > 0;

export function hasLimitEdits(edit: LimitsEdit) {
  const { limits, note } = edit.baseline;
  if (limits.max_concurrency == null || limits.max_rpm == null) return false;
  const changes = keyLimitChanges(edit, limits);
  return (
    needsReview(edit) || edit.note !== (note ?? '') || !changes || Object.keys(changes).length > 0
  );
}

export function compareLimits<T extends SavedLimits>(
  edit: LimitsEdit<T>,
  baseline: T,
): LimitsEdit<T> {
  const original = savedFields(edit.baseline),
    latest = savedFields(baseline);
  const result: LimitsEdit<T> = { ...edit, queue: { ...edit.queue }, baseline, conflicts: {} };
  for (const group of reviewGroups) {
    // A second refresh is not a decision. Compare unresolved changes with
    // the version the editor originally used, not the last refresh.
    const previous = edit.conflicts[group] ?? original;
    if (sameSettings(latest, previous, group)) continue;
    if (!edit.conflicts[group] && sameSettings(edit, previous, group))
      copyGroup(result, latest, group);
    else if (!sameSettings(edit, latest, group)) result.conflicts[group] = previous;
  }
  return result;
}

export function resolveLimits<T extends SavedLimits>(
  edit: LimitsEdit<T>,
  group: ReviewGroup,
  choice: ReviewChoice,
): LimitsEdit<T> {
  if (!edit.conflicts[group]) return edit;
  const result = { ...edit, queue: { ...edit.queue }, conflicts: { ...edit.conflicts } };
  if (choice === 'latest') copyGroup(result, savedFields(edit.baseline), group);
  delete result.conflicts[group];
  return result;
}
