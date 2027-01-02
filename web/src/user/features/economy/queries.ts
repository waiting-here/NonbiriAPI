import { responseOutcomeUnknown } from '@shared/operations/api';
import { startAttempt, withinWindow, type Attempt } from '@shared/operations/receiptAttempt';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { keyExpiryDeadline } from '@shared/operations/resourceHealth';
import { useSnapshotRefresh } from '@shared/operations/useSnapshotRefresh';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  captureStationSession,
  clearStationSession,
  StationSessionChangedError,
  stationSessionMatches,
} from '@shared/charityManagement';
import { ApiError, isUnauthorized } from '@shared/query/http';
import { supportsAccountStream } from '@shared/query/accountStream';
import { creditHistoryKeys } from '../credits/queries';
import {
  claimWelfare,
  contributeThursday,
  createDonation,
  editDonation,
  getActivities,
  getDonationIntake,
  hasUsableCharityModel,
  getDonation,
  checkWelfareClaim,
  checkThursdayContribution,
  terminateDonation,
  withdrawDonation,
  type CreateDonationInput,
} from './api';
import { connectActivityAccountEvents } from './accountEvents';
import { isInvalidActivityResponse } from './normalize';
import type { ActivitiesSnapshot, Donation } from './types';

import { economyKeys } from './queryKeys';

export { economyKeys } from './queryKeys';

function stationAccount(station: ReturnType<typeof captureStationSession>): string {
  return JSON.parse(station.subject)[1] as string;
}

function requireEconomyAccount(queryClient: QueryClient, accountID?: string) {
  const station = captureStationSession(queryClient, 'steward');
  if (accountID !== undefined && stationAccount(station) !== accountID) {
    throw new StationSessionChangedError();
  }
  return station;
}

export async function economySessionRequest<T>(
  queryClient: QueryClient,
  request: (account: string) => Promise<T>,
  accountID?: string,
): Promise<T> {
  const station = requireEconomyAccount(queryClient, accountID);
  try {
    const value = await request(stationAccount(station));
    if (!stationSessionMatches(queryClient, 'steward', station)) {
      throw new StationSessionChangedError();
    }
    return value;
  } catch (error) {
    if (!stationSessionMatches(queryClient, 'steward', station)) {
      throw new StationSessionChangedError();
    }
    if (isUnauthorized(error)) {
      clearStationSession(queryClient, 'steward');
    }
    throw error;
  }
}

export function useHasUsableCharityModel(accountID: string, enabled: boolean) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: [...economyKeys.catalog(accountID), 'has-usable-model'],
    queryFn: ({ signal }) =>
      economySessionRequest(queryClient, () => hasUsableCharityModel(signal), accountID),
    enabled: enabled && Boolean(accountID),
    retry: false,
    staleTime: 15_000,
  });
}

export function useDonationIntake(enabled = true) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: economyKeys.donationIntake,
    queryFn: ({ signal }) => economySessionRequest(queryClient, () => getDonationIntake(signal)),
    enabled,
    staleTime: 15_000,
  });
}

export function useDonation(accountID: string | undefined, id: string | undefined) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey:
      accountID && id
        ? economyKeys.donation(accountID, id)
        : ([...economyKeys.donations, 'none'] as const),
    queryFn: ({ signal }) => {
      if (!accountID || !id) throw new Error('A donation and its owner are required.');
      return economySessionRequest(queryClient, () => getDonation(id, signal), accountID);
    },
    enabled: Boolean(accountID && id),
  });
  useSnapshotRefresh(
    query,
    query.data?.keys.map((key) => keyExpiryDeadline(key.charityState, key.expiresAt)) ?? [],
  );
  return query;
}

