import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@shared/query/http';
import { renderWithProviders } from '../../../../test/unit/support';
import userEn from '../../i18n/en.json';
import { ActivitiesPage } from '../../pages/ActivitiesPage';

vi.mock('../attendance/AttendanceSection', () => ({ AttendanceSection: () => null }));
import { ThursdayCard, WelfareCard } from './ActivitiesPanels';
import * as economyQueries from './queries';
import type {
  ActivitiesSnapshot,
  ThursdayContributionResult,
  ThursdayView,
  WelfareClaimResult,
  WelfareView,
} from './types';

const pageMocks = vi.hoisted(() => ({
  useUserSession: vi.fn(),
}));

vi.mock('../../data', async (loadOriginal) => ({
  ...(await loadOriginal<typeof import('../../data')>()),
  useUserSession: pageMocks.useUserSession,
}));

vi.mock('./queries', async (loadOriginal) => ({
  ...(await loadOriginal<typeof import('./queries')>()),
  useActivities: vi.fn(),
  useActivityAccountEvents: vi.fn(),
  useClaimWelfare: vi.fn(),
  useContributeThursday: vi.fn(),
}));

function mutationResult() {
  return {
    data: undefined as WelfareClaimResult | ThursdayContributionResult | undefined,
    error: null as unknown,
    isPending: false,
    reconcileGeneration: 0,
    reconcileError: null as unknown,
    isReconciling: false,
    retryReconcile: vi.fn(() => Promise.resolve()),
    reset: vi.fn(),
    mutateAsync: vi.fn(),
  };
}

let claimMutation = mutationResult();
let contributionMutation = mutationResult();

const welfare: WelfareView = {
  asset: 'game',
  poolAsset: 'general',
  enabled: true,
  state: 'empty',
  siteDay: '2026-08-31',
  threshold: '10',
  cap: '2.5',
  poolBalance: '0.009',
  claimedToday: false,
};

const thursday: ThursdayView = {
  enabled: true,
  state: 'open',
  serverNow: 1_788_111_000,
  current: {
    periodId: 'thu_abcdefghijklmnopqrstuA',
    revision: '7',
    opensAt: 1_788_110_000,
    closesAt: 1_788_196_400,
    literature: '<img src=x onerror=alert(1)> **not markdown**',
    entry: '50.001',
    perUserLimit: 3,
    poolBalance: '12345678901234567890.123',
    myCount: '1',
    myContributed: '50.001',
  },
  next: null,
  lastResult: null,
};

const activityCopy = userEn.user.activities;

