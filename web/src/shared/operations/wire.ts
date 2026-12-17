import { ApiError } from '@shared/query/http';
import { responseFields } from '@shared/query/responseFields';

export type WireRecord = Record<string, unknown>;

export const MAX_UNIX_SECOND = 253_402_300_799;
export const U128_MAX = (1n << 128n) - 1n;
const SM128_MAX = (1n << 127n) - 1n;
const unsignedLimit = U128_MAX.toString();
const signedLimit = SM128_MAX.toString();

export function invalidResponse(label = 'response'): never {
  throw new ApiError('invalid_response', `The server returned an invalid ${label}.`, 200);
}

export function record(
  value: unknown,
  allowed: readonly string[],
  label: string,
  required: readonly string[] = allowed,
): WireRecord {
  return responseFields(value, required, allowed, () => invalidResponse(label));
}

/** Exact request and declarative-protocol objects have a closed field set. */
export function exactRecord(
  value: unknown,
  allowed: readonly string[],
  label: string,
  required: readonly string[] = allowed,
): WireRecord {
  const result = record(value, allowed, label, required);
  if (Object.keys(value as WireRecord).some((key) => !allowed.includes(key)))
    invalidResponse(label);
  return result;
}

export function array(value: unknown, label: string, maximum = 10_000): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) invalidResponse(label);
  return value;
}

function containsForbiddenControl(value: string, multiline: boolean): boolean {
  // eslint-disable-next-line no-control-regex -- Match display controls in one pass.
  return (multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/ : /[\x00-\x1f\x7f]/).test(value);
}

export function string(
  value: unknown,
  label: string,
  options: { min?: number; multiline?: boolean; ascii?: boolean } = {},
): string {
  if (typeof value !== 'string') invalidResponse(label);
  const { min = 0, multiline = false, ascii = false } = options;
  if (min === 1 ? value.length === 0 : min > 1 && Array.from(value).length < min)
    invalidResponse(label);
  if (containsForbiddenControl(value, multiline)) invalidResponse(label);
  // eslint-disable-next-line no-control-regex -- Preserve allowed multiline ASCII controls.
  if (ascii && /[^\x00-\x7e]/.test(value)) invalidResponse(label);
  return value;
}

export function nullableString(
  value: unknown,
  label: string,
  options?: Parameters<typeof string>[2],
): string | null {
  return value === null ? null : string(value, label, options);
}

export function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') invalidResponse(label);
  return value;
}

export function integer(
  value: unknown,
  label: string,
  minimum = 0,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum)
    invalidResponse(label);
  return value as number;
}

export function nullableInteger(
  value: unknown,
  label: string,
  minimum = 0,
  maximum = Number.MAX_SAFE_INTEGER,
): number | null {
  return value === null ? null : integer(value, label, minimum, maximum);
}

export function unixSecond(value: unknown, label: string): number {
  return integer(value, label, 0, MAX_UNIX_SECOND);
}

export function nullableUnixSecond(value: unknown, label: string): number | null {
  return value === null ? null : unixSecond(value, label);
}

export function oneOf<const T extends string>(
  value: unknown,
  values: readonly T[],
  label: string,
): T {
  if (typeof value !== 'string' || !values.includes(value as T)) invalidResponse(label);
  return value as T;
}

// Canonical unsigned digits sort numerically at equal length. Check the bound
// before any caller constructs a bigint from an editable or incoming string.
function exceedsLimit(digits: string, limit: string) {
  return digits.length > limit.length || (digits.length === limit.length && digits > limit);
}

export function decimal(
  value: unknown,
  label: string,
  options: { positive?: boolean; u128?: boolean } = {},
): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) invalidResponse(label);
  if (options.positive && value === '0') invalidResponse(label);
  if ((options.u128 ?? true) && exceedsLimit(value, unsignedLimit)) invalidResponse(label);
  return value;
}

export function signedDecimal(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^-?(0|[1-9][0-9]*)$/.test(value) || value === '-0')
    invalidResponse(label);
  if (exceedsLimit(value.startsWith('-') ? value.slice(1) : value, signedLimit))
    invalidResponse(label);
  return value;
}

/** Canonical credit string: signed integer with at most three fractional digits. */
export function amount(
  value: unknown,
  label: string,
  signed = true,
  maximumMilli = SM128_MAX,
): string {
  if (
    typeof value !== 'string' ||
    !/^-?(0|[1-9][0-9]*)(?:\.[0-9]{0,2}[1-9])?$/.test(value) ||
    value === '-0' ||
    value.trim() !== value
  ) {
    invalidResponse(label);
  }
  if (!signed && value.startsWith('-')) invalidResponse(label);
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [whole, fraction = ''] = unsigned.split('.');
  const limit = maximumMilli === SM128_MAX ? signedLimit : maximumMilli.toString();
  if (whole.length > limit.length) invalidResponse(label);
  const magnitude = BigInt(whole) * 1_000n + BigInt(fraction.padEnd(3, '0') || '0');
  const milli = negative ? -magnitude : magnitude;
  if (milli < -maximumMilli || milli > maximumMilli) invalidResponse(label);
  return value;
}

export function nullableDecimal(value: unknown, label: string): string | null {
  return value === null ? null : decimal(value, label);
}

export function decimalID(value: unknown, label: string): string {
  return decimal(value, label, { positive: true, u128: false });
}

export function nullableDecimalID(value: unknown, label: string): string | null {
  return value === null ? null : decimalID(value, label);
}

export function validOpaqueID(value: unknown, prefix: string): value is string {
  return (
    typeof value === 'string' &&
    value.startsWith(prefix) &&
    value.length === prefix.length + 22 &&
    /^[A-Za-z0-9_-]{21}[AQgw]$/.test(value.slice(prefix.length))
  );
}

export function opaqueID(value: unknown, prefix: string, label: string): string {
  if (!validOpaqueID(value, prefix)) invalidResponse(label);
  return value;
}

export function nullableOpaqueID(value: unknown, prefix: string, label: string): string | null {
  return value === null ? null : opaqueID(value, prefix, label);
}

export interface CursorPage<T> {
  data: T[];
  next_cursor: string | null;
}

/** A canonical, unpadded raw-base64url pagination cursor. */
export function cursor(value: unknown, label = 'cursor'): string | null {
  if (value === null) return null;
  const token = string(value, label, { min: 1, ascii: true });
  if (!/^[A-Za-z0-9_-]+$/.test(token) || token.length % 4 === 1) invalidResponse(label);

  let canonical: string;
  try {
    const padded =
      token.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (token.length % 4)) % 4);
    canonical = globalThis
      .btoa(globalThis.atob(padded))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '');
  } catch {
    return invalidResponse(label);
  }
  if (canonical !== token) invalidResponse(label);
  return token;
}

export function page<T>(value: unknown, label: string, item: (entry: unknown) => T): CursorPage<T> {
  const root = record(value, ['data', 'next_cursor'], label);
  return {
    data: array(root.data, `${label} data`).map(item),
    next_cursor: cursor(root.next_cursor, `${label} cursor`),
  };
}

export function optionalField<T>(
  root: WireRecord,
  key: string,
  decode: (value: unknown) => T,
): T | undefined {
  return Object.prototype.hasOwnProperty.call(root, key) ? decode(root[key]) : undefined;
}

export function assertNever(value: never): never {
  throw new Error(`Unhandled closed value: ${String(value)}`);
}