async function reconcileDonations(
  queryClient: QueryClient,
  donationId?: string,
  includeIntake = false,
) {
  return economySessionRequest(queryClient, async () => {
    const station = captureStationSession(queryClient, 'steward');
    const accountID = stationAccount(station);
    const detailKey = donationId ? economyKeys.donation(accountID, donationId) : undefined;
    const roots = [
      economyKeys.owner(accountID),
      economyKeys.choices(accountID),
      ...(includeIntake ? [economyKeys.donationIntake] : []),
    ];
    await Promise.all(roots.map((queryKey) => queryClient.cancelQueries({ queryKey })));
    if (!stationSessionMatches(queryClient, 'steward', station))
      throw new StationSessionChangedError();
    // Invalidate inactive pages without fetching them. Only visible windows
    // and the selected detail participate in reconciliation.
    await Promise.all(
      roots.map((queryKey) => queryClient.invalidateQueries({ queryKey, refetchType: 'none' })),
    );
    if (includeIntake) {
      const intake = await getDonationIntake();
      if (!stationSessionMatches(queryClient, 'steward', station))
        throw new StationSessionChangedError();
      queryClient.setQueryData(economyKeys.donationIntake, intake);
    }
    if (
      donationId &&
      detailKey &&
      !queryClient.getQueryCache().find({ queryKey: detailKey, exact: true })?.isActive()
    ) {
      const value = await getDonation(donationId);
      if (!stationSessionMatches(queryClient, 'steward', station))
        throw new StationSessionChangedError();
      queryClient.setQueryData(detailKey, value);
    }
    await Promise.all(
      roots
        .filter((queryKey) => queryKey !== economyKeys.donationIntake)
        .map((queryKey) =>
          queryClient.refetchQueries({ queryKey, type: 'active' }, { throwOnError: true }),
        ),
    );
    return detailKey ? queryClient.getQueryState<Donation>(detailKey) : undefined;
  });
}

type OwnerAction = { id: string; expectedRevision: string };

function useDonationOperation<T extends OwnerAction>(
  execute: (variables: T, key: string, signal: AbortSignal) => Promise<Donation>,
) {
  const client = useQueryClient();
  const [reconcileGeneration, setGeneration] = useState(0);
  const [reading, setReading] = useState(false);
  const operation = useRetainedOperation<T, Donation>(
    (variables, key, context) => execute(variables, key, context.signal),
    async (input, error, context) => {
      const detail = await reconcileDonations(client, input.id);
      context.assertCurrent();
      const current = detail?.data;
      if (
        !current ||
        current.id !== input.id ||
        detail.error ||
        detail.isInvalidated ||
        detail.fetchStatus !== 'idle' ||
        BigInt(current.revision) < BigInt(input.expectedRevision)
      )
        throw new ApiError('service_unavailable', 'Could not verify the current donation.', 503);
      setGeneration((previous) => previous + 1);
      // Every owner change advances the version. A matching value by itself
      // cannot prove which page wrote it, or authorize replay on a new version.
      if (error)
        return current.revision === input.expectedRevision
          ? { retryAllowed: true }
          : { operationSuperseded: true };
    },
    economyKeys.donations,
  );
  const retryReconcile = async () => {
    if (reading || operation.isChecking || operation.isPending) return;
    if (!operation.isSuccess) return operation.check();
    setReading(true);
    try {
      await operation.refresh();
    } finally {
      setReading(false);
    }
  };
  return {
    ...operation,
    reconcileGeneration,
    reconcileError: operation.refreshError,
    isReconciling: operation.isChecking || reading,
    retryReconcile,
  };
}

export function useCreateDonation() {
  const client = useQueryClient();
  return useRetainedOperation<CreateDonationInput, Donation>(
    (input, key, context) => createDonation(input, key, context.signal),
    async (_input, error) => {
      // A list refresh cannot establish whether this particular POST was saved.
      if (
        error &&
        !(error instanceof ApiError && (error.status === 409 || error.code === 'result_unknown'))
      )
        return;
      await reconcileDonations(client, undefined, true);
    },
    economyKeys.all,
  );
}

export function useEditDonation() {
  return useDonationOperation<OwnerAction & { description: string }>((input, key, signal) =>
    editDonation(input.id, input.description, input.expectedRevision, key, signal),
  );
}

export function useWithdrawDonation() {
  return useDonationOperation<OwnerAction>((input, key, signal) =>
    withdrawDonation(input.id, input.expectedRevision, key, signal),
  );
}

export function useTerminateDonation() {
  return useDonationOperation<OwnerAction>((input, key, signal) =>
    terminateDonation(input.id, input.expectedRevision, key, signal),
  );
}

