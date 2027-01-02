import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { clearStationSession } from '@shared/charityManagement';
import { ApiError, isAccountChanged, isForbidden, isUnauthorized } from '@shared/query/http';
import { conflictOrUnknown, operationKey } from '@shared/operations/api';
import { applyDebugEvent, initialDebugState, type DebugViewState } from './v2state';
import {
  changeDebugMode,
  debugTarget,
  type ActiveDebugSession,
  type DebugTarget,
  sameDebugTarget,
  getDebugSession,
  replaceDebugSession,
  startDebugSession,
  stopDebugSession,
} from './v2api';
import { openDebugStream, type DebugObserverStatus, type DebugStream } from './v2stream';
import type { DebugMode, DebugSessionMetadata } from './v2types';

export const debugV2Keys = {
  session: (accountId: string) => ['user', 'operations', 'debug', 'session', accountId] as const,
};

export function useCurrentDebugAccount(accountId: string) {
  const client = useQueryClient();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useCallback(() => {
    const session = client.getQueryData<{ user: { id: string } }>(['user', 'session']);
    return mounted.current && session?.user.id === accountId;
  }, [accountId, client]);
}

type DebugConfirmation = { action: 'live' | 'stop' | 'replace'; session: ActiveDebugSession };

export function useDebugConfirmation(session: DebugSessionMetadata | undefined) {
  const [selection, setConfirmation] = useState<DebugConfirmation | 'changed' | null>(null);
  const pending = selection === 'changed' ? null : selection;
  // Retire this confirmation permanently, even if the next request brings
  // the in-flight count back to its previous value.
  if (
    pending &&
    (!session?.active ||
      !sameDebugTarget(pending.session, session) ||
      pending.session.inflight_count !== session.inflight_count)
  ) {
    setConfirmation('changed');
  }
  return { pending, changed: selection === 'changed', setConfirmation };
}

type MutationIntent =
  | { kind: 'start' }
  | { kind: 'mode'; mode: DebugMode; target: DebugTarget }
  | { kind: 'stop'; target: DebugTarget; confirm: boolean }
  | { kind: 'replace'; target: DebugTarget; confirm: boolean };

function signature(intent: MutationIntent): string {
  return JSON.stringify(intent);
}

