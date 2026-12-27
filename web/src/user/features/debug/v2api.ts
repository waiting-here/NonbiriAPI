import { apiFetch } from '@shared/query/http';
import { decoded, idempotentOptions } from '@shared/operations/api';
import { normalizeDebugSession, type DebugMode, type DebugSessionMetadata } from './v2types';

export type ActiveDebugSession = Extract<DebugSessionMetadata, { active: true }>;
export type DebugTarget = Pick<ActiveDebugSession, 'id' | 'revision'>;

export function debugTarget({ id, revision }: DebugTarget): DebugTarget {
  return { id, revision };
}

export function sameDebugTarget(expected: DebugTarget, current: DebugSessionMetadata | undefined) {
  return current?.active && current.id === expected.id && current.revision === expected.revision;
}

function accountHeaders(accountId: string) {
  return { 'X-Expected-User-ID': accountId };
}

export function getDebugSession(
  accountId: string,
  signal: AbortSignal,
): Promise<DebugSessionMetadata> {
  return decoded('/api/debug/session', normalizeDebugSession, {
    headers: accountHeaders(accountId),
    signal,
  });
}

export function startDebugSession(accountId: string, key: string): Promise<DebugSessionMetadata> {
  return decoded(
    '/api/debug/session',
    normalizeDebugSession,
    idempotentOptions(key, { headers: accountHeaders(accountId), method: 'POST' }),
  );
}

export function changeDebugMode(
  accountId: string,
  mode: DebugMode,
  target: DebugTarget,
  key: string,
): Promise<DebugSessionMetadata> {
  return decoded(
    '/api/debug/session/mode',
    normalizeDebugSession,
    idempotentOptions(key, {
      headers: accountHeaders(accountId),
      method: 'PUT',
      json: {
        mode,
        expected_revision: target.revision,
        expected_session_id: target.id,
        live_confirmation: mode === 'live',
      },
    }),
  );
}

export async function stopDebugSession(
  accountId: string,
  target: DebugTarget,
  confirmInflight: boolean,
  key: string,
): Promise<void> {
  await apiFetch<void>(
    '/api/debug/session/stop',
    idempotentOptions(key, {
      headers: accountHeaders(accountId),
      method: 'POST',
      json: {
        expected_revision: target.revision,
        expected_session_id: target.id,
        confirm_inflight: confirmInflight,
      },
    }),
  );
}

export function replaceDebugSession(
  accountId: string,
  target: DebugTarget,
  confirmInflight: boolean,
  key: string,
): Promise<DebugSessionMetadata> {
  return decoded(
    '/api/debug/session/replace',
    normalizeDebugSession,
    idempotentOptions(key, {
      headers: accountHeaders(accountId),
      method: 'POST',
      json: {
        expected_revision: target.revision,
        expected_session_id: target.id,
        confirm_inflight: confirmInflight,
      },
    }),
  );
}