export function useActivities(enabled = true) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: economyKeys.activities,
    queryFn: async ({ signal }) => {
      const beforeData = queryClient.getQueryData<ActivitiesSnapshot>(economyKeys.activities);
      const beforeUpdatedAt =
        queryClient.getQueryState<ActivitiesSnapshot>(economyKeys.activities)?.dataUpdatedAt ?? 0;
      const snapshot = await economySessionRequest(queryClient, (owner) =>
        getActivities(owner, signal),
      );
      const currentData = queryClient.getQueryData<ActivitiesSnapshot>(economyKeys.activities);
      const currentUpdatedAt =
        queryClient.getQueryState<ActivitiesSnapshot>(economyKeys.activities)?.dataUpdatedAt ?? 0;
      return currentData !== undefined &&
        (currentData !== beforeData || currentUpdatedAt !== beforeUpdatedAt)
        ? currentData
        : snapshot;
    },
    enabled,
    staleTime: 0,
    // A working stream owns reconnects only after the first snapshot.
    refetchOnReconnect: (query) => query.state.data === undefined || !supportsAccountStream(),
  });
}

async function reconcileActivities(
  queryClient: QueryClient,
  signal?: AbortSignal,
  account?: string,
): Promise<ActivitiesSnapshot> {
  const station = requireEconomyAccount(queryClient, account);
  await queryClient.cancelQueries({ queryKey: economyKeys.activities, exact: true });
  if (signal?.aborted || !stationSessionMatches(queryClient, 'steward', station))
    throw new StationSessionChangedError();
  const beforeData = queryClient.getQueryData<ActivitiesSnapshot>(economyKeys.activities);
  const beforeUpdatedAt =
    queryClient.getQueryState<ActivitiesSnapshot>(economyKeys.activities)?.dataUpdatedAt ?? 0;
  const snapshot = await economySessionRequest(queryClient, (owner) =>
    getActivities(owner, signal),
  );
  if (signal?.aborted) return snapshot;
  const currentData = queryClient.getQueryData<ActivitiesSnapshot>(economyKeys.activities);
  const currentUpdatedAt =
    queryClient.getQueryState<ActivitiesSnapshot>(economyKeys.activities)?.dataUpdatedAt ?? 0;
  if (currentData === beforeData && currentUpdatedAt === beforeUpdatedAt) {
    queryClient.setQueryData(economyKeys.activities, snapshot);
  }
  return snapshot;
}

type EntryInput = { periodId: string; expectedRevision: string };

function useActivityAction<Input, Result, Receipt extends object>(
  account: string,
  write: (input: Input, key: string, signal: AbortSignal) => Promise<Result>,
  check: (input: Input, key: string, signal: AbortSignal) => Promise<Receipt | null>,
  canRetry: (input: Input, snapshot: ActivitiesSnapshot) => boolean,
) {
  const client = useQueryClient();
  const [recovered, setRecovered] = useState<Receipt | null>(null);
  const [decision, setDecision] = useState<'retry' | 'changed' | 'expired' | null>(null);
  // A receipt describes one user's attempt. The live snapshot may also
  // contain later claims, other entries or a new period.
  const latest = useMutation({
    retry: false,
    mutationFn: (signal: AbortSignal | undefined) => reconcileActivities(client, signal, account),
  });
  const stillCurrent = (input: Input) => {
    const current = client.getQueryData<ActivitiesSnapshot>(economyKeys.activities);
    return !!current && canRetry(input, current);
  };
  const operation = useRetainedOperation<Attempt<Input>, Result>(
    ({ input }, key, context) => {
      requireEconomyAccount(client, account);
      setRecovered(null);
      setDecision(null);
      return write(input, key, context.signal);
    },
    async (attempt, error, context) => {
      const { input } = attempt;
      const readReceipt = async () => {
        const key = context.operationKey;
        if (!key) throw error;
        const value = await economySessionRequest(
          client,
          () => check(input, key, context.signal),
          account,
        );
        context.assertCurrent();
        if (value) setRecovered(value);
        return value;
      };
      const uncertain = error && responseOutcomeUnknown(error);
      let proof: Receipt | null | undefined;
      let checkError: unknown;
      if (uncertain) {
        setDecision(null);
        try {
          proof = await readReceipt();
        } catch (failure) {
          context.assertCurrent();
          checkError = failure;
        }
      }
      if (!error || uncertain) {
        void client.invalidateQueries({ queryKey: creditHistoryKeys.account(account) });
      }
      const fresh = await latest.mutateAsync(context.signal).catch(() => undefined);
      context.assertCurrent();
      if (proof) return { operationConfirmed: true };
      if (checkError) throw checkError;
      if (!fresh || proof !== null) return;
      if (!withinWindow(attempt)) {
        setDecision('expired');
        return { operationSuperseded: true };
      }
      if (!stillCurrent(input)) {
        // The original write may have committed between the miss and this
        // new revision. Confirm only our own receipt, never the live count.
        if (await readReceipt()) return { operationConfirmed: true };
        setDecision('changed');
        return { operationSuperseded: true };
      }
      setDecision('retry');
      return { retryAllowed: true };
    },
    economyKeys.activities,
    { reconcileRejected: true },
  );
  const unknown = operation.outcome === 'unknown';
  const active = operation.variables !== undefined;
  const reconcileError = active ? (latest.error ?? operation.refreshError) : null;
  const isReconciling = operation.isChecking || latest.isPending;
  const busy = isReconciling || operation.isPending;
  const retryable = unknown && decision === 'retry' && !reconcileError;
  const retry = async () => {
    const original = operation.variables;
    if (!original || !retryable || busy) return;
    if (!(await operation.checkForRetry())) return;
    // A tab can receive an SSE snapshot or resume from suspension while
    // checking. Revalidate the in-memory view immediately before dispatch.
    if (!withinWindow(original) || !stillCurrent(original.input)) {
      await operation.check();
      return;
    }
    operation.mutate(original);
  };
  const retryReconcile = async () => {
    if (busy) return;
    if (unknown) return operation.check();
    await latest.mutateAsync(undefined).catch(() => undefined);
  };
  return {
    data: active ? (recovered ?? operation.data) : undefined,
    error: operation.error,
    isPending: operation.isPending,
    isReconciling,
    reconcileError,
    retryReconcile,
    retryable,
    retry,
    unknown,
    decision: active ? decision : null,
    input: operation.variables?.input,
    mutateAsync: (input: Input) => operation.mutateAsync(startAttempt(input)),
    snapshotFailed: active && Boolean(latest.error),
  };
}

