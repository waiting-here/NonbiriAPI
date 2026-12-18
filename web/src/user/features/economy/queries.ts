import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  captureStationSession,
  clearStationSession,
  isStationSessionChanged,
  StationSessionChangedError,
  stationSessionMatches,
} from '@shared/charityManagement';
import { ApiError, isApiError, isUnauthorized } from '@shared/query/http';
import { creditHistoryKeys } from '../credits/queries';
import {
  claimWelfare,
  contributeThursday,
  createDonation,
  editDonation,
  getActivities,
  getDonationIntake,
  getDonation,
  isResponseUnknown,
  terminateDonation,
  withdrawDonation,
  type CreateDonationInput,
} from './api';
import { connectActivityAccountEvents } from './accountEvents';
import { useRateLimitRefresh } from '@shared/operations/useRateLimitRefresh';
import type { ActivitiesSnapshot, Donation } from './types';

export const economyKeys = {
  all: ['user', 'economy'] as const,
  donationIntake: ['user', 'economy', 'donation-intake'] as const,
  donations: ['user', 'economy', 'donations'] as const,
  donation: (id: string) => ['user', 'economy', 'donations', id] as const,
  endpointChoicesRoot: ['user', 'economy', 'endpoint-choices'] as const,
  activities: ['user', 'economy', 'activities'] as const,
};

export async function economySessionRequest<T>(
  queryClient: QueryClient,
  request: () => Promise<T>,
  accountID?: string,
): Promise<T> {
  const station = captureStationSession(queryClient, 'steward');
  if (accountID !== undefined && JSON.parse(station.subject)[1] !== accountID) {
    throw new StationSessionChangedError();
  }
  try {
    const value = await request();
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

export function useDonationIntake(enabled = true) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: economyKeys.donationIntake,
    queryFn: ({ signal }) => economySessionRequest(queryClient, () => getDonationIntake(signal)),
    enabled,
    staleTime: 15_000,
  });
}

export function useDonation(id: string | undefined, enabled = true) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: id ? economyKeys.donation(id) : ([...economyKeys.donations, 'none'] as const),
    queryFn: ({ signal }) => {
      if (!id) throw new Error('A donation id is required.');
      return economySessionRequest(queryClient, () => getDonation(id, signal));
    },
    enabled: enabled && Boolean(id),
  });
  useRateLimitRefresh(
    enabled
      ? (query.data?.keys
          .filter((key) => key.charityState === 'rate_limited')
          .map((key) => key.rateLimitedUntil) ?? [])
      : [],
    () => query.refetch({ throwOnError: true }),
  );
  return query;
}

async function reconcileDonations(
  queryClient: QueryClient,
  donationId?: string,
  includeIntake = false,
): Promise<void> {
  await economySessionRequest(queryClient, async () => {
    const station = captureStationSession(queryClient, 'steward');
    const roots = [
      economyKeys.donations,
      economyKeys.endpointChoicesRoot,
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
      !queryClient
        .getQueryCache()
        .find({ queryKey: economyKeys.donation(donationId), exact: true })
        ?.isActive()
    ) {
      const value = await getDonation(donationId);
      if (!stationSessionMatches(queryClient, 'steward', station))
        throw new StationSessionChangedError();
      queryClient.setQueryData(economyKeys.donation(donationId), value);
    }
    await Promise.all(
      roots
        .filter((queryKey) => queryKey !== economyKeys.donationIntake)
        .map((queryKey) =>
          queryClient.refetchQueries({ queryKey, type: 'active' }, { throwOnError: true }),
        ),
    );
  });
}

function isStationBoundaryError(error: unknown): boolean {
  return (
    isStationSessionChanged(error) ||
    isUnauthorized(error) ||
    (isApiError(error) && error.code === 'forbidden')
  );
}

interface AuthoritativeReconciliation {
  reconcileGeneration: number;
  reconcileError: unknown;
  isReconciling: boolean;
  runReconcile: (request: () => Promise<unknown>) => Promise<void>;
  retryReconcile: () => Promise<void>;
}

function useAuthoritativeReconciliation(): AuthoritativeReconciliation {
  const [reconcileGeneration, setReconcileGeneration] = useState(0);
  const [reconcileError, setReconcileError] = useState<unknown>(null);
  const [isReconciling, setIsReconciling] = useState(false);
  const requestRef = useRef<(() => Promise<unknown>) | null>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);

  const runReconcile = useCallback((request: () => Promise<unknown>) => {
    requestRef.current = request;
    if (inFlightRef.current) return inFlightRef.current;
    setIsReconciling(true);
    setReconcileError(null);
    const operation = Promise.resolve()
      .then(request)
      .then(() => {
        setReconcileGeneration((current) => current + 1);
        setReconcileError(null);
      })
      .catch((error: unknown) => {
        setReconcileError(error);
      })
      .finally(() => {
        if (inFlightRef.current === operation) inFlightRef.current = null;
        setIsReconciling(false);
      });
    inFlightRef.current = operation;
    return operation;
  }, []);

  const retryReconcile = useCallback(() => {
    const request = requestRef.current;
    return request ? runReconcile(request) : Promise.resolve();
  }, [runReconcile]);

  return {
    reconcileGeneration,
    reconcileError,
    isReconciling,
    runReconcile,
    retryReconcile,
  };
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
      await reconcileDonations(client, input.id);
      context.assertCurrent();
      const detail = client.getQueryState<Donation>(economyKeys.donation(input.id));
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
    (_input, error) => {
      // A list refresh cannot establish whether this particular POST was saved.
      if (
        error &&
        !(error instanceof ApiError && (error.status === 409 || error.code === 'result_unknown'))
      )
        return;
      return reconcileDonations(client, undefined, true);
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
      const snapshot = await economySessionRequest(queryClient, () => getActivities(signal));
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
  });
}

