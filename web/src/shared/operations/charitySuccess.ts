export interface CharitySuccess {
  cancelled: number;
  sample_count: number;
  rate: number | null;
  insufficient_sample: boolean;
}

export function normalizeCharitySuccess(value: unknown): CharitySuccess | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { cancelled, sample_count, rate, insufficient_sample } = value as Record<string, unknown>;
  if (
    typeof cancelled !== 'number' ||
    !Number.isSafeInteger(cancelled) ||
    cancelled < 0 ||
    typeof sample_count !== 'number' ||
    !Number.isSafeInteger(sample_count) ||
    sample_count < 0 ||
    (rate !== null &&
      (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 1)) ||
    typeof insufficient_sample !== 'boolean'
  )
    return null;
  return { cancelled, sample_count, rate, insufficient_sample };
}