export function useClaimWelfare(account: string) {
  return useActivityAction(
    account,
    (siteDay: string, key, signal) => claimWelfare(account, siteDay, key, signal),
    (siteDay, key, signal) => checkWelfareClaim(account, siteDay, key, signal),
    (siteDay, snapshot) =>
      snapshot.master.available &&
      snapshot.welfare.siteDay === siteDay &&
      snapshot.welfare.state === 'available',
  );
}

export function useContributeThursday(account: string) {
  return useActivityAction(
    account,
    ({ periodId, expectedRevision }: EntryInput, key, signal) =>
      contributeThursday(account, periodId, expectedRevision, key, signal),
    ({ periodId, expectedRevision }, key, signal) =>
      checkThursdayContribution(account, periodId, expectedRevision, key, signal),
    ({ periodId, expectedRevision }, snapshot) => {
      const { current, state } = snapshot.thursday;
      return (
        snapshot.master.available &&
        state === 'open' &&
        current?.periodId === periodId &&
        current.revision === expectedRevision &&
        BigInt(current.myCount) < BigInt(current.perUserLimit)
      );
    },
  );
}

export type ActivityConnectionState = 'connecting' | 'connected' | 'disconnected';

export function useActivityAccountEvents(enabled = true, identity = '') {
  const queryClient = useQueryClient();
  const [connection, setConnection] = useState<ActivityConnectionState>('connecting');
  const [recoveryError, setRecoveryError] = useState<unknown>(null);
  const [reconciledAt, setReconciledAt] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const retryRef = useRef<() => Promise<void>>(async () => undefined);
  const retry = useCallback(() => retryRef.current(), []);

  useEffect(() => {
    if (!enabled) return;
    let station: ReturnType<typeof captureStationSession>;
    try {
      station = captureStationSession(queryClient, 'steward');
    } catch {
      return;
    }
    let alive = true;
    const stationCurrent = () => alive && stationSessionMatches(queryClient, 'steward', station);
    let resyncRequest: Promise<void> | null = null;
    let failureTimer: number | undefined;
    let recoveryTimer: number | undefined;
    const initial = queryClient.getQueryState(economyKeys.activities);
    let lastSnapshotAt = initial?.dataUpdatedAt ?? 0;
    // A fresh subscription starts with the same authoritative projection
    // as GET. Give it one chance if the original response was unreadable.
    const initialError = initial?.data ? null : initial?.error;
    let waitingForFirst = isInvalidActivityResponse(initialError);
    let firstTimer: number | undefined;
    let unwatch: (() => void) | undefined;
    let needsSnapshot = !lastSnapshotAt;
    let unavailableSince: number | undefined;
    const recovered = () => {
      window.clearTimeout(failureTimer);
      window.clearTimeout(recoveryTimer);
      failureTimer = undefined;
      unavailableSince = undefined;
      setRecoveryError(null);
      setReconciledAt(Date.now());
    };
    const controller = new AbortController();
    const unavailable = () => {
      unavailableSince ??= Date.now();
      if (failureTimer !== undefined) return;
      failureTimer = window.setTimeout(
        () => {
          if (stationCurrent()) setRecoveryError(new Error('Activity updates are unavailable.'));
        },
        Math.max(0, 15_000 - (Date.now() - unavailableSince)),
      );
    };
    const resync = () => {
      if (!stationCurrent()) return Promise.resolve();
      if (resyncRequest) return resyncRequest;
      unavailable();
      const request = reconcileActivities(queryClient, controller.signal)
        .then(() => {
          if (!alive || !stationCurrent()) return;
          lastSnapshotAt = Date.now();
          needsSnapshot = false;
          recovered();
        })
        .catch(() => undefined)
        .finally(() => {
          if (resyncRequest === request) resyncRequest = null;
        });
      resyncRequest = request;
      return request;
    };
    retryRef.current = resync;
    const disconnect = connectActivityAccountEvents({
      account: stationAccount(station),
      requireInitialSnapshot: waitingForFirst,
      onReplace: (snapshot) => {
        if (!stationCurrent()) return;
        if (waitingForFirst) {
          const current = queryClient.getQueryState(economyKeys.activities);
          // A manual retry or a newer result takes precedence.
          if (current?.fetchStatus !== 'idle' || current.data || current.error !== initialError)
            return stop();
          waitingForFirst = false;
          window.clearTimeout(firstTimer);
          unwatch?.();
        }
        void queryClient.cancelQueries({ queryKey: economyKeys.activities, exact: true });
        queryClient.setQueryData(economyKeys.activities, snapshot);
        lastSnapshotAt = Date.now();
        needsSnapshot = false;
        recovered();
      },
      onResync: (reason) => {
        if (!stationCurrent()) return;
        if (waitingForFirst) return stop();
        if (reason === 'gap' || reason === 'malformed') needsSnapshot = true;
        const freshness = lastSnapshotAt ? 15_000 - (Date.now() - lastSnapshotAt) : 0;
        if (reason === 'disconnect' && freshness > 0) {
          window.clearTimeout(recoveryTimer);
          recoveryTimer = window.setTimeout(() => void resync(), freshness);
        } else void resync();
      },
      onConnectionChange: (state) => {
        if (stationCurrent()) {
          if (waitingForFirst && state === 'disconnected') return stop();
          if (state === 'disconnected') unavailable();
          if (state === 'connected' && !needsSnapshot && unavailableSince !== undefined)
            recovered();
          setConnection(state);
        }
      },
    });
    const online = () => {
      if (waitingForFirst) return stop();
      void resync();
    };
    window.addEventListener('online', online);
    if (waitingForFirst) {
      firstTimer = window.setTimeout(stop, 5_000);
      // React can batch a fast retry and its result into a single render.
      // In that case enabled never toggles, even if the first stream ended.
      const cache = queryClient.getQueryCache();
      const read = cache.find({ queryKey: economyKeys.activities, exact: true });
      unwatch = cache.subscribe((event) => {
        if (event.type !== 'updated' || event.query !== read) return;
        if (event.action.type === 'fetch') stop();
        if (
          event.action.type === 'success' ||
          (event.action.type === 'error' && isInvalidActivityResponse(event.action.error))
        ) {
          unwatch?.();
          setAttempt((previous) => previous + 1);
        }
      });
    }
    return () => {
      unwatch?.();
      stop();
    };

    function stop() {
      if (!alive) return;
      alive = false;
      window.clearTimeout(firstTimer);
      window.clearTimeout(failureTimer);
      window.clearTimeout(recoveryTimer);
      retryRef.current = async () => undefined;
      controller.abort();
      window.removeEventListener('online', online);
      disconnect();
    }
  }, [attempt, enabled, identity, queryClient]);

  return { connection, recoveryError, reconciledAt, retry };
}
