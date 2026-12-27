import { captureSessionChallenge } from '@shared/query/sessionChallenge';
import { requestLanguage } from '@shared/query/language';
import { ApiError } from '@shared/query/http';
import { gameAccount, GameAccountChanged } from '@shared/query/gameAccount';
import { encodeBase64URL } from './strict';

const MAX_RESPONSE_BYTES = 256 * 1024;

export interface GameResponse<T> {
  readonly status: number;
  readonly data: T;
}

export interface GameRequestOptions {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly json?: unknown;
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal;
  readonly expectedStatuses?: readonly number[];
  readonly maxResponseBytes?: number;
}

function errorFrom(status: number, body: unknown): ApiError {
  const root =
    body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  const raw = root?.error;
  const detail =
    raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  const code =
    typeof detail?.code === 'string' ? detail.code : status === 409 ? 'conflict' : `http_${status}`;
  return new ApiError(
    code,
    typeof detail?.message === 'string' && detail.message.length > 0
      ? detail.message
      : `Game request failed (HTTP ${status}).`,
    status,
  );
}

async function responseJSON(response: Response, maximum: number): Promise<unknown> {
  const declaredLength = response.headers.get('Content-Length');
  if (declaredLength && /^\d+$/.test(declaredLength) && Number(declaredLength) > maximum)
    throw new ApiError(
      'invalid_response',
      'The game response exceeded its safe limit.',
      response.status,
    );
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) {
        await reader.cancel().catch(() => undefined);
        throw new ApiError(
          'invalid_response',
          'The game response exceeded its safe limit.',
          response.status,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let body: string;
  try {
    body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ApiError(
      'invalid_response',
      'The server returned malformed game data.',
      response.status,
    );
  }
  if (body.length === 0) return undefined;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new ApiError(
      'invalid_response',
      'The server returned malformed game data.',
      response.status,
    );
  }
}

export async function gameRequest<T>(
  path: string,
  options: GameRequestOptions = {},
): Promise<GameResponse<T>> {
  const challenge = captureSessionChallenge(path);
  const maximum = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 8 * 1024 * 1024)
    throw new ApiError('invalid_request', 'Invalid response budget.', 0);
  const headers = new Headers({ Accept: 'application/json', 'Cache-Control': 'no-store' });
  headers.set('Accept-Language', requestLanguage());
  if (options.json !== undefined) headers.set('Content-Type', 'application/json');
  if (options.idempotencyKey) headers.set('Idempotency-Key', options.idempotencyKey);
  const verify = gameAccount.prepare(path, headers, options.method);
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      body: options.json === undefined ? undefined : JSON.stringify(options.json),
      cache: 'no-store',
      credentials: 'same-origin',
      headers,
      signal: options.signal,
    });
    body = await responseJSON(response, response.ok ? maximum : MAX_RESPONSE_BYTES);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError('network_error', 'The game request response is unknown.', 0);
  }
  if (!response.ok) {
    const error = errorFrom(response.status, body);
    verify?.(response.status, error.code);
    challenge(response.status, error.code);
    throw error;
  }
  verify?.(response.status);
  if (options.expectedStatuses && !options.expectedStatuses.includes(response.status)) {
    throw new ApiError(
      'invalid_response',
      'The server returned an unexpected game status.',
      response.status,
    );
  }
  return { status: response.status, data: body as T };
}

export function secureBytes(length: number): Uint8Array {
  if (!globalThis.crypto?.getRandomValues)
    throw new Error('Secure random generation is unavailable.');
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function createIdempotencyKey(): string {
  return encodeBase64URL(secureBytes(24));
}

export function createOpaqueID(prefix: string): string {
  return `${prefix}${encodeBase64URL(secureBytes(16))}`;
}

export function isConflict(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 409 || error.code === 'conflict');
}

export function isMaintenance(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'maintenance';
}

export function isServiceStopped(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'service_unavailable';
}

export function isResponseUnknown(error: unknown): boolean {
  if (error instanceof GameAccountChanged) return true;
  return (
    error instanceof ApiError &&
    (error.status === 0 ||
      error.code === 'network_error' ||
      error.code === 'invalid_response' ||
      error.status >= 500)
  );
}
