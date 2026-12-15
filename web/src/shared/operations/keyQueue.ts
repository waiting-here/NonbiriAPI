import { integer, oneOf } from './wire';

export type KeyOverflow = 'reject' | 'queue';

export interface KeyQueueConfig {
  concurrency_overflow: KeyOverflow;
  rpm_overflow: KeyOverflow;
  concurrency_queue_limit: number;
  rpm_queue_limit: number;
}

export type KeyQueueProjection = {
  [K in keyof KeyQueueConfig]?: KeyQueueConfig[K] | null;
};

export const keyQueueFields = [
  'concurrency_overflow',
  'rpm_overflow',
  'concurrency_queue_limit',
  'rpm_queue_limit',
] as const;

export interface KeyQueueDraft {
  concurrency_overflow: KeyOverflow;
  rpm_overflow: KeyOverflow;
  concurrency_queue_limit: string;
  rpm_queue_limit: string;
}

export function keyQueueDefaults(value: KeyQueueProjection): KeyQueueConfig {
  return {
    concurrency_overflow: value.concurrency_overflow ?? 'reject',
    rpm_overflow: value.rpm_overflow ?? 'reject',
    concurrency_queue_limit: value.concurrency_queue_limit ?? 0,
    rpm_queue_limit: value.rpm_queue_limit ?? 0,
  };
}

export function keyQueueDraft(value: KeyQueueProjection = {}): KeyQueueDraft {
  const queue = keyQueueDefaults(value);
  return {
    ...queue,
    concurrency_queue_limit: String(queue.concurrency_queue_limit),
    rpm_queue_limit: String(queue.rpm_queue_limit),
  };
}

export interface KeyLimitsDraft {
  concurrency: string;
  rpm: string;
  queue: KeyQueueDraft;
}

export type KeyLimitsProjection = KeyQueueProjection & {
  max_concurrency?: number | null;
  max_rpm?: number | null;
};

export type KeyLimitsInput = Partial<KeyQueueConfig & { max_concurrency: number; max_rpm: number }>;

export function parseKeyLimit(raw: string, optional = false): number | null {
  if (optional && raw === '') return 0;
  const match = /^(\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw.trim());
  if (!match || (!match[1] && !match[2])) return null;
  // Accept the same whole numbers as a number input without rounding a fraction
  // or underflowing a small nonzero number into an unlimited setting.
  const fraction = match[2] ?? '';
  const digits = (match[1] + fraction).replace(/^0+/, '');
  if (!digits) return 0;
  const point = digits.length - fraction.length + Number(match[3] ?? 0);
  if (point < 1 || point > 10 || /[1-9]/.test(digits.slice(point))) return null;
  const value = Number(digits.slice(0, point).padEnd(point, '0'));
  return value <= 2_147_483_647 ? value : null;
}

export function keyLimitChanges(
  draft: KeyLimitsDraft,
  baseline: KeyLimitsProjection = {},
): KeyLimitsInput | null {
  const changes: KeyLimitsInput = {};
  const previous = keyQueueDefaults(baseline);
  for (const dimension of ['concurrency', 'rpm'] as const) {
    const max = `max_${dimension}` as const;
    const overflow = `${dimension}_overflow` as const;
    const limit = `${dimension}_queue_limit` as const;
    const value = parseKeyLimit(draft[dimension]);
    if (value === null) return null;
    if (value !== baseline[max]) changes[max] = value;
    if (draft.queue[overflow] !== previous[overflow]) changes[overflow] = draft.queue[overflow];
    if (draft.queue[overflow] === 'queue') {
      const cap = parseKeyLimit(draft.queue[limit], true);
      if (cap === null) return null;
      if (cap !== previous[limit]) changes[limit] = cap;
    }
  }
  return changes;
}

export function normalizeKeyQueue(root: Record<string, unknown>): KeyQueueConfig {
  return {
    concurrency_overflow:
      root.concurrency_overflow === undefined
        ? 'reject'
        : oneOf(root.concurrency_overflow, ['reject', 'queue'], 'key concurrency overflow'),
    rpm_overflow:
      root.rpm_overflow === undefined
        ? 'reject'
        : oneOf(root.rpm_overflow, ['reject', 'queue'], 'key RPM overflow'),
    concurrency_queue_limit:
      root.concurrency_queue_limit === undefined
        ? 0
        : integer(root.concurrency_queue_limit, 'key concurrency queue limit', 0, 2_147_483_647),
    rpm_queue_limit:
      root.rpm_queue_limit === undefined
        ? 0
        : integer(root.rpm_queue_limit, 'key RPM queue limit', 0, 2_147_483_647),
  };
}

export function normalizeManagedKeyQueue(root: Record<string, unknown>): KeyQueueProjection {
  return root.max_concurrency == null || root.max_rpm == null
    ? {
        concurrency_overflow: null,
        rpm_overflow: null,
        concurrency_queue_limit: null,
        rpm_queue_limit: null,
      }
    : normalizeKeyQueue(root);
}

export function keyQueuePatch(root: Record<string, unknown>): Partial<KeyQueueConfig> {
  const config = normalizeKeyQueue(root);
  return Object.fromEntries(
    keyQueueFields
      .filter((field) => root[field] !== undefined)
      .map((field) => [field, config[field]]),
  );
}