export function useDebugV2(accountId: string) {
  const currentAccount = useCurrentDebugAccount(accountId);
  const client = useQueryClient();
  const authority = useQuery({
    queryKey: debugV2Keys.session(accountId),
    queryFn: ({ signal }) => getDebugSession(accountId, signal),
    retry: false,
  });
  const viewRef = useRef<DebugViewState>(initialDebugState());
  const [view, setView] = useState<DebugViewState>(() => initialDebugState());
  const [observer, setObserver] = useState<DebugObserverStatus>('disconnected');
  const [streamError, setStreamError] = useState<unknown>(null);
  const [mutationError, setMutationError] = useState<unknown>(null);
  const [mutating, setMutating] = useState(false);
  const appliedAuthorityRef = useRef('');
  const streamRef = useRef<DebugStream | null>(null);
  const streamGenerationRef = useRef(0);
  const intentRef = useRef<{ signature: string; key: string } | null>(null);

  const disconnect = useCallback(() => {
    streamGenerationRef.current += 1;
    streamRef.current?.close();
    streamRef.current = null;
    setObserver('disconnected');
  }, []);

  const commitView = useCallback((next: DebugViewState) => {
    viewRef.current = next;
    setView(next);
  }, []);

  const clearSensitive = useCallback(() => {
    disconnect();
    commitView(initialDebugState());
    setStreamError(null);
    setMutationError(null);
    intentRef.current = null;
  }, [commitView, disconnect]);

  const connect = useCallback(() => {
    if (streamRef.current || !view.session.active) return;
    setStreamError(null);
    const generation = streamGenerationRef.current + 1;
    streamGenerationRef.current = generation;
    let terminal = false;
    const stream = openDebugStream(
      accountId,
      (event) => {
        if (!currentAccount() || generation !== streamGenerationRef.current) return;
        try {
          commitView(applyDebugEvent(viewRef.current, event));
          if (event.kind === 'session_end') {
            streamRef.current?.close();
            streamRef.current = null;
            streamGenerationRef.current += 1;
            void client.invalidateQueries({
              queryKey: debugV2Keys.session(accountId),
              exact: true,
            });
          }
        } catch (error) {
          setStreamError(error);
          disconnect();
        }
      },
      (status) => {
        if (currentAccount() && generation === streamGenerationRef.current) setObserver(status);
      },
      (error) => {
        if (!currentAccount() || generation !== streamGenerationRef.current) return;
        terminal = true;
        if (isUnauthorized(error) || isForbidden(error) || isAccountChanged(error)) {
          clearSensitive();
          if (isUnauthorized(error)) clearStationSession(client, 'steward');
          return;
        }
        streamRef.current?.close();
        streamRef.current = null;
        setObserver('disconnected');
        setStreamError(error);
      },
    );
    if (terminal || generation !== streamGenerationRef.current) stream.close();
    else streamRef.current = stream;
  }, [
    accountId,
    clearSensitive,
    client,
    commitView,
    currentAccount,
    disconnect,
    view.session.active,
  ]);

  useEffect(() => {
    return () => {
      streamGenerationRef.current += 1;
      streamRef.current?.close();
      streamRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!authority.data) return;
    const nextAuthority = authority.data;
    const authoritySignature = JSON.stringify(nextAuthority);
    if (authoritySignature === appliedAuthorityRef.current) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || authoritySignature === appliedAuthorityRef.current) return;
      appliedAuthorityRef.current = authoritySignature;
      const current = viewRef.current;
      if (!nextAuthority.active) {
        disconnect();
        commitView(initialDebugState());
      } else if (
        current.session.active &&
        current.session.id === nextAuthority.id &&
        current.session.generation === nextAuthority.generation
      ) {
        commitView({ ...current, session: nextAuthority });
      } else {
        disconnect();
        commitView(initialDebugState(nextAuthority));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [authority.data, commitView, disconnect]);

  useEffect(() => {
    if (authority.data?.active && observer === 'disconnected' && !streamError && !streamRef.current)
      connect();
  }, [authority.data, connect, observer, streamError]);

  /* eslint-disable react-hooks/set-state-in-effect -- Final authentication loss must erase captured request bodies immediately. */
  useEffect(() => {
    // Authentication loss must immediately close the live observer and erase captured request bodies.
    if (
      currentAccount() &&
      (isUnauthorized(authority.error) ||
        isForbidden(authority.error) ||
        isAccountChanged(authority.error))
    ) {
      clearSensitive();
      if (isUnauthorized(authority.error)) clearStationSession(client, 'steward');
    }
  }, [authority.error, clearSensitive, client, currentAccount]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const reconcile = useCallback(async () => {
    try {
      const result = await authority.refetch();
      return result.data;
    } catch {
      return undefined;
    }
  }, [authority]);

  const run = useCallback(
    async (intent: MutationIntent) => {
      if (mutating || !currentAccount()) return;
      setMutating(true);
      setMutationError(null);
      const intentSignature = signature(intent);
      const key =
        intentRef.current?.signature === intentSignature ? intentRef.current.key : operationKey();
      intentRef.current = { signature: intentSignature, key };
      try {
        let result: DebugSessionMetadata = { active: false };
        if (intent.kind === 'start') result = await startDebugSession(accountId, key);
        else if (intent.kind === 'mode')
          result = await changeDebugMode(accountId, intent.mode, intent.target, key);
        else if (intent.kind === 'replace')
          result = await replaceDebugSession(accountId, intent.target, intent.confirm, key);
        else await stopDebugSession(accountId, intent.target, intent.confirm, key);
        if (!currentAccount()) return;
        intentRef.current = null;
        const keyForAccount = debugV2Keys.session(accountId);
        const cached = client.getQueryData<DebugSessionMetadata>(keyForAccount);
        // A terminal event or a different tab may have already supplied a
        // newer session while this receipt was on the way back.
        if (
          intent.kind === 'start'
            ? cached?.active && (!result.active || !sameDebugTarget(result, cached))
            : !sameDebugTarget(intent.target, cached)
        ) {
          await reconcile();
          return;
        }
        void client.cancelQueries({ queryKey: keyForAccount, exact: true });
        disconnect();
        setStreamError(null);
        commitView(initialDebugState(result));
        client.setQueryData(keyForAccount, result);
      } catch (error) {
        if (!currentAccount()) return;
        setMutationError(error);
        if (isUnauthorized(error) || isForbidden(error) || isAccountChanged(error)) {
          clearSensitive();
          if (isUnauthorized(error)) clearStationSession(client, 'steward');
        } else if (
          conflictOrUnknown(error) ||
          (error instanceof ApiError && error.status === 404)
        ) {
          await reconcile();
        }
      } finally {
        if (currentAccount()) setMutating(false);
      }
    },
    [
      accountId,
      clearSensitive,
      client,
      commitView,
      currentAccount,
      disconnect,
      mutating,
      reconcile,
    ],
  );

  return {
    authority,
    view,
    observer,
    streamError,
    mutationError,
    mutating,
    connect,
    disconnect,
    start: () => run({ kind: 'start' }),
    setMode: (mode: DebugMode, target: DebugTarget) =>
      run({ kind: 'mode', mode, target: debugTarget(target) }),
    stop: (target: DebugTarget, confirm: boolean) =>
      run({ kind: 'stop', target: debugTarget(target), confirm }),
    replace: (target: DebugTarget, confirm: boolean) =>
      run({ kind: 'replace', target: debugTarget(target), confirm }),
  };
}

export function debugMutationMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 409)
    return 'The session changed. Refresh the latest status and review it before confirming again.';
  if (error instanceof ApiError && error.status === 0)
    return 'The result is unknown. The same request identity is retained; refresh the latest status before an explicit retry.';
  return error instanceof Error ? error.message : 'The Debug operation failed.';
}
