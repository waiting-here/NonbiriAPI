import { codePointEnd } from './textLimits';

/** Canonical activity text permits newlines and tabs. */
export function isActivityLiterature(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return (
    codePointEnd(value, 1_024) === value.length &&
    // eslint-disable-next-line no-control-regex -- Exclude controls other than tab/LF, and unpaired surrogates.
    !/[\x00-\x08\x0b-\x1f\x7f-\x9f\ud800-\udfff]/u.test(value)
  );
}