describe('activity cards', () => {
  beforeEach(() => {
    claimMutation = mutationResult();
    contributionMutation = mutationResult();
    vi.mocked(economyQueries.useClaimWelfare).mockReturnValue(claimMutation as never);
    vi.mocked(economyQueries.useContributeThursday).mockReturnValue(contributionMutation as never);
    pageMocks.useUserSession.mockReturnValue({
      data: { user: { id: '7', username: 'owner', effective_level: 1 } },
      error: null,
      isPending: false,
      refetch: vi.fn(),
    });
  });

  it('keeps actual page locks mounted across ordinary SSE day and period replacement', async () => {
    const unknown = new ApiError('network_error', 'response lost', 0);
    claimMutation = {
      ...mutationResult(),
      error: unknown,
      mutateAsync: vi.fn(() => Promise.reject(unknown)),
    };
    contributionMutation = {
      ...mutationResult(),
      error: unknown,
      mutateAsync: vi.fn(() => Promise.reject(unknown)),
    };
    vi.mocked(economyQueries.useClaimWelfare).mockReturnValue(claimMutation as never);
    vi.mocked(economyQueries.useContributeThursday).mockReturnValue(contributionMutation as never);
    let snapshot: ActivitiesSnapshot = {
      loan: {
        enabled: false,
        available: false,
        reason: 'disabled',
        tiers: ['10000', '100000', '1000000'],
      },
      master: { enabled: true, available: true, reason: 'available' },
      welfare: { ...welfare, state: 'available', poolBalance: '10' },
      thursday,
    };
    vi.mocked(economyQueries.useActivities).mockImplementation(
      () =>
        ({
          data: snapshot,
          error: null,
          isPending: false,
          refetch: vi.fn(),
        }) as never,
    );
    vi.mocked(economyQueries.useActivityAccountEvents).mockReturnValue({
      connection: 'connected',
      recoveryError: null,
      reconciledAt: 0,
      retry: vi.fn(async () => undefined),
    });
    const rendered = await renderWithProviders(<ActivitiesPage />, {
      station: 'user',
      role: 'user',
    });
    const actionName = activityCopy.thursday.contributeOnce;
    const welfareActionName = activityCopy.welfare.claim;
    await rendered.user.click(screen.getByRole('button', { name: welfareActionName }));
    await rendered.user.click(screen.getByRole('button', { name: actionName }));
    expect(screen.getByRole('button', { name: welfareActionName })).toBeDisabled();
    expect(screen.getByRole('button', { name: actionName })).toBeDisabled();

    snapshot = {
      ...snapshot,
      welfare: { ...snapshot.welfare, siteDay: '2026-09-01', poolBalance: '9' },
      thursday: {
        ...thursday,
        current: thursday.current
          ? {
              ...thursday.current,
              periodId: 'thu_abcdefghijklmnopqrstuB',
              revision: '8',
            }
          : null,
      },
    };
    rendered.rerender(<ActivitiesPage />);
    expect(screen.getByRole('button', { name: welfareActionName })).toBeDisabled();
    expect(screen.getByRole('button', { name: actionName })).toBeDisabled();
    expect(claimMutation.mutateAsync).toHaveBeenCalledTimes(1);
    expect(contributionMutation.mutateAsync).toHaveBeenCalledTimes(1);

    claimMutation.reconcileGeneration = 1;
    contributionMutation.reconcileGeneration = 1;
    rendered.rerender(<ActivitiesPage />);
    expect(screen.getByRole('button', { name: welfareActionName })).toBeEnabled();
    expect(screen.getByRole('button', { name: actionName })).toBeEnabled();
    expect(screen.getAllByText(activityCopy.mutationReconciled)).toHaveLength(2);
  });

  it.each(['en', 'zh'] as const)(
    'explains exhausted contributions without sending a new action in %s',
    async (locale) => {
      const view = await renderWithProviders(
        <ThursdayCard
          account="7"
          thursday={{ ...thursday, current: { ...thursday.current!, myCount: '3' } }}
          masterAvailable
        />,
        { station: 'user', role: 'user', locale },
      );
      const button = screen.getByRole('button', {
        name: locale === 'zh' ? '本期次数已用完' : 'No entries left this round',
      });
      expect(button).toBeDisabled();
      await view.user.click(button);
      expect(contributionMutation.mutateAsync).not.toHaveBeenCalled();
    },
  );

  it('disables a zero welfare award without consuming an intent', async () => {
    await renderWithProviders(<WelfareCard account="7" welfare={welfare} masterAvailable />, {
      station: 'user',
      role: 'user',
    });
    expect(screen.getByRole('button', { name: activityCopy.welfare.claim })).toBeDisabled();
    expect(
      screen.getByText(activityCopy.welfare.availableAmount).nextElementSibling,
    ).toHaveTextContent(/^0 credits$/);
    expect(claimMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it('does not describe a raced zero-award response as a consumed claim', async () => {
    claimMutation = {
      ...mutationResult(),
      data: {
        asset: 'game',
        poolAsset: 'general',
        gameBalance: '1',
        awarded: '0',
        balance: '1',
        poolBalance: '0.009',
        siteDay: '2026-08-31',
      },
    };
    vi.mocked(economyQueries.useClaimWelfare).mockReturnValue(claimMutation as never);
    await renderWithProviders(<WelfareCard account="7" welfare={welfare} masterAvailable />, {
      station: 'user',
      role: 'user',
    });
    expect(screen.getAllByText(activityCopy.welfare.zeroAward)).toHaveLength(2);
    expect(screen.queryByText(activityCopy.welfare.claimedAmount)).toBeNull();
  });

  it('renders literature Markdown with inert HTML, exposes one fixed action, and hides internal ids', async () => {
    const rendered = await renderWithProviders(
      <ThursdayCard account="7" thursday={thursday} masterAvailable />,
      { station: 'user', role: 'user' },
    );
    expect(screen.getByText('not markdown', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText('<img src=x onerror=alert(1)>', { exact: false })).toBeInTheDocument();
    expect(rendered.container.querySelector('img')).toBeNull();
    expect(rendered.container.querySelector('input')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(rendered.container.textContent).toContain('50.001');
    expect(rendered.container.textContent).toContain('12,345,678,901,234,567,890.123');
    expect(rendered.container.textContent).not.toContain(thursday.current?.periodId ?? 'period-id');
    expect(rendered.container.textContent).not.toMatch(
      /_milli|participant|source_events|raw_secret/i,
    );
  });

  it.each([false, true])(
    'shows next-period details without changing contribution authority (current=%s)',
    async (withCurrent) => {
      const next = {
        periodId: 'thu_abcdefghijklmnopqrstuQ',
        opensAt: thursday.serverNow + 604_800,
        closesAt: thursday.serverNow + 691_200,
        literature: 'Next week\n\n**New event**',
        entry: '25',
        perUserLimit: 2,
        poolBalance: '80',
      };
      const view = await renderWithProviders(
        <ThursdayCard
          account="7"
          thursday={{
            ...thursday,
            state: withCurrent ? 'open' : 'not_open',
            current: withCurrent ? thursday.current : null,
            next,
          }}
          masterAvailable
        />,
        { station: 'user', role: 'user' },
      );
      expect(
        screen.getByRole('heading', { name: activityCopy.thursday.nextPreview }),
      ).toBeInTheDocument();
      expect(screen.getByText('New event', { selector: 'strong' })).toBeInTheDocument();
      const button = screen.getByRole('button', { name: activityCopy.thursday.contributeOnce });
      if (withCurrent) {
        const headings = screen.getAllByRole('heading', { level: 3 });
        expect(headings.map((heading) => heading.textContent)).toEqual([
          activityCopy.thursday.currentPeriod,
          activityCopy.thursday.nextPreview,
        ]);
        await view.user.click(button);
        expect(contributionMutation.mutateAsync).toHaveBeenCalledWith({
          periodId: thursday.current!.periodId,
          expectedRevision: thursday.current!.revision,
        });
      } else {
        expect(button).toBeDisabled();
        expect(contributionMutation.mutateAsync).not.toHaveBeenCalled();
      }
    },
  );

  it('keeps Thursday locked across changed values and unlocks after a same-value successful GET', async () => {
    const unknown = new ApiError('network_error', 'response lost', 0);
    contributionMutation = {
      ...mutationResult(),
      error: unknown,
      reconcileError: new ApiError('network_error', 'refresh failed', 0),
      mutateAsync: vi.fn(() => Promise.reject(unknown)),
    };
    vi.mocked(economyQueries.useContributeThursday).mockReturnValue(contributionMutation as never);
    const rendered = await renderWithProviders(
      <ThursdayCard account="7" thursday={thursday} masterAvailable />,
      { station: 'user', role: 'user' },
    );
    const button = screen.getByRole('button');
    await rendered.user.click(button);
    expect(button).toBeDisabled();
    await rendered.user.click(button);
    expect(contributionMutation.mutateAsync).toHaveBeenCalledTimes(1);
    rendered.rerender(
      <ThursdayCard
        account="7"
        thursday={{
          ...thursday,
          current: thursday.current
            ? {
                ...thursday.current,
                revision: '8',
                poolBalance: '12345678901234567840.122',
              }
            : null,
        }}
        masterAvailable
      />,
    );
    expect(
      screen.getByRole('button', { name: activityCopy.thursday.contributeOnce }),
    ).toBeDisabled();
    await rendered.user.click(screen.getByRole('button', { name: /retry/i }));
    expect(contributionMutation.retryReconcile).toHaveBeenCalledTimes(1);
    expect(contributionMutation.mutateAsync).toHaveBeenCalledTimes(1);
    contributionMutation.reconcileGeneration = 1;
    contributionMutation.reconcileError = null;
    rendered.rerender(<ThursdayCard account="7" thursday={thursday} masterAvailable />);
    expect(
      screen.getByRole('button', { name: activityCopy.thursday.contributeOnce }),
    ).toBeEnabled();
    expect(screen.getByText(activityCopy.mutationReconciled)).toBeInTheDocument();
    await rendered.user.click(
      screen.getByRole('button', { name: activityCopy.thursday.contributeOnce }),
    );
    expect(contributionMutation.mutateAsync).toHaveBeenCalledTimes(2);
  });

  it('keeps welfare locked across changed values and unlocks after a same-value successful GET', async () => {
    const unknown = new ApiError('network_error', 'response lost', 0);
    claimMutation = {
      ...mutationResult(),
      error: unknown,
      reconcileError: new ApiError('network_error', 'refresh failed', 0),
      mutateAsync: vi.fn(() => Promise.reject(unknown)),
    };
    vi.mocked(economyQueries.useClaimWelfare).mockReturnValue(claimMutation as never);
    const available = {
      ...welfare,
      state: 'available' as const,
      poolBalance: '10',
    };
    const rendered = await renderWithProviders(
      <WelfareCard account="7" welfare={available} masterAvailable />,
      { station: 'user', role: 'user' },
    );
    await rendered.user.click(screen.getByRole('button'));
    expect(screen.getByRole('button', { name: activityCopy.welfare.claim })).toBeDisabled();
    rendered.rerender(
      <WelfareCard account="7" welfare={{ ...available, poolBalance: '9' }} masterAvailable />,
    );
    expect(screen.getByRole('button', { name: activityCopy.welfare.claim })).toBeDisabled();
    rendered.rerender(
      <WelfareCard
        account="7"
        welfare={{ ...available, siteDay: '2026-09-01', poolBalance: '9' }}
        masterAvailable
      />,
    );
    expect(screen.getByRole('button', { name: activityCopy.welfare.claim })).toBeDisabled();
    await rendered.user.click(screen.getByRole('button', { name: /retry/i }));
    expect(claimMutation.retryReconcile).toHaveBeenCalledTimes(1);
    expect(claimMutation.mutateAsync).toHaveBeenCalledTimes(1);
    claimMutation.reconcileGeneration = 1;
    claimMutation.reconcileError = null;
    rendered.rerender(<WelfareCard account="7" welfare={available} masterAvailable />);
    expect(screen.getByRole('button', { name: activityCopy.welfare.claim })).toBeEnabled();
    expect(screen.getByText(activityCopy.mutationReconciled)).toBeInTheDocument();
    await rendered.user.click(screen.getByRole('button', { name: activityCopy.welfare.claim }));
    expect(claimMutation.mutateAsync).toHaveBeenCalledTimes(2);
  });

  it('shows a settled result only until the next period becomes open', async () => {
    const lastResult = {
      periodId: 'thu_abcdefghijklmnopqrstuQ',
      myCount: '2',
      myContributed: '100.002',
      payout: '125.003',
      unpaidReason: null,
    } as const;
    const rendered = await renderWithProviders(
      <ThursdayCard
        account="7"
        thursday={{ ...thursday, state: 'ended', current: null, lastResult }}
        masterAvailable
      />,
      { station: 'user', role: 'user' },
    );
    expect(screen.getByText(activityCopy.thursday.lastResultTitle)).toBeInTheDocument();
    rendered.rerender(
      <ThursdayCard
        account="7"
        thursday={{
          ...thursday,
          state: 'settling',
          serverNow: thursday.current?.closesAt ?? thursday.serverNow,
          lastResult,
        }}
        masterAvailable
      />,
    );
    expect(screen.queryByText(activityCopy.thursday.lastResultTitle)).toBeNull();
    rendered.rerender(
      <ThursdayCard
        account="7"
        thursday={{ ...thursday, state: 'open', lastResult }}
        masterAvailable
      />,
    );
    expect(screen.queryByText(activityCopy.thursday.lastResultTitle)).toBeNull();
  });
});
