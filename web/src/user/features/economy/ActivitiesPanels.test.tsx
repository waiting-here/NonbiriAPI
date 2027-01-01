import { act, fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@shared/query/http';
import { DisplayTimeContext } from '@shared/components/timeContextValue';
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
    unknown: false,
    snapshotFailed: false,
    retryable: false,
    decision: null as 'retry' | 'changed' | 'expired' | null,
    input: undefined as string | { periodId: string; expectedRevision: string } | undefined,
    reconcileError: null as unknown,
    isReconciling: false,
    retryReconcile: vi.fn(async () => undefined),
    retry: vi.fn(async () => undefined),
    mutateAsync: vi.fn(async () => undefined),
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

  it('explains a paused activity read without inviting a retry on either stale card', async () => {
    const refresh = { paused: true, pending: false, retry: vi.fn() };
    const cards = () => (
      <>
        <WelfareCard
          account="7"
          welfare={{ ...welfare, state: 'available', poolBalance: '10' }}
          masterAvailable
          refresh={refresh}
        />
        <ThursdayCard account="7" thursday={thursday} masterAvailable refresh={refresh} />
      </>
    );
    const view = await renderWithProviders(cards(), {
      station: 'user',
      role: 'user',
      locale: 'en',
    });
    expect(screen.getAllByText(activityCopy.readFailure.paused)).toHaveLength(2);
    expect(screen.queryByText(activityCopy.snapshotFailed)).not.toBeInTheDocument();
    const reads = screen.getAllByRole('button', { name: activityCopy.refreshActivity });
    expect(reads).toHaveLength(2);
    for (const read of reads) {
      expect(read).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(read);
    }
    expect(refresh.retry).not.toHaveBeenCalled();
    refresh.paused = false;
    view.rerender(cards());
    expect(screen.getAllByText(activityCopy.snapshotFailed)).toHaveLength(2);
    await view.user.click(screen.getAllByRole('button', { name: activityCopy.refreshActivity })[0]);
    expect(refresh.retry).toHaveBeenCalledTimes(1);
    expect(claimMutation.mutateAsync).not.toHaveBeenCalled();
    expect(contributionMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it('keeps the receipt check distinct from a paused scheduled read', async () => {
    contributionMutation.unknown = true;
    contributionMutation.input = { periodId: thursday.current!.periodId, expectedRevision: '7' };
    const refresh = { paused: true, pending: false, retry: vi.fn() };
    const view = await renderWithProviders(
      <ThursdayCard account="7" thursday={thursday} masterAvailable refresh={refresh} />,
      { station: 'user', role: 'user', locale: 'en' },
    );
    const check = screen.getByRole('button', { name: activityCopy.checkAttempt });
    expect(
      screen.queryByRole('button', { name: activityCopy.refreshActivity }),
    ).not.toBeInTheDocument();
    await view.user.click(check);
    expect(contributionMutation.retryReconcile).toHaveBeenCalledTimes(1);
    expect(contributionMutation.mutateAsync).not.toHaveBeenCalled();
    expect(refresh.retry).not.toHaveBeenCalled();
  });

  it('keeps actual page locks mounted across ordinary SSE day and period replacement', async () => {
    claimMutation.input = welfare.siteDay;
    contributionMutation.input = { periodId: thursday.current!.periodId, expectedRevision: '7' };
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
    const actionName = 'Enter again · 50.001 general credits';
    const welfareActionName = activityCopy.welfare.claim;
    await rendered.user.click(screen.getByRole('button', { name: welfareActionName }));
    await rendered.user.click(screen.getByRole('button', { name: actionName }));
    expect(claimMutation.mutateAsync).toHaveBeenCalledWith(welfare.siteDay);
    claimMutation.unknown = true;
    contributionMutation.unknown = true;
    claimMutation.retryable = true;
    contributionMutation.retryable = true;
    rendered.rerender(<ActivitiesPage />);
    expect(screen.queryByRole('button', { name: welfareActionName })).toBeNull();
    expect(screen.queryByRole('button', { name: actionName })).toBeNull();
    expect(screen.getAllByRole('button', { name: activityCopy.checkAttempt })).toHaveLength(2);
    expect(screen.getByRole('button', { name: activityCopy.welfare.retry })).toBeEnabled();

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
    expect(screen.getAllByRole('button', { name: activityCopy.checkAttempt })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: activityCopy.welfare.retry })).toBeNull();
    expect(screen.queryByRole('button', { name: /Retry this entry/ })).toBeNull();
    expect(screen.queryByRole('button', { name: welfareActionName })).toBeNull();
    expect(screen.queryByRole('button', { name: actionName })).toBeNull();
    expect(claimMutation.mutateAsync).toHaveBeenCalledTimes(1);
    expect(contributionMutation.mutateAsync).toHaveBeenCalledTimes(1);

    for (const op of [claimMutation, contributionMutation]) {
      op.unknown = false;
      op.retryable = false;
      op.decision = 'changed';
    }
    rendered.rerender(<ActivitiesPage />);
    expect(screen.getByRole('button', { name: welfareActionName })).toBeEnabled();
    expect(screen.getByRole('button', { name: actionName })).toBeEnabled();
    expect(screen.getAllByText(activityCopy.attemptChanged)).toHaveLength(2);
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

  it.each([
    ['zh', false, '今日未领取'],
    ['zh', true, '今日已领取'],
    ['en', false, 'Not claimed today'],
    ['en', true, 'Claimed today'],
  ] as const)(
    'states the daily claim status directly in %s (claimed: %s)',
    async (locale, claimedToday, message) => {
      const view = await renderWithProviders(
        <WelfareCard
          account="7"
          welfare={{ ...welfare, claimedToday, state: claimedToday ? 'claimed' : 'empty' }}
          masterAvailable
        />,
        { station: 'user', role: 'user', locale },
      );
      await view.user.click(screen.getByText(locale === 'zh' ? '规则' : 'Rules'));
      expect(screen.getByText(message, { selector: 'p' })).toBeVisible();
      expect(claimMutation.mutateAsync).not.toHaveBeenCalled();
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
    expect(
      screen.getByText(
        'This request awarded 0 credits on 2026-08-31. It did not use that day’s claim.',
      ),
    ).toBeVisible();
    expect(screen.queryByText(activityCopy.welfare.zeroAward)).toBeNull();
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
      if (withCurrent) {
        expect(screen.getByText('New event', { selector: 'strong' })).not.toBeVisible();
        await view.user.click(screen.getByText(activityCopy.thursday.nextPreview));
      } else {
        expect(
          screen.getByRole('heading', { name: activityCopy.thursday.nextPreview }),
        ).toBeVisible();
      }
      expect(screen.getByText('New event', { selector: 'strong' })).toBeVisible();
      if (withCurrent) {
        const button = screen.getByRole('button', { name: 'Enter again · 50.001 general credits' });
        expect(
          screen.getByRole('heading', { name: activityCopy.thursday.currentPeriod }),
        ).toBeVisible();
        await view.user.click(button);
        expect(contributionMutation.mutateAsync).toHaveBeenCalledWith({
          periodId: thursday.current!.periodId,
          expectedRevision: thursday.current!.revision,
        });
      } else {
        expect(screen.queryByRole('button')).toBeNull();
        expect(contributionMutation.mutateAsync).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ['1', '1 general credit'],
    ['1200.005', '1,200.005 general credits'],
  ])('shows the exact price for the first entry (%s)', async (entry, cost) => {
    const current = { ...thursday.current!, entry, myCount: '0', myContributed: '0' };
    await renderWithProviders(
      <ThursdayCard account="7" thursday={{ ...thursday, current }} masterAvailable />,
      { station: 'user', role: 'user' },
    );
    expect(screen.getByRole('button', { name: 'Enter for ' + cost })).toBeEnabled();
  });

  it('requires a receipt check before offering a retry after the contribution response is lost', async () => {
    const card = (revision = '7') => (
      <ThursdayCard
        account="7"
        thursday={{ ...thursday, current: { ...thursday.current!, revision } }}
        masterAvailable
      />
    );
    const view = await renderWithProviders(card(), { station: 'user', role: 'user' });
    await view.user.click(screen.getByRole('button'));
    contributionMutation.input = { periodId: thursday.current!.periodId, expectedRevision: '7' };
    contributionMutation.unknown = true;
    contributionMutation.reconcileError = new ApiError('network_error', 'lookup failed', 0);
    view.rerender(card('8'));
    const check = screen.getByRole('button', { name: activityCopy.checkAttempt });
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await view.user.click(check);
    expect(contributionMutation.retryReconcile).toHaveBeenCalledTimes(1);
    expect(contributionMutation.mutateAsync).toHaveBeenCalledTimes(1);
    contributionMutation.reconcileError = null;
    contributionMutation.retryable = true;
    view.rerender(card());
    expect(screen.queryByRole('button', { name: /Enter again ·/ })).toBeNull();
    await view.user.click(
      screen.getByRole('button', { name: 'Retry this entry · 50.001 general credits' }),
    );
    expect(contributionMutation.retry).toHaveBeenCalledTimes(1);
    expect(contributionMutation.mutateAsync).toHaveBeenCalledTimes(1);
  });

  it('separates a confirmed claim from the failed refresh without enabling another claim', async () => {
    const available = { ...welfare, state: 'available' as const, poolBalance: '10' };
    const card = (siteDay = welfare.siteDay) => (
      <WelfareCard account="7" welfare={{ ...available, siteDay }} masterAvailable />
    );
    const view = await renderWithProviders(card(), { station: 'user', role: 'user' });
    await view.user.click(screen.getByRole('button'));
    claimMutation.data = {
      asset: 'game',
      poolAsset: 'general',
      gameBalance: '1',
      awarded: '1',
      balance: '1',
      poolBalance: '9',
      siteDay: welfare.siteDay,
    };
    claimMutation.reconcileError = new ApiError('network_error', 'refresh failed', 0);
    claimMutation.snapshotFailed = true;
    view.rerender(card());
    expect(screen.getByText(activityCopy.snapshotFailed)).toBeVisible();
    expect(screen.getByText(activityCopy.stale)).toBeVisible();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await view.user.click(screen.getByRole('button', { name: activityCopy.refreshActivity }));
    expect(claimMutation.retryReconcile).toHaveBeenCalledTimes(1);
    expect(claimMutation.mutateAsync).toHaveBeenCalledTimes(1);
    claimMutation.snapshotFailed = false;
    claimMutation.reconcileError = null;
    view.rerender(card());
    expect(screen.getByRole('button', { name: activityCopy.welfare.claim })).toBeDisabled();
    view.rerender(card('2026-09-01'));
    expect(screen.getByText('2026-09-01', { selector: 'time' })).toBeVisible();
    expect(screen.getByText(/2026-08-31 · Received/)).toHaveTextContent(
      '2026-08-31 · Received 1 game credit',
    );
    await view.user.click(screen.getByRole('button', { name: activityCopy.welfare.claim }));
    expect(claimMutation.mutateAsync).toHaveBeenLastCalledWith('2026-09-01');
  });

  it('asks for a refresh before showing the latest figures after a conflict', async () => {
    const card = () => <ThursdayCard account="7" thursday={thursday} masterAvailable />;
    contributionMutation.error = new ApiError('conflict', 'Rejected', 409);
    contributionMutation.snapshotFailed = true;
    contributionMutation.reconcileError = new ApiError('network_error', 'Offline', 0);
    const view = await renderWithProviders(card(), { station: 'user', role: 'user' });
    expect(screen.getByRole('alert')).toHaveTextContent(activityCopy.mutationConflictStale);
    await view.user.click(screen.getByRole('button', { name: activityCopy.refreshActivity }));
    expect(contributionMutation.retryReconcile).toHaveBeenCalledTimes(1);
    expect(contributionMutation.mutateAsync).not.toHaveBeenCalled();

    contributionMutation.snapshotFailed = false;
    contributionMutation.reconcileError = null;
    view.rerender(card());
    expect(screen.getByRole('alert')).toHaveTextContent(activityCopy.mutationConflictRefreshed);
    expect(screen.getByRole('button', { name: /Enter again/ })).toBeEnabled();
    expect(contributionMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it.each(['thursday', 'welfare'] as const)(
    'keeps keyboard focus off the %s submit button after a read-only refresh',
    async (slot) => {
      const retry = vi.fn();
      const card = (pending?: boolean) => {
        const refresh = pending === undefined ? undefined : { pending, paused: false, retry };
        return slot === 'thursday' ? (
          <ThursdayCard account="7" thursday={thursday} masterAvailable refresh={refresh} />
        ) : (
          <WelfareCard
            account="7"
            welfare={{ ...welfare, state: 'available', poolBalance: '50' }}
            masterAvailable
            refresh={refresh}
          />
        );
      };
      const view = await renderWithProviders(card(false), { station: 'user', role: 'user' });
      const button = screen.getByRole('button', { name: activityCopy.refreshActivity });
      button.focus();
      await view.user.keyboard('{Enter}');
      expect(retry).toHaveBeenCalledTimes(1);
      vi.useFakeTimers();
      try {
        view.rerender(card(true));
        expect(button).toHaveFocus();
        view.rerender(card());
        // A second key press can arrive before scroll and focus feedback.
        expect(button).not.toBeInTheDocument();
        const name = slot === 'thursday' ? /50\.001/ : activityCopy.welfare.claim;
        expect(screen.getByRole('button', { name })).toBeEnabled();
        await act(() => vi.advanceTimersByTimeAsync(80));
        expect(screen.getByRole('heading', { name: activityCopy[slot].title })).toHaveFocus();
      } finally {
        vi.useRealTimers();
      }
      await view.user.keyboard('{Enter}');
      expect(claimMutation.mutateAsync).not.toHaveBeenCalled();
      expect(contributionMutation.mutateAsync).not.toHaveBeenCalled();
    },
  );

  it('does not turn a held Enter key into a second Thursday entry', async () => {
    await renderWithProviders(<ThursdayCard account="7" thursday={thursday} masterAvailable />, {
      station: 'user',
      role: 'user',
    });
    const button = screen.getByRole('button');
    expect(fireEvent.keyDown(button, { key: 'Enter', repeat: false })).toBe(true);
    expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(button, { key: 'Tab', repeat: true })).toBe(true);
  });

  it('keeps a pending resize correction through a live Thursday update', async () => {
    const card = (revision: string) => (
      <ThursdayCard
        account="7"
        thursday={{ ...thursday, current: { ...thursday.current!, revision } }}
        masterAvailable
      />
    );
    const view = await renderWithProviders(card('7'), { station: 'user', role: 'user' });
    await view.user.click(screen.getByRole('button'));
    contributionMutation.error = new ApiError('insufficient_credits', 'Denied', 403);
    vi.useFakeTimers();
    try {
      view.rerender(card('7'));
      await act(() => vi.advanceTimersByTimeAsync(80));
      const notice = screen.getByRole('alert');
      expect(notice).toHaveFocus();
      const group = notice.parentElement!;
      const scroll = vi.fn();
      group.scrollIntoView = scroll;
      vi.spyOn(group, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(0, window.innerHeight + 100, 200, 120),
      );
      fireEvent(window, new Event('resize'));
      view.rerender(card('8'));
      await act(() => vi.advanceTimersByTimeAsync(80));
      expect(scroll).toHaveBeenCalledTimes(1);
      fireEvent.wheel(notice);
      fireEvent(window, new Event('resize'));
      view.rerender(card('9'));
      await act(() => vi.advanceTimersByTimeAsync(80));
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(contributionMutation.mutateAsync).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the local UTC offset at each activity boundary, including a repeated hour', async () => {
    const opensAt = Date.parse('2026-11-01T05:30:00Z') / 1000;
    const closesAt = opensAt + 3600;
    const card = (browserZone: string | null) => (
      <DisplayTimeContext.Provider value={{ mode: 'browser', offset_minutes: null, browserZone }}>
        <ThursdayCard
          account="7"
          masterAvailable
          thursday={{
            ...thursday,
            serverNow: opensAt - 90,
            current: null,
            state: 'not_open',
            next: { ...thursday.current!, opensAt, closesAt },
          }}
        />
      </DisplayTimeContext.Provider>
    );
    const view = await renderWithProviders(card('America/New_York'), {
      station: 'user',
      role: 'user',
    });
    const dates = () =>
      Array.from(view.container.querySelectorAll('.economy-thursday-preview time'));
    const offsets = () => dates().map((el) => el.querySelector('bdi')?.textContent);
    expect(offsets()).toEqual(['UTC-04:00', 'UTC-05:00']);
    expect(dates().map((el) => el.getAttribute('datetime'))).toEqual([
      '2026-11-01T05:30:00.000Z',
      '2026-11-01T06:30:00.000Z',
    ]);
    expect(dates()[0].firstChild?.textContent).toBe(dates()[1].firstChild?.textContent);
    view.rerender(card('Asia/Kathmandu'));
    expect(offsets()).toEqual(['UTC+05:45', 'UTC+05:45']);
    view.rerender(card('Asia/Shanghai'));
    expect(offsets()).toEqual(['UTC+08:00', 'UTC+08:00']);
    const parts = vi
      .spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
      .mockImplementation(() => {
        throw new RangeError('No offset information');
      });
    try {
      view.rerender(card('Asia/Kathmandu'));
      expect(dates().map((el) => el.textContent)).toEqual([
        '2026-11-01 05:30 UTC',
        '2026-11-01 06:30 UTC',
      ]);
    } finally {
      parts.mockRestore();
    }
    for (const zone of [null, 'Invalid/Zone']) {
      view.rerender(card(zone));
      expect(dates().map((el) => el.textContent)).toEqual([
        '2026-11-01 05:30 UTC',
        '2026-11-01 06:30 UTC',
      ]);
    }
    expect(contributionMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it('keeps the live countdown on server time when the device clock changes', async () => {
    vi.useFakeTimers();
    try {
      const now = Date.now();
      const view = await renderWithProviders(
        <ThursdayCard
          account="7"
          masterAvailable
          thursday={{
            ...thursday,
            current: { ...thursday.current!, closesAt: thursday.serverNow + 90 },
          }}
        />,
        { station: 'user', role: 'user' },
      );
      const clock = view.container.querySelector('.economy-countdown strong');
      expect(clock).toHaveTextContent('00:01:30');
      const closesAt = view.container.querySelector('.economy-countdown time');
      expect(closesAt).toHaveAttribute(
        'datetime',
        new Date((thursday.serverNow + 90) * 1000).toISOString(),
      );
      expect(closesAt).toHaveTextContent(/UTC/);
      vi.setSystemTime(now + 3_600_000);
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(clock).toHaveTextContent('00:01:29');
      vi.setSystemTime(now - 3_600_000);
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(clock).toHaveTextContent('00:01:28');
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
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
    expect(screen.getByText(activityCopy.thursday.lastResultTitle)).toBeVisible();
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
