import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  beginManagementSessionRequest,
  clearManagementSession,
  noteManagementSessionSuccess,
} from '@shared/charityManagement';
import { ApiError } from '@shared/query/http';
import {
  economyKeys,
  useActivities,
  useActivityAccountEvents,
  useClaimWelfare,
  useContributeThursday,
  useCreateDonation,
  useEditDonation,
  useTerminateDonation,
  useWithdrawDonation,
} from './queries';
import type { ActivitiesSnapshot, Donation } from './types';

const mocks = vi.hoisted(() => ({
  claimWelfare: vi.fn(),
  connect: vi.fn(),
  contributeThursday: vi.fn(),
  createDonation: vi.fn(),
  editDonation: vi.fn(),
  getActivities: vi.fn(),
  getDonationIntake: vi.fn(),
  getDonation: vi.fn(),
  getDonations: vi.fn(),
  getEndpointChoices: vi.fn(),
  terminateDonation: vi.fn(),
  withdrawDonation: vi.fn(),
}));

vi.mock('./accountEvents', () => ({
  connectActivityAccountEvents: mocks.connect,
}));

vi.mock('./api', async (loadOriginal) => ({
  ...(await loadOriginal<typeof import('./api')>()),
  claimWelfare: mocks.claimWelfare,
  contributeThursday: mocks.contributeThursday,
  createDonation: mocks.createDonation,
  editDonation: mocks.editDonation,
  getActivities: mocks.getActivities,
  getDonationIntake: mocks.getDonationIntake,
  getDonation: mocks.getDonation,
  getDonations: mocks.getDonations,
  getEndpointChoices: mocks.getEndpointChoices,
  terminateDonation: mocks.terminateDonation,
  withdrawDonation: mocks.withdrawDonation,
}));

interface EventHandlers {
  onReplace: (snapshot: ActivitiesSnapshot, revision: string) => void;
  onResync: (reason: 'gap' | 'malformed' | 'disconnect' | 'reconnect') => void;
  onConnectionChange: (state: 'connecting' | 'connected' | 'disconnected') => void;
}

const OLD_SNAPSHOT: ActivitiesSnapshot = {
  loan: {
    enabled: false,
    available: false,
    reason: 'disabled',
    tiers: ['10000', '100000', '1000000'],
  },
  master: { enabled: true, available: true, reason: 'available' },
  welfare: {
    asset: 'game',
    poolAsset: 'general',
    enabled: true,
    state: 'available',
    siteDay: '2026-08-31',
    threshold: '10',
    cap: '2.5',
    poolBalance: '10',
    claimedToday: false,
  },
  thursday: {
    enabled: true,
    state: 'ended',
    serverNow: 1_788_200_000,
    current: null,
    next: null,
    lastResult: {
      periodId: 'thu_abcdefghijklmnopqrstuA',
      myCount: '1',
      myContributed: '50',
      payout: '60',
      unpaidReason: null,
    },
  },
};

const NEW_SNAPSHOT: ActivitiesSnapshot = {
  ...OLD_SNAPSHOT,
  welfare: { ...OLD_SNAPSHOT.welfare, state: 'claimed', claimedToday: true },
  thursday: { ...OLD_SNAPSHOT.thursday, lastResult: null },
};

const DONATION: Donation = {
  id: '41',
  status: 'pending',
  revision: '9',
  description: 'same authority value',
  reviewResult: null,
  keys: [],
  createdAt: 1_788_100_000,
  updatedAt: 1_788_100_010,
};

const OWNER_ACCOUNT_ID = '7';