async function reconcileActivities(
  queryClient: QueryClient,
  signal?: AbortSignal,
): Promise<ActivitiesSnapshot> {
  await queryClient.cancelQueries({ queryKey: economyKeys.activities, exact: true });
  const beforeData = queryClient.getQueryData<ActivitiesSnapshot>(economyKeys.activities);
  const beforeUpdatedAt =
    queryClient.getQueryState<ActivitiesSnapshot>(economyKeys.activities)?.dataUpdatedAt ?? 0;
  const snapshot = await economySessionRequest(queryClient, () => getActivities(signal));
  if (signal?.aborted) return snapshot;
  const currentData = queryClient.getQueryData<ActivitiesSnapshot>(economyKeys.activities);
  const currentUpdatedAt =
    queryClient.getQueryState<ActivitiesSnapshot>(economyKeys.activities)?.dataUpdatedAt ?? 0;
  if (currentData === beforeData && currentUpdatedAt === beforeUpdatedAt) {
    queryClient.setQueryData(economyKeys.activities, snapshot);
  }
  return snapshot;
}

export function useClaimWelfare(account: string) {
  const queryClient = useQueryClient();
  const reconciliation = useAuthoritativeReconciliation();
  const mutation = useMutation({
    mutationFn: () => economySessionRequest(queryClient, claimWelfare, account),
    retry: false,
    onSettled: (_data, error) => {
      if (isStationBoundaryError(error)) return;
      if (!error || isResponseUnknown(error)) {
        void queryClient.invalidateQueries({ queryKey: creditHistoryKeys.account(account) });
      }
      return reconciliation.runReconcile(() => reconcileActivities(queryClient));
    },
  });
  return { ...mutation, ...reconciliation };
}

export function useContributeThursday(account: string) {
  const queryClient = useQueryClient();
  const reconciliation = useAuthoritativeReconciliation();
  const mutation = useMutation({
    mutationFn: ({ periodId, expectedRevision }: { periodId: string; expectedRevision: string }) =>
      economySessionRequest(
        queryClient,
        () => contributeThursday(periodId, expectedRevision),
        account,
      ),
    retry: false,
    onSettled: (_data, error) => {
      if (isStationBoundaryError(error)) return;
      if (!error || isResponseUnknown(error)) {
        void queryClient.invalidateQueries({ queryKey: creditHistoryKeys.account(account) });
      }
      return reconciliation.runReconcile(() => reconcileActivities(queryClient));
    },
  });
  return { ...mutation, ...reconciliation };
}

export type ActivityConnectionState = 'connecting' | 'connected' | 'disconnected';

export function useActivityAccountEvents(enabled = true, identity = '') {
  const queryClient = useQueryClient();
  const [connection, setConnection] = useState<ActivityConnectionState>('connecting');
  const [recoveryError, setRecoveryError] = useState<unknown>(null);
  const [reconciledAt, setReconciledAt] = useState(0);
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
    let lastSnapshotAt = queryClient.getQueryState(economyKeys.activities)?.dataUpdatedAt ?? 0;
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
      onReplace: (snapshot) => {
        if (!stationCurrent()) return;
        void queryClient.cancelQueries({ queryKey: economyKeys.activities, exact: true });
        queryClient.setQueryData(economyKeys.activities, snapshot);
        lastSnapshotAt = Date.now();
        needsSnapshot = false;
        recovered();
      },
      onResync: (reason) => {
        if (reason === 'gap' || reason === 'malformed') needsSnapshot = true;
        const freshness = lastSnapshotAt ? 15_000 - (Date.now() - lastSnapshotAt) : 0;
        if ((reason === 'disconnect' || reason === 'reconnect') && freshness > 0) {
          window.clearTimeout(recoveryTimer);
          recoveryTimer = window.setTimeout(() => void resync(), freshness);
        } else void resync();
      },
      onConnectionChange: (state) => {
        if (stationCurrent()) {
          if (state === 'disconnected') unavailable();
          if (state === 'connected' && !needsSnapshot && unavailableSince !== undefined)
            recovered();
          setConnection(state);
        }
      },
    });
    const online = () => {
      void resync();
    };
    window.addEventListener('online', online);
    return () => {
      alive = false;
      window.clearTimeout(failureTimer);
      window.clearTimeout(recoveryTimer);
      retryRef.current = async () => undefined;
      controller.abort();
      window.removeEventListener('online', online);
      disconnect();
    };
  }, [enabled, identity, queryClient]);

  return { connection, recoveryError, reconciledAt, retry };
}
