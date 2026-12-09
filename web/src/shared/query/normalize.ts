import { codePointEnd } from '../utils/textLimits';

export type UnknownRecord = Record<string, unknown>;

export const MAX_LIST_ITEMS = 1000;

export interface ListResult {
  items: unknown[];
  hasNext: boolean;
}

export function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * API list endpoints currently return arrays. Accept the optional `{data,
 * has_more}` envelope as well so pagination remains compatible with a server
 * that later adds an explicit cursor/page flag. The browser never invents
 * records; the inferred flag only controls whether the next page button is
 * available.
 */
export function isListPayload(value: unknown): boolean {
  const record = asRecord(value);
  return Array.isArray(value) || Boolean(record && Array.isArray(record.data));
}

export function listResult(value: unknown, pageSize = 20): ListResult {
  const record = asRecord(value);
  const rawItems = Array.isArray(value) ? value : record ? asArray(record.data) : [];
  const items = rawItems.slice(0, MAX_LIST_ITEMS);
  const explicitHasNext = record?.has_more ?? record?.hasNext ?? record?.next_page;
  const hasNext =
    typeof explicitHasNext === 'boolean'
      ? explicitHasNext
      : typeof explicitHasNext === 'number'
        ? explicitHasNext > 0
        : rawItems.length >= pageSize;
  return { items, hasNext };
}

export function cleanText(value: string): string {
  // eslint-disable-next-line no-control-regex -- Keep visual whitespace and strip other ASCII controls.
  return value.replace(/[\x00-\x1f\x7f]/g, (c) => (c === '\t' || c === '\n' || c === '\r' ? ' ' : '')).trim();
}

export function hasControlCharacters(value: string): boolean {
  // eslint-disable-next-line no-control-regex -- Resource identifiers exclude ASCII controls.
  return /[\x00-\x1f\x7f]/.test(value);
}

/**
 * Keep identifiers opaque in client state. Routes with numeric IDs must
 * supply a positive safe integer. String IDs retain their exact contents.
 */
export function opaqueID(value: unknown, max = 128): string | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
  }
  if (typeof value !== 'string' || value.length === 0 || value.length > max || hasControlCharacters(value)) {
    return undefined;
  }
  return value;
}

export function text(value: unknown, max = 256, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = cleanText(value);
  if (!cleaned) return fallback;
  const end = codePointEnd(cleaned, max);
  return end === cleaned.length ? cleaned : cleaned.slice(0, end) + '…';
}

export function optionalText(value: unknown, max = 256): string | undefined {
  const result = text(value, max);
  return result || undefined;
}

export function booleanValue(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function numberValue(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function integerValue(value: unknown, fallback = 0): number {
  const result = numberValue(value, fallback);
  return Number.isInteger(result) ? result : Math.trunc(result);
}

export function dateValue(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    const milliseconds = value < 1_000_000_000_000 ? value * 1000 : value;
    const date = new Date(milliseconds);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return text(value, 64, '—');
}

export function idValue(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  return text(value, 128, '—');
}

/**
 * Validate a canonical decimal ID for a route that requires a JSON number.
 */
export function positiveDecimalID(value: unknown): string | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
  }
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,15}$/.test(value)) return undefined;
  return Number.isSafeInteger(Number(value)) ? value : undefined;
}

/**
 * Encode an ID at a numeric JSON boundary. State, cache keys and URLs use
 * the original identifier.
 */
export function positiveDecimalIDNumber(value: unknown): number | undefined {
  const canonical = positiveDecimalID(value);
  return canonical === undefined ? undefined : Number(canonical);
}

export function errorText(value: unknown, max = 4096): string {
  return text(value, max);
}