function ownerDonationsPageKey(page: string, pageSize = 20) {
  return [...economyKeys.donations, 'pages', OWNER_ACCOUNT_ID, '', '', page, pageSize] as const;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe('activity query authority recovery', () => {
  let handlers: EventHandlers;
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['user', 'session'], {
      user: { id: '7', username: 'tester', effective_level: 1 },
    });
    mocks.claimWelfare.mockReset();
    mocks.contributeThursday.mockReset();
    mocks.createDonation.mockReset();
    mocks.editDonation.mockReset();
    mocks.getActivities.mockReset();
    mocks.getDonationIntake.mockReset();
    mocks.getDonation.mockReset();
    mocks.getDonations.mockReset();
    mocks.getEndpointChoices.mockReset();
    mocks.terminateDonation.mockReset();
    mocks.withdrawDonation.mockReset();
    mocks.connect.mockReset();
    mocks.connect.mockImplementation((options: EventHandlers) => {
      handlers = options;
      return vi.fn();
    });
  });

  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }

  function activePageFixture<T>(
    queryKey: readonly unknown[],
    initialData: T,
    read: () => Promise<T>,
  ) {
    const observer = new QueryObserver<T>(queryClient, {
      queryKey,
      queryFn: () => read(),
      initialData,
      staleTime: Infinity,
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    return { observer, unsubscribe };
  }

  it('keeps its stream across a refresh with the same account and permissions', async () => {
    const rendered = renderHook(() => useActivityAccountEvents(true, '7'), {
      initialProps: { updated: 1 },
      wrapper,
    });
    await waitFor(() => expect(mocks.connect).toHaveBeenCalledTimes(1));
    const old = handlers;
    act(() => old.onConnectionChange('disconnected'));
    const generation = beginManagementSessionRequest(queryClient, 'steward');
    noteManagementSessionSuccess(
      queryClient,
      'steward',
      queryClient.getQueryData(['user', 'session']),
      generation,
    );
    rendered.rerender({ updated: 2 });
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    act(() => handlers.onConnectionChange('connected'));
    expect(rendered.result.current.connection).toBe('connected');
    rendered.unmount();
  });

  it('uses complete SSE replacement and prevents an older gap GET from overwriting it', async () => {
    queryClient.setQueryData(economyKeys.activities, OLD_SNAPSHOT);
    const request = deferred<ActivitiesSnapshot>();
    mocks.getActivities.mockReturnValue(request.promise);
    const rendered = renderHook(() => useActivityAccountEvents(true, '7'), { wrapper });
    await waitFor(() => expect(mocks.connect).toHaveBeenCalledTimes(1));

    act(() => handlers.onResync('gap'));
    await waitFor(() => expect(mocks.getActivities).toHaveBeenCalledTimes(1));
    act(() => handlers.onReplace(NEW_SNAPSHOT, '9'));
    expect(queryClient.getQueryData(economyKeys.activities)).toEqual(NEW_SNAPSHOT);
    expect(
      queryClient.getQueryData<ActivitiesSnapshot>(economyKeys.activities)?.thursday.lastResult,
    ).toBeNull();

    await act(async () => request.resolve(OLD_SNAPSHOT));
    await waitFor(() =>
      expect(queryClient.getQueryData(economyKeys.activities)).toEqual(NEW_SNAPSHOT),
    );
    rendered.unmount();
  });

  it('recovers a brief disconnect silently without fetching a fresh snapshot twice', async () => {
    vi.useFakeTimers();
    queryClient.setQueryData(economyKeys.activities, OLD_SNAPSHOT);
    const rendered = renderHook(() => useActivityAccountEvents(true, '7'), { wrapper });
    try {
      act(() => {
        handlers.onConnectionChange('disconnected');
        handlers.onResync('disconnect');
      });
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(rendered.result.current.recoveryError).toBeNull();
      expect(mocks.getActivities).not.toHaveBeenCalled();
      act(() => handlers.onReplace(NEW_SNAPSHOT, '10'));
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(rendered.result.current.recoveryError).toBeNull();
      expect(mocks.getActivities).not.toHaveBeenCalled();
    } finally {
      rendered.unmount();
      vi.useRealTimers();
    }
  });

  it('shows one recovery state after 15 seconds even when the authority read is hanging', async () => {
    vi.useFakeTimers();
    queryClient.setQueryData(economyKeys.activities, OLD_SNAPSHOT);
    const request = deferred<ActivitiesSnapshot>();
    mocks.getActivities.mockReturnValue(request.promise);
    const rendered = renderHook(() => useActivityAccountEvents(true, '7'), { wrapper });
    try {
      act(() => {
        handlers.onConnectionChange('disconnected');
        handlers.onResync('disconnect');
      });
      await act(() => vi.advanceTimersByTimeAsync(14_999));
      expect(rendered.result.current.recoveryError).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(rendered.result.current.recoveryError).toBeInstanceOf(Error);
      expect(mocks.getActivities).toHaveBeenCalledTimes(1);
      act(() => {
        void rendered.result.current.retry();
        handlers.onResync('gap');
      });
      expect(mocks.getActivities).toHaveBeenCalledTimes(1);
      await act(async () => request.resolve(NEW_SNAPSHOT));
      expect(rendered.result.current.recoveryError).toBeNull();
      expect(queryClient.getQueryData(economyKeys.activities)).toEqual(NEW_SNAPSHOT);
    } finally {
      rendered.unmount();
      vi.useRealTimers();
    }
  });

  it('counts a successful recovery GET as fresh during the next short disconnect', async () => {
    vi.useFakeTimers();
    queryClient.setQueryData(economyKeys.activities, OLD_SNAPSHOT, {
      updatedAt: Date.now() - 30_000,
    });
    mocks.getActivities.mockResolvedValue(NEW_SNAPSHOT);
    const rendered = renderHook(() => useActivityAccountEvents(true, '7'), { wrapper });
    try {
      act(() => handlers.onResync('gap'));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(mocks.getActivities).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      act(() => {
        handlers.onConnectionChange('disconnected');
        handlers.onResync('disconnect');
      });
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(mocks.getActivities).toHaveBeenCalledTimes(1);
      act(() => handlers.onConnectionChange('connected'));
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(mocks.getActivities).toHaveBeenCalledTimes(1);
      expect(rendered.result.current.recoveryError).toBeNull();
    } finally {
      rendered.unmount();
      vi.useRealTimers();
    }
  });

  it('clears a long-disconnect error after stable heartbeats resume an intact replay cursor', async () => {
    vi.useFakeTimers();
    queryClient.setQueryData(economyKeys.activities, OLD_SNAPSHOT, {
      updatedAt: Date.now() - 30_000,
    });
    mocks.getActivities.mockRejectedValue(new Error('Offline'));
    const rendered = renderHook(() => useActivityAccountEvents(true, '7'), { wrapper });
    try {
      act(() => {
        handlers.onConnectionChange('disconnected');
        handlers.onResync('disconnect');
      });
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(rendered.result.current.recoveryError).toBeInstanceOf(Error);
      expect(mocks.getActivities).toHaveBeenCalledTimes(1);
      act(() => handlers.onConnectionChange('connected'));
      expect(rendered.result.current.recoveryError).toBeNull();
      expect(queryClient.getQueryData(economyKeys.activities)).toEqual(OLD_SNAPSHOT);
      expect(mocks.getActivities).toHaveBeenCalledTimes(1);
    } finally {
      rendered.unmount();
      vi.useRealTimers();
    }
  });

  it('keeps a malformed-frame recovery error until an authoritative snapshot arrives', async () => {
    vi.useFakeTimers();
    queryClient.setQueryData(economyKeys.activities, OLD_SNAPSHOT);
    mocks.getActivities.mockRejectedValue(new Error('Offline'));
    const rendered = renderHook(() => useActivityAccountEvents(true, '7'), { wrapper });
    try {
      act(() => handlers.onResync('malformed'));
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(rendered.result.current.recoveryError).toBeInstanceOf(Error);
      act(() => handlers.onConnectionChange('connected'));
      expect(rendered.result.current.recoveryError).toBeInstanceOf(Error);
      act(() => handlers.onReplace(NEW_SNAPSHOT, '12'));
      expect(rendered.result.current.recoveryError).toBeNull();
    } finally {
      rendered.unmount();
      vi.useRealTimers();
    }
  });

  it('prevents an ordinary activities GET from overwriting a newer SSE snapshot', async () => {
    const request = deferred<ActivitiesSnapshot>();
    mocks.getActivities.mockReturnValue(request.promise);
    const rendered = renderHook(() => useActivities(), { wrapper });
    await waitFor(() => expect(mocks.getActivities).toHaveBeenCalledTimes(1));
    act(() => queryClient.setQueryData(economyKeys.activities, NEW_SNAPSHOT));
    await act(async () => {
      request.resolve(OLD_SNAPSHOT);
      await request.promise;
    });
    await waitFor(() =>
      expect(queryClient.getQueryData(economyKeys.activities)).toEqual(NEW_SNAPSHOT),
    );
    rendered.unmount();
  });

  it('drops an old account stream replacement after the station session closes', async () => {
    queryClient.setQueryData(economyKeys.activities, OLD_SNAPSHOT);
    const rendered = renderHook(() => useActivityAccountEvents(true, '7'), { wrapper });
    await waitFor(() => expect(mocks.connect).toHaveBeenCalledTimes(1));
    act(() => clearManagementSession(queryClient, 'steward'));
    act(() => handlers.onReplace(NEW_SNAPSHOT, '9'));
    expect(queryClient.getQueryData(economyKeys.activities)).toBeUndefined();
    rendered.unmount();
  });

  it('keeps the account session open for a domain feature_disabled 403', async () => {
    const rejected = new ApiError('feature_disabled', 'closed', 403);
    mocks.claimWelfare.mockRejectedValue(rejected);
    mocks.getActivities.mockResolvedValue(OLD_SNAPSHOT);
    const rendered = renderHook(() => useClaimWelfare(OWNER_ACCOUNT_ID), { wrapper });
    let caught: unknown;
    await act(async () => {
      try {
        await rendered.result.current.mutateAsync();
      } catch (error) {
        caught = error;
      }
    });
    expect(caught).toBe(rejected);
    expect(queryClient.getQueryData<{ user: { id: string } }>(['user', 'session'])?.user.id).toBe(
      '7',
    );
    expect(mocks.getActivities).toHaveBeenCalledTimes(1);
    rendered.unmount();
  });

  it.each([
    ['409 conflict', new ApiError('conflict', 'revision changed', 409)],
    ['response unknown', new ApiError('network_error', 'response lost', 0)],
  ])(
    'reconciles an activity %s with one GET and never resubmits the mutation',
    async (_name, rejected) => {
      mocks.claimWelfare.mockRejectedValue(rejected);
      mocks.getActivities.mockResolvedValue(NEW_SNAPSHOT);
      const rendered = renderHook(() => useClaimWelfare(OWNER_ACCOUNT_ID), { wrapper });
      await act(async () => {
        await expect(rendered.result.current.mutateAsync()).rejects.toBe(rejected);
      });
      await waitFor(() => expect(mocks.getActivities).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(rendered.result.current.reconcileGeneration).toBe(1));
      expect(rendered.result.current.reconcileError).toBeNull();
      expect(mocks.claimWelfare).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryData(economyKeys.activities)).toEqual(NEW_SNAPSHOT);
      rendered.rerender();
      expect(mocks.claimWelfare).toHaveBeenCalledTimes(1);
      rendered.unmount();
    },
  );

  it('keeps an unknown donation intent and replays the original body and key', async () => {
    const rejected = new ApiError('network_error', 'response lost', 0);
    mocks.createDonation
      .mockRejectedValueOnce(rejected)
      .mockResolvedValueOnce({ id: '91' } as Donation);
    mocks.getDonationIntake.mockResolvedValue('open');
    const rendered = renderHook(() => useCreateDonation(), { wrapper });
    const input = {
      description: 'one intent',
      keys: [{ endpointKeyId: '61', expiresAt: null }],
      ownershipAuthorized: true as const,
      discordPublicThanks: false,
    };
    await act(async () => {
      await expect(rendered.result.current.mutateAsync(input)).rejects.toBe(rejected);
    });
    expect(rendered.result.current.outcome).toBe('unknown');
    expect(mocks.getDonationIntake).not.toHaveBeenCalled();
    const original = structuredClone(mocks.createDonation.mock.calls[0]![0]);
    const key = mocks.createDonation.mock.calls[0]![1];
    input.description = 'edited outside the operation';
    await act(async () => {
      await rendered.result.current.mutateAsync(rendered.result.current.variables!);
    });
    expect(mocks.createDonation.mock.calls[1]![0]).toEqual(original);
    expect(mocks.createDonation.mock.calls[1]![1]).toBe(key);
    expect(rendered.result.current.outcome).toBe('confirmed');
    expect(mocks.getDonationIntake).toHaveBeenCalledTimes(1);
    rendered.unmount();
  });

  it('refreshes donation pages after an explicit conflict without resubmitting', async () => {
    const rejected = new ApiError('conflict', 'revision changed', 409);
    const pageRead = vi.fn().mockResolvedValue({ marker: 'fresh' });
    const page = activePageFixture(ownerDonationsPageKey('1'), { marker: 'old' }, pageRead);
    mocks.createDonation.mockRejectedValue(rejected);
    mocks.getDonationIntake.mockResolvedValue('open');
    const rendered = renderHook(() => useCreateDonation(), { wrapper });
    await act(async () => {
      await expect(
        rendered.result.current.mutateAsync({
          description: 'keep this draft',
          keys: [{ endpointKeyId: '61', expiresAt: null }],
          ownershipAuthorized: true,
          discordPublicThanks: false,
        }),
      ).rejects.toBe(rejected);
    });
    expect(rendered.result.current.outcome).toBe('conflict');
    expect(pageRead).toHaveBeenCalledTimes(1);
    expect(mocks.createDonation).toHaveBeenCalledTimes(1);
    rendered.unmount();
    page.unsubscribe();
  });

  it('keeps an activity reconcile generation blocked after GET failure and retries only the GET', async () => {
    const rejected = new ApiError('network_error', 'response lost', 0);
    const refreshFailure = new ApiError('network_error', 'refresh failed', 0);
    mocks.claimWelfare.mockRejectedValue(rejected);
    mocks.getActivities.mockRejectedValueOnce(refreshFailure).mockResolvedValueOnce(OLD_SNAPSHOT);
    const rendered = renderHook(() => useClaimWelfare(OWNER_ACCOUNT_ID), { wrapper });
    await act(async () => {
      await expect(rendered.result.current.mutateAsync()).rejects.toBe(rejected);
    });
    await waitFor(() => expect(rendered.result.current.reconcileError).toBe(refreshFailure));
    expect(rendered.result.current.reconcileGeneration).toBe(0);
    expect(mocks.claimWelfare).toHaveBeenCalledTimes(1);

    await act(async () => rendered.result.current.retryReconcile());
    await waitFor(() => expect(rendered.result.current.reconcileGeneration).toBe(1));
    expect(rendered.result.current.reconcileError).toBeNull();
    expect(mocks.getActivities).toHaveBeenCalledTimes(2);
    expect(mocks.claimWelfare).toHaveBeenCalledTimes(1);
    rendered.unmount();
  });

  it('reconciles a Thursday response-unknown with one GET and never resubmits it', async () => {
    const rejected = new ApiError('network_error', 'response lost', 0);
    mocks.contributeThursday.mockRejectedValue(rejected);
    mocks.getActivities.mockResolvedValue(OLD_SNAPSHOT);
    const rendered = renderHook(() => useContributeThursday(OWNER_ACCOUNT_ID), { wrapper });
    await act(async () => {
      await expect(
        rendered.result.current.mutateAsync({
          periodId: 'thu_abcdefghijklmnopqrstuA',
          expectedRevision: '7',
        }),
      ).rejects.toBe(rejected);
    });
    await waitFor(() => expect(rendered.result.current.reconcileGeneration).toBe(1));
    expect(rendered.result.current.reconcileError).toBeNull();
    expect(mocks.getActivities).toHaveBeenCalledTimes(1);
    expect(mocks.contributeThursday).toHaveBeenCalledTimes(1);
    rendered.rerender();
    expect(mocks.contributeThursday).toHaveBeenCalledTimes(1);
    rendered.unmount();
  });

  it('retries only reads after a confirmed donation write and failed refresh', async () => {
    const refreshFailure = new ApiError('network_error', 'capability refresh failed', 0);
    mocks.createDonation.mockResolvedValue({ id: '91' } as Donation);
    mocks.getDonationIntake.mockRejectedValueOnce(refreshFailure).mockResolvedValueOnce('open');
    const rendered = renderHook(() => useCreateDonation(), { wrapper });
    await act(async () => {
      await rendered.result.current.mutateAsync({
        description: 'saved intent',
        keys: [{ endpointKeyId: '61', expiresAt: null }],
        ownershipAuthorized: true,
        discordPublicThanks: false,
      });
    });
    expect(rendered.result.current.outcome).toBe('refresh-failed');
    expect(rendered.result.current.refreshError).toBe(refreshFailure);
    await act(async () => rendered.result.current.refresh());
    expect(rendered.result.current.outcome).toBe('confirmed');
    expect(mocks.getDonationIntake).toHaveBeenCalledTimes(2);
    expect(mocks.createDonation).toHaveBeenCalledTimes(1);
    rendered.unmount();
  });

  it('refreshes each active donation page once and only marks the inactive page stale', async () => {
    const firstRead = vi.fn().mockResolvedValue({ marker: 'refreshed first page' });
    const secondRead = vi.fn().mockResolvedValue({ marker: 'refreshed second page' });
    const inactiveRead = vi.fn().mockResolvedValue({ marker: 'unexpected inactive request' });
    const firstPage = activePageFixture(
      ownerDonationsPageKey('1'),
      { marker: 'old first page' },
      firstRead,
    );
    const secondPage = activePageFixture(
      ownerDonationsPageKey('2'),
      { marker: 'old second page' },
      secondRead,
    );
    const inactiveKey = ownerDonationsPageKey('3');
    const inactivePage = new QueryObserver(queryClient, {
      queryKey: inactiveKey,
      queryFn: () => inactiveRead(),
      initialData: { marker: 'cached inactive page' },
      staleTime: Infinity,
      retry: false,
    });
    const rejected = new ApiError('network_error', 'response lost', 0);
    mocks.editDonation.mockRejectedValue(rejected);
    mocks.getDonation.mockResolvedValue(DONATION);
    const rendered = renderHook(() => useEditDonation(), { wrapper });

    await act(async () => {
      await expect(
        rendered.result.current.mutateAsync({
          id: DONATION.id,
          description: DONATION.description,
          expectedRevision: DONATION.revision,
        }),
      ).rejects.toBe(rejected);
    });
    await waitFor(() => expect(rendered.result.current.reconcileGeneration).toBe(1));

    expect(firstRead).toHaveBeenCalledTimes(1);
    expect(secondRead).toHaveBeenCalledTimes(1);
    expect(inactiveRead).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(ownerDonationsPageKey('1'))).toEqual({
      marker: 'refreshed first page',
    });
    expect(queryClient.getQueryData(ownerDonationsPageKey('2'))).toEqual({
      marker: 'refreshed second page',
    });
    expect(queryClient.getQueryData(inactiveKey)).toEqual({ marker: 'cached inactive page' });
    expect(queryClient.getQueryState(inactiveKey)?.isInvalidated).toBe(true);
    expect(rendered.result.current.reconcileError).toBeNull();
    expect(mocks.getDonation).toHaveBeenCalledTimes(1);
    expect(mocks.editDonation).toHaveBeenCalledTimes(1);

    rendered.unmount();
    firstPage.unsubscribe();
    secondPage.unsubscribe();
    inactivePage.destroy();
  });

  it.each(['edit', 'withdraw', 'terminate'] as const)(
    'rechecks an uncertain %s and keeps its operation id until another version supersedes it',
    async (action) => {
      const method = {
        edit: mocks.editDonation,
        withdraw: mocks.withdrawDonation,
        terminate: mocks.terminateDonation,
      }[action];
      const input = {
        id: DONATION.id,
        description: 'Only this description',
        expectedRevision: DONATION.revision,
      };
      const disconnected = new ApiError('network_error', 'unknown', 0);
      method.mockRejectedValue(disconnected);
      mocks.getDonation.mockResolvedValue(DONATION);
      const view = renderHook(
        () => {
          const edit = useEditDonation();
          const withdraw = useWithdrawDonation();
          const terminate = useTerminateDonation();
          return { edit, withdraw, terminate }[action];
        },
        { wrapper },
      );
      const send = () => view.result.current.mutateAsync(input);
      await act(async () => {
        await expect(send()).rejects.toBe(disconnected);
      });
      const keyIndex = action === 'edit' ? 3 : 2;
      const key = method.mock.calls[0][keyIndex];
      expect(key).toMatch(/^[a-zA-Z0-9_-]{22,128}$/);
      expect(method).toHaveBeenCalledTimes(1);
      expect(view.result.current.outcome).toBe('unknown');
      mocks.getDonation.mockRejectedValueOnce(disconnected);
      await act(async () => {
        expect(await view.result.current.checkForRetry()).toBe(false);
      });
      expect(view.result.current.reconcileError).toBe(disconnected);
      expect(method).toHaveBeenCalledTimes(1);
      await act(async () => {
        expect(await view.result.current.checkForRetry()).toBe(true);
        await expect(send()).rejects.toBe(disconnected);
      });
      expect(method.mock.calls[1][keyIndex]).toBe(key);
      mocks.getDonation.mockResolvedValue({ ...DONATION, revision: '10' });
      await act(async () => {
        expect(await view.result.current.checkForRetry()).toBe(false);
      });
      expect(view.result.current.outcome).toBe('conflict');
      expect(method).toHaveBeenCalledTimes(2);
      view.unmount();
    },
  );

  it('advances edit, withdraw, and terminate only from their successful list/detail GETs', async () => {
    const rejected = new ApiError('network_error', 'response lost', 0);
    const donationPageRead = vi.fn().mockResolvedValue({ marker: 'refreshed donation page' });
    const donationPage = activePageFixture(
      ownerDonationsPageKey('1'),
      { marker: 'old donation page' },
      donationPageRead,
    );
    mocks.getDonation.mockResolvedValue(DONATION);

    mocks.editDonation.mockRejectedValue(rejected);
    const edit = renderHook(() => useEditDonation(), { wrapper });
    await act(async () => {
      await expect(
        edit.result.current.mutateAsync({
          id: DONATION.id,
          description: DONATION.description,
          expectedRevision: DONATION.revision,
        }),
      ).rejects.toBe(rejected);
    });
    await waitFor(() => expect(edit.result.current.reconcileGeneration).toBe(1));
    expect(edit.result.current.reconcileError).toBeNull();
    expect(mocks.editDonation).toHaveBeenCalledTimes(1);
    edit.unmount();

    mocks.withdrawDonation.mockRejectedValue(rejected);
    const withdraw = renderHook(() => useWithdrawDonation(), { wrapper });
    await act(async () => {
      await expect(
        withdraw.result.current.mutateAsync({
          id: DONATION.id,
          expectedRevision: DONATION.revision,
        }),
      ).rejects.toBe(rejected);
    });
    await waitFor(() => expect(withdraw.result.current.reconcileGeneration).toBe(1));
    expect(withdraw.result.current.reconcileError).toBeNull();
    expect(mocks.withdrawDonation).toHaveBeenCalledTimes(1);
    withdraw.unmount();

    mocks.terminateDonation.mockRejectedValue(rejected);
    const terminate = renderHook(() => useTerminateDonation(), { wrapper });
    await act(async () => {
      await expect(
        terminate.result.current.mutateAsync({
          id: DONATION.id,
          expectedRevision: DONATION.revision,
        }),
      ).rejects.toBe(rejected);
    });
    await waitFor(() => expect(terminate.result.current.reconcileGeneration).toBe(1));
    expect(terminate.result.current.reconcileError).toBeNull();
    expect(mocks.terminateDonation).toHaveBeenCalledTimes(1);
    expect(mocks.getDonations).not.toHaveBeenCalled();
    expect(donationPageRead).toHaveBeenCalledTimes(3);
    expect(mocks.getDonation).toHaveBeenCalledTimes(3);
    terminate.unmount();
    donationPage.unsubscribe();
  });

  it('closes the station on an unauthorized authentication boundary', async () => {
    const rejected = new ApiError('unauthorized', 'closed', 401);
    mocks.claimWelfare.mockRejectedValue(rejected);
    queryClient.setQueryData(economyKeys.activities, OLD_SNAPSHOT);
    const rendered = renderHook(() => useClaimWelfare(OWNER_ACCOUNT_ID), { wrapper });
    let caught: unknown;
    await act(async () => {
      try {
        await rendered.result.current.mutateAsync();
      } catch (error) {
        caught = error;
      }
    });
    expect(caught).toBe(rejected);
    expect(queryClient.getQueryData(['user', 'session'])).toBeNull();
    expect(queryClient.getQueryData(economyKeys.activities)).toBeUndefined();
    expect(mocks.getActivities).not.toHaveBeenCalled();
    rendered.unmount();
  });
});
