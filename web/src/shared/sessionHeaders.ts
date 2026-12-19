import { ApiError } from '@shared/query/http';
import { wholeNumberInput } from '@shared/utils/numberInput';
import { exceedsSearchLimit } from '@shared/utils/textLimits';

export const SESSION_HEADER_FORMATS = [
  'uuid_v4',
  'hex_32',
  'opencode_session',
  'opencode_message',
  'opencode_part',
] as const;
export type SessionHeaderFormat = (typeof SESSION_HEADER_FORMATS)[number];
export const DEFAULT_SESSION_HEADER_IDLE = 300;
export interface SessionHeaderInput {
  name: string;
  idle_seconds?: number;
  format?: SessionHeaderFormat;
}
export interface SessionHeader extends SessionHeaderInput {
  idle_seconds: number;
  format: SessionHeaderFormat;
}
export type SessionHeaderDraft = Omit<SessionHeader, 'idle_seconds'> & {
  idle_seconds: string;
};

interface UnavailableSessionHeader {
  unavailable: true;
  name?: string;
  format?: string;
  idle_seconds?: number;
}
export type StoredSessionHeader = SessionHeader | UnavailableSessionHeader;
export const isUnavailableSessionHeader = (
  row: StoredSessionHeader,
): row is UnavailableSessionHeader => 'unavailable' in row;

export function normalizeSessionHeaders(value: unknown, kind: 'input'): SessionHeader[];
export function normalizeSessionHeaders(value: unknown): StoredSessionHeader[];
export function normalizeSessionHeaders(
  value: unknown,
  kind: 'response' | 'input' = 'response',
): StoredSessionHeader[] {
  const unavailable = (
    details: Omit<UnavailableSessionHeader, 'unavailable'> = {},
  ): UnavailableSessionHeader => {
    if (kind === 'input')
      throw new ApiError('invalid_request', 'Invalid session header configuration.', 400);
    return { unavailable: true, ...details };
  };
  if (value === undefined && kind === 'response') return [];
  if (!Array.isArray(value) || value.length > 16) return [unavailable()];
  return value.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return unavailable();
    const entry = item as Record<string, unknown>;
    if (
      kind === 'input' &&
      Object.keys(entry).some((key) => !['name', 'idle_seconds', 'format'].includes(key))
    )
      return unavailable();
    const idle =
      entry.idle_seconds === undefined ? DEFAULT_SESSION_HEADER_IDLE : entry.idle_seconds;
    const format = entry.format === undefined ? 'uuid_v4' : entry.format;
    const name =
      typeof entry.name === 'string' && entry.name.trim() && entry.name.length <= 128
        ? entry.name
        : undefined;
    const idleSeconds =
      typeof idle === 'number' && Number.isInteger(idle) && idle >= 0 && idle <= 86400
        ? idle
        : undefined;
    if (
      !name ||
      idleSeconds === undefined ||
      !SESSION_HEADER_FORMATS.includes(format as SessionHeaderFormat)
    ) {
      return unavailable({
        ...(name ? { name } : {}),
        ...(idleSeconds === undefined ? {} : { idle_seconds: idleSeconds }),
        ...(typeof format === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(format) ? { format } : {}),
      });
    }
    return { name, idle_seconds: idleSeconds, format: format as SessionHeaderFormat };
  });
}

export const sessionHeaderDraft = (
  value: readonly StoredSessionHeader[] = [],
): SessionHeaderDraft[] =>
  value
    .filter((row): row is SessionHeader => !isUnavailableSessionHeader(row))
    .map((row) => ({ ...row, idle_seconds: String(row.idle_seconds) }));
export const sessionIdleSeconds = (raw: string) =>
  raw === '' ? DEFAULT_SESSION_HEADER_IDLE : wholeNumberInput(raw, 0, 86400);

export function validSessionHeaderName(
  header: SessionHeaderDraft,
  rows: readonly SessionHeaderDraft[],
) {
  const name = header.name.trim().toLowerCase();
  return (
    !!name &&
    !exceedsSearchLimit(name, { bytes: 128 }) &&
    !rows.some((row) => row !== header && row.name.trim().toLowerCase() === name)
  );
}

export const validSessionHeaderDraft = (value: readonly SessionHeaderDraft[]) =>
  value.every(
    (row) => validSessionHeaderName(row, value) && sessionIdleSeconds(row.idle_seconds) !== null,
  );

export function buildSessionHeaders(value: readonly SessionHeaderDraft[]): SessionHeader[] {
  return normalizeSessionHeaders(
    value.map((row) => ({
      ...row,
      name: row.name.trim(),
      idle_seconds: sessionIdleSeconds(row.idle_seconds),
    })),
    'input',
  );
}
export function sameSessionHeaders(
  left: readonly (StoredSessionHeader | SessionHeaderInput | SessionHeaderDraft)[] = [],
  right: readonly (StoredSessionHeader | SessionHeaderInput | SessionHeaderDraft)[] = [],
): boolean {
  const signature = (values: readonly (SessionHeaderInput | SessionHeaderDraft)[]) =>
    values
      .map((row) => ({
        name: row.name.trim().toLowerCase(),
        idle_seconds:
          typeof row.idle_seconds === 'string'
            ? (sessionIdleSeconds(row.idle_seconds) ?? row.idle_seconds)
            : (row.idle_seconds ?? DEFAULT_SESSION_HEADER_IDLE),
        format: row.format ?? 'uuid_v4',
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  const readable = (
    row: StoredSessionHeader | SessionHeaderInput | SessionHeaderDraft,
  ): row is SessionHeaderInput | SessionHeaderDraft => !('unavailable' in row);
  return (
    left.every(readable) &&
    right.every(readable) &&
    JSON.stringify(signature(left)) === JSON.stringify(signature(right))
  );
}
