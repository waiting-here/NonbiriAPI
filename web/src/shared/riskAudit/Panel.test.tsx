import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { RiskAuditPanel } from './Panel';
import { ApiError } from '@shared/query/http';
import { useLocation, useNavigate } from 'react-router';

const api = vi.hoisted(() => ({
  recentTasks: vi.fn(),
  users: vi.fn(),
  clients: vi.fn(),
  ips: vi.fn(),
  taskResults: vi.fn(),
  createTask: vi.fn(),
  config: vi.fn(),
  numberedRules: vi.fn(),
  saveConfig: vi.fn(),
  saveRule: vi.fn(),
  deleteRule: vi.fn(),
  user: vi.fn(),
  numberedAccess: vi.fn(),
  accessSummary: vi.fn(),
}));
vi.mock('./api', async (load) => ({
  ...(await load<typeof import('./api')>()),
  riskAPI: () => api,
}));
const fullReview = {
  canRead: true,
  canManage: true,
  canReadLogs: true,
  canReadUsers: true,
  canReadAccess: true,
  rights: { allowed: true, permanent: true, maxSeconds: 315360000 },
};
const summary = {
  user_id: '9007199254740993',
  username: 'Cloud 9007',
  rpm_committed: 10,
  rpm_denied: 0,
  concurrency_denied: 0,
  peak: 2,
  occupancy_millis: 60000,
  complete_minutes: 1,
  incomplete_minutes: 2,
  high_rpm_minutes: 0,
  high_concurrency_minutes: 0,
  rpm_risk: false,
  concurrency_risk: false,
  risk_scope: 'total',
};
const scanID = 'scn_AAAAAAAAAAAAAAAAAAAAAA';
const scan = {
  id: scanID,
  kind: 'users',
  call_kind: 'total',
  signal: '',
  model: '',
  state: 'completed',
  scanned_candidates: '1',
  candidates: '1',
  matched: '1',
  from: 1,
  to: 2,
  filter_revision: 1,
  expires_at: 1800000000,
  rule_count: 0,
  coverage: 'complete',
  changed: false,
  truncated_reason: '',
};
const selectedScanRoute = '/abuse-audit?audit_users_scan=' + scanID;
function HistoryProbe() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <button type="button" onClick={() => navigate(-1)}>
        Browser back
      </button>
      <button type="button" onClick={() => navigate(1)}>
        Browser forward
      </button>
      <output data-testid="audit-location">{location.search}</output>
    </>
  );
}
it('shows a single Discord IP window with retained original accounts and bounded evidence links', async () => {
  const ipScan = {
    ...scan,
    kind: 'user_ips',
    coverage: 'partial',
    truncated_reason: 'identity_or_ip_unavailable',
    source_watermark: '4097',
    last_source_at: 1,
    last_source_id: '4096',
  };
  api.recentTasks.mockResolvedValue([ipScan]);
  api.taskResults.mockResolvedValue({
    scan: ipScan,
    items: [
      {
        discord_id: '123456789012345678',
        peak: 3,
        window_from: 1,
        window_to: 2,
        ips: ['203.0.113.1', '203.0.113.2', '203.0.113.3'],
        ips_truncated: false,
        accounts_truncated: true,
        accounts: [
          {
            user_id: '7',
            call_kind: 'self',
            requests: 4,
            dispatched: 3,
            rejected: 1,
            first_seen: 1,
            last_seen: 2,
          },
        ],
      },
    ],
    page: '1',
    page_size: 20,
    total_items: '1',
    total_pages: '1',
    coverage: 'partial',
  });
  const view = await renderWithProviders(
    <>
      <RiskAuditPanel {...fullReview} role="steward" scopeKey="6" />
      <HistoryProbe />
    </>,
    {
      station: 'user',
      role: 'level6',
      route: '/steward?audit_tab=user_ips&audit_user_ips_scan=' + scanID,
    },
  );
  expect(
    await screen.findByRole('heading', { name: 'Discord ID: 123456789012345678' }),
  ).toBeVisible();
  const link = screen.getByRole('link', { name: 'View original requests in this window' });
  const path = new URL(link.getAttribute('href')!, 'https://example.test');
  expect(path.pathname).toBe('/steward');
  expect(path.searchParams.get('tab')).toBe('logs');
  expect(path.searchParams.get('user_id')).toBe('7');
  expect(path.searchParams.get('from')).toBe('1');
  expect(path.searchParams.get('to')).toBe('3');
  expect(screen.getByText(/Some requests lack original identity/)).toBeVisible();
  expect(screen.getByText(/IP or account details are truncated here/)).toBeVisible();
  expect(api.user).not.toHaveBeenCalled();
  await view.user.selectOptions(screen.getByLabelText('Time range'), '168');
  expect(screen.getByTestId('audit-location')).toHaveTextContent('audit_user_ips_scan');
  expect(screen.getByRole('heading', { name: 'Discord ID: 123456789012345678' })).toBeVisible();
  await view.user.click(screen.getByRole('button', { name: 'Reset' }));
  expect(screen.getByTestId('audit-location')).not.toHaveTextContent('audit_user_ips_scan');
  expect(
    screen.queryByRole('heading', { name: 'Discord ID: 123456789012345678' }),
  ).not.toBeInTheDocument();
});

it('retries a missed scan response using the original filters and request token', async () => {
  api.createTask
    .mockRejectedValueOnce(new ApiError('network_error', 'Connection interrupted.', 0))
    .mockResolvedValueOnce(scan);
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    route: '/risk-audit',
  });
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'operator' } });
  await view.user.click(await screen.findByRole('button', { name: 'Start new scan' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Start new scan' })).toBeDisabled(),
  );
  const original = structuredClone(api.createTask.mock.calls[0][0]);
  await view.user.selectOptions(screen.getByLabelText('Time range'), '168');
  await view.user.click(await screen.findByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(2));
  expect(api.createTask.mock.calls[1][0]).toEqual(original);
});

it('does not navigate after an old scan response arrives for a replaced account', async () => {
  let finish!: (value: typeof scan) => void;
  api.createTask.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const view = await renderWithProviders(
    <>
      <RiskAuditPanel role="admin" scopeKey="operator" />
      <HistoryProbe />
    </>,
    { station: 'admin', role: 'admin', route: '/risk-audit' },
  );
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'operator' } });
  await view.user.click(await screen.findByRole('button', { name: 'Start new scan' }));
  await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(1));
  await act(async () => {
    view.queryClient.setQueryData(['admin', 'session'], {
      admin: { username: 'another-operator' },
    });
    finish(scan);
  });
  expect(api.createTask.mock.calls[0][1].aborted).toBe(true);
  expect(screen.getByTestId('audit-location')).toHaveTextContent('');
  expect(api.taskResults).not.toHaveBeenCalled();
});
beforeEach(() => {
  vi.resetAllMocks();
  api.users.mockResolvedValue({
    items: [],
    has_more: false,
    next: '',
    from: 1800000000,
    to: 1800086400,
    scanned: 1,
    coverage: 'observed_minutes',
  });
  api.recentTasks.mockResolvedValue([scan]);
  api.taskResults.mockResolvedValue({
    scan,
    items: [summary],
    page: '1',
    page_size: 20,
    total_items: '1',
    total_pages: '1',
    coverage: 'complete',
  });
  api.createTask.mockResolvedValue(scan);
  api.config.mockResolvedValue({
    threshold_percent: 80,
    consecutive_minutes: 5,
    shared_ip_hours: 24,
    shared_ip_users: 3,
    revision: 1,
    updated_at: 0,
  });
  api.numberedRules.mockResolvedValue({
    items: [],
    page: '1',
    page_size: 20,
    total_items: '0',
    total_pages: '1',
    revision: 'r1',
    changed: false,
  });
  api.user.mockImplementation(async (_id: string, filters: { model?: string }) => ({
    user_id: summary.user_id,
    summary,
    minutes: [],
    coverage: 'complete',
    requests: {
      items: [],
      next: '',
      has_more: false,
      from: 1790000000,
      to: 1790003600,
      coverage: 'complete',
      scanned: 0,
    },
    comparison: {
      model: filters.model ?? '',
      from: 1790000000,
      to: 1790003600,
      user: {
        samples: 0,
        dispatched: 0,
        rejected: 0,
        failed: 0,
        unknown_duration: 0,
        cancellations: [],
      },
      others: {
        samples: 0,
        dispatched: 0,
        rejected: 0,
        failed: 0,
        unknown_duration: 0,
        cancellations: [],
      },
      has_more: false,
      coverage: 'complete',
    },
    source_distribution: [],
  }));
});
it('resets the live page from the manager form even when the selected filters already match', async () => {
  const batch = {
    from: 1790000000,
    to: 1790086400,
    scanned: 100,
    coverage: 'observed_minutes',
    watermark: '9007199254740993',
    revision: '1',
  };
  const rows = Array.from({ length: 21 }, (_, i) => ({
    ...summary,
    user_id: String(i + 1),
    username: 'Case ' + (i + 1),
  }));
  api.recentTasks.mockResolvedValue([]);
  api.users.mockImplementation(async ({ after }: { after?: string }) =>
    after
      ? { ...batch, items: rows.slice(20), next: '', has_more: false }
      : { ...batch, items: rows.slice(0, 20), next: '200', has_more: true },
  );
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="admin" />, {
    station: 'admin',
    route: '/abuse-audit?audit_signal=any&audit_kind=total',
  });
  await view.user.click(await screen.findByRole('button', { name: 'Next page' }));
  expect(await screen.findByText('Case 21')).toBeVisible();
  expect(screen.queryByText('Case 1')).toBeNull();
  await view.user.click(screen.getByRole('button', { name: 'Reset' }));
  expect(await screen.findByText('Case 1')).toBeVisible();
  expect(screen.queryByText('Case 21')).toBeNull();
  expect(api.users.mock.calls.filter(([q]) => !q.after)).toHaveLength(2);
});

describe('Risk audit access and evidence presentation', () => {
  it.each(['admin', 'steward'] as const)(
    'shows independent access-summary and event refresh feedback for %s, including retry',
    async (role) => {
      const accessSummary = {
        authenticated_events: 1,
        anonymous_events: 0,
        model_list_events: 1,
        generation_requests: 1,
        model_generation_ratio: 1,
        coverage: { capture_started_at: 1799913600, dropped: 0, last_gap_at: null },
        paths: [],
      };
      const events = {
        items: [
          {
            id: 'aev_AAAAAAAAAAAAAAAAAAAAAA',
            user_id: '6',
            caller_key_generation: '3',
            path_kind: 'models',
            method: 'GET',
            http_status: 200,
            response_kind: 'api_json',
            source: { effective_ip: '192.0.2.72', ip_quality: 'direct_peer', quality: {} },
            occurred_at: 1799999999,
          },
        ],
        page: '1',
        page_size: 20,
        total_items: '1',
        total_pages: '1',
        watermark: '1',
        changed: false,
        from: 1799913600,
        to: 1800000000,
      };
      api.accessSummary.mockResolvedValue(accessSummary);
      api.numberedAccess.mockResolvedValue(events);
      const view = await renderWithProviders(
        <RiskAuditPanel {...fullReview} role={role} scopeKey="6" />,
        {
          station: role === 'admin' ? 'admin' : 'user',
          role: role === 'admin' ? 'admin' : 'level6',
          route:
            '/audit?audit_tab=access&audit_access_from=1799913600&audit_access_to=1800000000&audit_access_watermark=1&audit_access_total=1',
        },
      );
      const rowText = 'GET /v1/models · 200 · api_json';
      expect(await screen.findByText(rowText)).toBeVisible();
      await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
      let finishSummary!: (value: typeof accessSummary) => void;
      let failEvents!: (error: Error) => void;
      api.accessSummary.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishSummary = resolve;
          }),
      );
      api.numberedAccess.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            failEvents = reject;
          }),
      );
      act(() => {
        void view.queryClient.invalidateQueries({ queryKey: ['risk', role, '6'] });
      });
      await waitFor(() => expect(screen.getAllByText(/Updating results/)).toHaveLength(2));
      expect(screen.getByText(rowText)).toBeVisible();
      await act(async () => finishSummary(accessSummary));
      await waitFor(() => expect(screen.getAllByText(/Updating results/)).toHaveLength(1));
      await act(async () =>
        failEvents(new ApiError('service_unavailable', 'Query timed out', 503)),
      );
      expect(await screen.findByRole('alert')).toBeVisible();
      expect(screen.queryByText(/Updating results/)).toBeNull();
      let finishEvents!: (value: typeof events) => void;
      api.numberedAccess.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishEvents = resolve;
          }),
      );
      await view.user.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByText(/Updating results/)).toBeVisible();
      expect(screen.getByText(rowText)).toBeVisible();
      expect(screen.queryByRole('alert')).toBeNull();
      await act(async () => finishEvents(events));
      await waitFor(() => expect(screen.queryByText(/Updating results/)).toBeNull());
      expect(screen.getByText(rowText)).toBeVisible();
    },
  );

  it('submits pasted IP addresses as one alternative condition alongside other conditions', async () => {
    const view = await renderWithProviders(
      <RiskAuditPanel {...fullReview} role="steward" scopeKey="6" />,
      {
        station: 'user',
        role: 'level6',
      },
    );
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '6', username: 'Steward', level: 6, effective_level: 6 },
    });
    await view.user.click(screen.getByRole('tab', { name: 'Client rules' }));
    await view.user.click(await screen.findByRole('button', { name: 'New rule' }));
    await view.user.type(screen.getByLabelText('Rule name'), 'Example relay');
    await view.user.selectOptions(screen.getByLabelText('Field'), 'effective_ip');
    expect(screen.getByLabelText('Operator')).toHaveValue('ip_in');
    const addresses = screen.getByRole('textbox', { name: 'IP addresses' });
    await view.user.click(addresses);
    await view.user.paste('192.0.2.1, 192.0.2.2\n2001:db8::1，::ffff:192.0.2.1\n');
    await view.user.click(screen.getByRole('button', { name: 'Add AND condition' }));
    await view.user.type(screen.getByLabelText('Match value'), 'Example/');
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveRule).toHaveBeenCalledWith(
        expect.objectContaining({
          conditions: [
            {
              field: 'effective_ip',
              operator: 'ip_in',
              value: '',
              values: ['192.0.2.1', '192.0.2.2', '2001:db8::1', '::ffff:192.0.2.1'],
              case_sensitive: false,
            },
            { field: 'user_agent', operator: 'prefix', value: 'Example/', case_sensitive: false },
          ],
        }),
        undefined,
        expect.any(AbortSignal),
      ),
    );
  });

  it('retains all saved IP alternatives when reopening and editing a rule', async () => {
    const savedRules = {
      items: [
        {
          id: 'rsk_example',
          name: 'Example relay',
          status: 'suspected',
          enabled: true,
          revision: 2,
          conditions: [
            {
              field: 'effective_ip',
              operator: 'ip_in',
              value: '',
              values: ['192.0.2.1', '2001:db8::1'],
              case_sensitive: false,
            },
          ],
          evidence_note: '',
          evidence_url: '',
          auto_ban: null,
          updated_at: 1800000000,
          updated_by_role: 'admin',
        },
      ],
      page: '1',
      page_size: 20,
      total_items: '1',
      total_pages: '1',
      revision: 'r2',
      changed: false,
    };
    let completeRefresh!: (value: typeof savedRules) => void;
    const refreshedRules = new Promise<typeof savedRules>((resolve) => {
      completeRefresh = resolve;
    });
    api.numberedRules.mockResolvedValueOnce(savedRules).mockReturnValue(refreshedRules);
    const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
      station: 'admin',
      role: 'admin',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'operator' } });
    await view.user.click(screen.getByRole('tab', { name: 'Client rules' }));
    await waitFor(() =>
      expect(api.numberedRules).toHaveBeenCalledWith('1', 20, 'r2', expect.any(AbortSignal), {
        q: '',
        state: '',
      }),
    );
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    await act(async () => completeRefresh(savedRules));
    const condition = (await screen.findByText('192.0.2.1, 2001:db8::1')).closest('li');
    expect(condition).toHaveTextContent('Observed IP');
    expect(condition).toHaveTextContent('Matches any IP');
    await view.user.click(screen.getByRole('button', { name: 'Edit' }));
    const addresses = screen.getByRole('textbox', { name: 'IP addresses' });
    expect(addresses).toHaveValue('192.0.2.1\n2001:db8::1');
    await view.user.type(addresses, '\n192.0.2.3');
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveRule.mock.lastCall?.[0]).toMatchObject({
        revision: 2,
        conditions: [
          { operator: 'ip_in', value: '', values: ['192.0.2.1', '2001:db8::1', '192.0.2.3'] },
        ],
      }),
    );
  });

  it.each([
    ['Tavo', 'user_agent', 'prefix', 'Tavo/'],
    ['New API', 'openrouter_title', 'equals', 'New API'],
    ['One API', 'legacy_title', 'equals', 'One API'],
  ])(
    'populates the %s preset without saving or requiring a website',
    async (name, field, operator, value) => {
      const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
        station: 'admin',
        role: 'admin',
      });
      await view.user.click(screen.getByRole('tab', { name: 'Client rules' }));
      await view.user.click(await screen.findByRole('button', { name: 'New rule' }));
      await view.user.click(screen.getByRole('button', { name }));
      expect(screen.getByLabelText('Rule name')).toHaveValue(name);
      expect(screen.getByLabelText('Field')).toHaveValue(field);
      expect(screen.getByLabelText('Operator')).toHaveValue(operator);
      expect(screen.getByLabelText('Match value')).toHaveValue(value);
      expect(screen.getAllByLabelText('Field')).toHaveLength(1);
      expect(api.saveRule).not.toHaveBeenCalled();
    },
  );
  it('removes privileged evidence immediately after a revoked-session response', async () => {
    const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
      station: 'admin',
      role: 'admin',
      route: selectedScanRoute,
    });
    await screen.findByText(/User ID: 9007199254740993/);
    api.taskResults.mockRejectedValueOnce(new ApiError('forbidden', 'Session revoked.', 403));
    await view.user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => {
      expect(screen.queryByText(/User ID: 9007199254740993/)).not.toBeInTheDocument();
      expect(
        view.queryClient
          .getQueryCache()
          .getAll()
          .filter((q) => q.queryKey[0] === 'risk'),
      ).toHaveLength(0);
    });
  });
  it('keeps large user IDs exact and explains incomplete evidence', async () => {
    const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
      station: 'admin',
      role: 'admin',
      route: selectedScanRoute,
    });
    expect(await screen.findByText(/User ID: 9007199254740993/)).toBeVisible();
    await view.user.click(screen.getByText('Audit basis', { exact: true }));
    expect(screen.getByText(/cannot establish identity or prove misuse/)).toBeVisible();
    expect(screen.getByText('Used 1')).toBeVisible();
    expect(screen.getByText('Excluded 2')).toBeVisible();
  });
  it('exposes thresholds as read-only without a configuration grant', async () => {
    const view = await renderWithProviders(
      <RiskAuditPanel {...fullReview} role="steward" scopeKey="6" />,
      {
        station: 'user',
      },
    );
    await view.user.click(screen.getByRole('tab', { name: 'Thresholds' }));
    expect(
      await screen.findByText('Changing thresholds requires the audit threshold permission.'),
    ).toBeVisible();
    for (const input of screen.getAllByRole('spinbutton')) expect(input).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });
  it('does not fetch while scope is unavailable', async () => {
    await renderWithProviders(
      <RiskAuditPanel {...fullReview} role="steward" scopeKey="" enabled={false} />,
      {
        station: 'user',
      },
    );
    await waitFor(() => expect(api.recentTasks).not.toHaveBeenCalled());
  });
  it('allows bounded rule editing with all conditions visible', async () => {
    const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
      station: 'admin',
      role: 'admin',
    });
    await view.user.click(screen.getByRole('tab', { name: 'Client rules' }));
    await view.user.click(await screen.findByRole('button', { name: 'New rule' }));
    await view.user.type(screen.getByLabelText('Rule name'), 'Example app');
    await view.user.type(screen.getByLabelText('Match value'), 'ExampleApp/');
    for (let n = 1; n < 8; n++)
      await view.user.click(screen.getByRole('button', { name: 'Add AND condition' }));
    expect(screen.getByRole('button', { name: 'Add AND condition' })).toBeDisabled();
    expect(screen.getAllByLabelText('Match value')).toHaveLength(8);
  });
});

it.each(['admin', 'steward'] as const)(
  'separates new shared-IP thresholds from a selected frozen scan for %s',
  async (role) => {
    const frozen = { ...scan, kind: 'shared_ips', shared_ip_users: 3 };
    api.config.mockResolvedValue({
      threshold_percent: 80,
      consecutive_minutes: 5,
      shared_ip_hours: 24,
      shared_ip_users: 5,
      user_ip_window_hours: 24,
      user_ip_min_ips: 3,
      revision: 2,
      updated_at: 1,
    });
    api.recentTasks.mockResolvedValue([frozen]);
    api.taskResults.mockResolvedValue({
      scan: frozen,
      items: [],
      page: '1',
      page_size: 20,
      total_items: '0',
      total_pages: '1',
      coverage: 'complete',
    });
    const view = await renderWithProviders(
      <RiskAuditPanel {...fullReview} role={role} scopeKey="operator" />,
      {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'user',
        route: '/abuse-audit?audit_tab=ips&audit_ips_scan=' + scanID,
      },
    );
    expect(
      await screen.findByText(/New scans require at least 5 distinct Discord identities per IP\./),
    ).toBeVisible();
    expect(
      await screen.findByText(
        /Frozen conditions for this scan:.*At least 3 distinct Discord identities/,
      ),
    ).toBeVisible();
    expect(screen.getByText(/The default window is the last 24 hours/)).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(api.createTask).not.toHaveBeenCalled();
    const legacyScan = { ...frozen, shared_ip_users: undefined };
    api.taskResults.mockResolvedValue({
      scan: legacyScan,
      items: [],
      page: '1',
      page_size: 20,
      total_items: '0',
      total_pages: '1',
      coverage: 'complete',
    });
    await view.user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(
      await screen.findByText(
        /Frozen conditions for this scan:.*Identity threshold unavailable for this scan/,
      ),
    ).toBeVisible();
  },
);

it('uses server-relative quick ranges even when the browser clock is ahead', async () => {
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    route: selectedScanRoute,
  });
  await screen.findByText(/User ID: 9007199254740993/);
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'operator' } });
  await view.user.selectOptions(screen.getByLabelText('Time range'), '168');
  await view.user.click(screen.getByRole('button', { name: 'Start new scan' }));
  await waitFor(() =>
    expect(api.createTask.mock.lastCall?.[0]).toMatchObject({ lookback_hours: 168 }),
  );
  expect(api.createTask.mock.lastCall?.[0].to).toBeUndefined();
});
it('builds a two-condition website and title rule without silently saving it', async () => {
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
  });
  await view.user.click(screen.getByRole('tab', { name: 'Client rules' }));
  await view.user.click(await screen.findByRole('button', { name: 'New rule' }));
  await view.user.click(
    screen.getByRole('button', { name: 'Source website and application title' }),
  );
  expect(screen.getAllByLabelText('Field').map((x) => (x as HTMLSelectElement).value)).toEqual([
    'http_referer',
    'openrouter_title',
  ]);
  expect(screen.getAllByLabelText('Match value')).toHaveLength(2);
  expect(api.saveRule).not.toHaveBeenCalled();
});

it.each(['admin', 'steward'] as const)(
  'lets %s configure an exact ban duration with confirmation',
  async (role) => {
    const view = await renderWithProviders(
      <RiskAuditPanel {...fullReview} role={role} scopeKey={role} />,
      {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'level6',
      },
    );
    view.queryClient.setQueryData(
      role === 'admin' ? ['admin', 'session'] : ['user', 'session'],
      role === 'admin'
        ? { admin: { username: 'operator' } }
        : { user: { id: '6', username: 'Steward', level: 6, effective_level: 6 } },
    );
    await view.user.click(screen.getByRole('tab', { name: 'Client rules' }));
    await view.user.click(await screen.findByRole('button', { name: 'New rule' }));
    await view.user.click(screen.getByRole('button', { name: 'Tavo' }));
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Ban duration' }), 'days');
    await view.user.clear(screen.getByRole('spinbutton', { name: /Ban duration/ }));
    await view.user.type(screen.getByRole('spinbutton', { name: /Ban duration/ }), '3651');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Ban duration' }), 'hours');
    await view.user.clear(screen.getByRole('spinbutton', { name: /Ban duration/ }));
    await view.user.type(screen.getByRole('spinbutton', { name: /Ban duration/ }), '2');
    await view.user.click(screen.getByRole('checkbox', { name: 'Automatic ban enabled' }));
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    expect(api.saveRule).not.toHaveBeenCalled();
    const confirmation = await screen.findByRole('alertdialog');
    expect(confirmation).toHaveTextContent('Tavo');
    expect(confirmation).toHaveTextContent('2 Hours');
    await view.user.click(within(confirmation).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveRule).toHaveBeenCalledWith(
        expect.objectContaining({ auto_ban: { enabled: true, duration_seconds: 7200 } }),
        undefined,
        expect.any(AbortSignal),
      ),
    );
  },
);

it.each(['disable', 'unbind', 'delete'] as const)(
  'lets a steward %s an existing bound rule',
  async (operation) => {
    const savedRules = {
      items: [
        {
          id: 'rsk_AAAAAAAAAAAAAAAAAAAAAA',
          name: 'Bound rule',
          status: 'suspected',
          enabled: true,
          revision: 3,
          conditions: [
            { field: 'user_agent', operator: 'prefix', value: 'App/', case_sensitive: false },
          ],
          evidence_note: '',
          evidence_url: '',
          created_at: 1790000640,
          updated_at: 1790000640,
          created_by_role: 'admin',
          updated_by_role: 'admin',
          created_by_user_id: null,
          updated_by_user_id: null,
          auto_ban: { enabled: true, duration_seconds: null },
        },
      ],
      page: '1',
      page_size: 20,
      total_items: '1',
      total_pages: '1',
      revision: 'r2',
      changed: false,
    };
    let completeRefresh!: (value: typeof savedRules) => void;
    const refreshedRules = new Promise<typeof savedRules>((resolve) => {
      completeRefresh = resolve;
    });
    api.numberedRules.mockResolvedValueOnce(savedRules).mockReturnValue(refreshedRules);
    const view = await renderWithProviders(
      <RiskAuditPanel {...fullReview} role="steward" scopeKey="6" />,
      {
        station: 'user',
        role: 'level6',
      },
    );
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '6', username: 'Steward', level: 6, effective_level: 6 },
    });
    await view.user.click(screen.getByRole('tab', { name: 'Client rules' }));
    await waitFor(() =>
      expect(api.numberedRules).toHaveBeenCalledWith('1', 20, 'r2', expect.any(AbortSignal), {
        q: '',
        state: '',
      }),
    );
    await act(async () => completeRefresh(savedRules));
    const edit = await screen.findByRole('button', { name: 'Edit' });
    expect(edit).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
    if (operation === 'delete') {
      await view.user.click(screen.getByRole('button', { name: 'Delete' }));
      expect(api.deleteRule).not.toHaveBeenCalled();
      const removal = await screen.findByRole('alertdialog');
      await view.user.click(within(removal).getByRole('button', { name: 'Delete' }));
      await waitFor(() =>
        expect(api.deleteRule).toHaveBeenCalledWith(
          'rsk_AAAAAAAAAAAAAAAAAAAAAA',
          3,
          expect.any(AbortSignal),
        ),
      );
      return;
    }
    await view.user.click(edit);
    expect(screen.getByRole('combobox', { name: 'Ban duration' })).toHaveValue('permanent');
    if (operation === 'disable') {
      await view.user.click(screen.getByRole('checkbox', { name: 'Automatic ban enabled' }));
    } else {
      await view.user.selectOptions(screen.getByRole('combobox', { name: 'Ban duration' }), 'none');
    }
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.saveRule).toHaveBeenCalledWith(
        expect.objectContaining({
          auto_ban: operation === 'disable' ? { enabled: false, duration_seconds: null } : null,
        }),
        'rsk_AAAAAAAAAAAAAAAAAAAAAA',
        expect.any(AbortSignal),
      ),
    );
  },
);

it('restores a saved aggregate scan’s frozen signal, call kind and time across history navigation', async () => {
  const old = {
    ...scan,
    call_kind: 'charity',
    signal: 'rpm',
    model: '',
    from: 1790000000,
    to: 1790003600,
    filter_revision: 7,
  };
  api.recentTasks.mockResolvedValue([old]);
  api.taskResults.mockResolvedValue({
    scan: old,
    items: [summary],
    page: '1',
    page_size: 20,
    total_items: '1',
    total_pages: '1',
    coverage: 'complete',
  });
  const view = await renderWithProviders(
    <>
      <RiskAuditPanel role="admin" scopeKey="operator" />
      <HistoryProbe />
    </>,
    {
      station: 'admin',
      role: 'admin',
      locale: 'en',
      route: '/abuse-audit?audit_kind=self&audit_signal=concurrency&audit_model=current-model',
    },
  );
  await view.user.selectOptions(
    await screen.findByRole('combobox', { name: 'Recent scans' }),
    scanID,
  );
  expect(await screen.findByText(/Frozen conditions for this scan/)).toHaveTextContent('Charity');
  expect(screen.getByText(/Frozen conditions for this scan/)).toHaveTextContent('High RPM');
  expect(screen.getByText(/Frozen conditions for this scan/)).toHaveTextContent('09/21/2026');
  expect(screen.getByRole('combobox', { name: 'Call type' })).toHaveValue('charity');
  expect(screen.getByRole('combobox', { name: 'Risk filter' })).toHaveValue('rpm');
  const selected = new URLSearchParams(screen.getByTestId('audit-location').textContent ?? '');
  expect(selected.get('audit_from')).toBe('1790000000');
  expect(selected.get('audit_to')).toBe('1790003600');
  expect(selected.get('audit_model')).toBeNull();
  expect(selected.get('audit_users_scan')).toBe(scanID);
  await view.user.click(screen.getByRole('button', { name: 'Browser back' }));
  expect(screen.getByRole('combobox', { name: 'Call type' })).toHaveValue('self');
  expect(screen.getByRole('combobox', { name: 'Risk filter' })).toHaveValue('concurrency');
  expect(
    new URLSearchParams(screen.getByTestId('audit-location').textContent ?? '').get('audit_model'),
  ).toBe('current-model');
  await view.user.click(screen.getByRole('button', { name: 'Browser forward' }));
  expect(screen.getByRole('combobox', { name: 'Call type' })).toHaveValue('charity');
  expect(screen.getByRole('combobox', { name: 'Risk filter' })).toHaveValue('rpm');
  expect(
    new URLSearchParams(screen.getByTestId('audit-location').textContent ?? '').get('audit_model'),
  ).toBeNull();
  expect(await screen.findByText(/Frozen conditions for this scan/)).toHaveTextContent('High RPM');
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'operator' } });
  await view.user.click(screen.getByRole('button', { name: 'Start new scan' }));
  await waitFor(() =>
    expect(api.createTask.mock.lastCall?.[0]).toMatchObject({
      from: old.from,
      to: old.to,
      call_kind: 'charity',
      signal: 'rpm',
    }),
  );
  expect(api.createTask.mock.lastCall?.[0].model).toBeUndefined();
});

it('uses recorded per-minute signals even when the raw mean points the other way', async () => {
  const detail = await api.user(summary.user_id, {});
  const base = {
    epoch: 'a',
    call_kind: 'total',
    minute: 1790000040,
    rpm_committed: 7,
    rpm_limit: 10,
    rpm_pending: 0,
    occupancy_millis: 30000,
    peak: 5,
    concurrency_limit: 5,
    coverage: 0,
    streak_use: 'counted',
  };
  detail.minutes = [
    { ...base, signals: { rpm: false, concurrency: true } },
    {
      ...base,
      minute: base.minute + 60,
      rpm_committed: 10,
      occupancy_millis: 270000,
      signals: { rpm: true, concurrency: false },
    },
    { ...base, minute: base.minute + 120, rpm_pending: 1, streak_use: 'pending' },
    { ...base, minute: base.minute + 180, streak_use: 'new_status' },
  ];
  api.user.mockResolvedValue(detail);
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    locale: 'en',
    route: `/risk-audit?audit_user=${summary.user_id}`,
  });
  await view.user.click(await screen.findByText('Minute observations'));
  const table = within(screen.getByRole('table', { name: 'Minute observations' }));
  expect(table.getByText('High concurrency').closest('tr')).toHaveTextContent('0.500');
  expect(table.getByText('4.500').closest('tr')).toHaveTextContent('High RPM');
  expect(table.getByText('Pending 1').closest('tr')).toHaveTextContent('Unsettled calls');
  expect(table.getByText('Status unavailable')).toBeVisible();
});

function comparisonTitle(model: string) {
  return (_: string, element: Element | null) =>
    element?.tagName === 'STRONG' && element.textContent === 'Same-model comparison: ' + model;
}

it('shows the comparison sample and keeps absent dispatch evidence distinct from a refusal', async () => {
  const detail = await api.user(summary.user_id, { model: 'demo/one' });
  detail.requests.coverage = 'source_page';
  detail.requests.items = [
    {
      log_id: '9',
      user_id: summary.user_id,
      occurred_at: detail.requests.from,
      request_id: 'req_demo',
      call_kind: 'self',
      model: 'demo/one',
      outcome: 'failed',
      error_code: 'upstream',
      rejection_reason: '',
      dispatched: false,
      duration_millis: 0,
      response_started: null,
      source: { ip_quality: 'direct_peer', quality: {} },
      matches: [
        {
          rule_id: 'rule_1',
          name: 'Demo rule',
          revision: 3,
          status: 'suspected',
          fields: ['user_agent'],
          quality: 'self_reported',
        },
      ],
    },
  ];
  detail.comparison.coverage = 'first_100_other_logical_calls';
  Object.assign(detail.comparison.user, { samples: 1, rejected: 1, failed: 1 });
  Object.assign(detail.comparison.others, {
    samples: 3,
    dispatched: 3,
    cancellations: [
      { label: '[0,2)', count: 0 },
      { label: '[120,130)', count: 2 },
    ],
  });
  api.user.mockResolvedValue(detail);
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    locale: 'en',
    route: `/risk-audit?audit_user=${summary.user_id}`,
  });
  expect(await screen.findByText('No dispatch on record')).toBeVisible();
  expect(screen.getByText('Upstream returned an error')).toBeVisible();
  expect(screen.getByText('0 ms elapsed')).toBeVisible();
  expect(screen.getByText(/Client-supplied headers/)).toBeVisible();
  expect(screen.queryByText(/Rejected before dispatch/)).toBeNull();
  await view.user.click(screen.getByText(comparisonTitle('demo/one')));
  expect(screen.getByText(/up to 100 calls/)).toBeVisible();
  expect(screen.queryByText(/Partial coverage/)).toBeNull();
  expect(screen.getByText(/No cancellations in this sample/)).toBeVisible();
  expect(screen.getByText(/120 to under 130 s × 2/)).toBeVisible();
  expect(screen.queryByText(/Under 2 s/)).toBeNull();
  await view.user.click(screen.getByText('Source information'));
  expect(screen.getByText('upstream')).toBeVisible();
});

it('keeps an oversized client model visible without widening a read-only search', async () => {
  const tooLong = 'x'.repeat(512) + 'Z';
  const exact = '云'.repeat(170) + 'ab';
  api.clients.mockResolvedValue({
    items: [],
    has_more: false,
    next: '',
    from: 1790000000,
    to: 1790003600,
    scanned: 0,
    coverage: 'complete',
  });
  const view = await renderWithProviders(
    <>
      <RiskAuditPanel role="steward" scopeKey="5" canRead />
      <HistoryProbe />
    </>,
    {
      station: 'user',
      role: 'level5',
      locale: 'en',
      route: '/steward?tab=risk&audit_tab=clients&audit_model=' + tooLong,
    },
  );
  const model = screen.getByRole('textbox', { name: 'Model' });
  const search = within(model.closest('form')!).getByRole('button', { name: 'Search' });
  expect(model).toHaveValue(tooLong);
  expect(model).toHaveAccessibleDescription(/512 bytes/);
  expect(search).toBeDisabled();
  expect(api.clients).not.toHaveBeenCalled();
  await view.user.clear(model);
  await view.user.paste(exact);
  await view.user.click(search);
  await waitFor(() => expect(api.clients.mock.lastCall?.[0].model).toBe(exact));
  const matches = await screen.findByRole('group', { name: 'Matches' });
  expect(matches).toHaveTextContent(exact);
  await view.user.clear(model);
  await view.user.type(model, 'next-query');
  expect(matches).toHaveTextContent(exact);
  expect(matches).not.toHaveTextContent('next-query');
  const count = api.clients.mock.calls.length;
  await view.user.click(screen.getByRole('button', { name: 'Browser back' }));
  expect(model).toHaveValue(tooLong);
  expect(search).toBeDisabled();
  expect(api.clients).toHaveBeenCalledTimes(count);
  await view.user.click(within(model.closest('form')!).getByRole('button', { name: 'Reset' }));
  await waitFor(() => expect(api.clients.mock.calls.length).toBeGreaterThan(count));
  expect(api.clients.mock.lastCall?.[0].model).toBeUndefined();
  expect(model).toHaveValue('');
  expect(await screen.findByRole('group', { name: 'Matches' })).toHaveTextContent('Model Any');
});

it('lets reviewers correct a multi-byte detail link before reading the account', async () => {
  const tooLong = '云'.repeat(171);
  const view = await renderWithProviders(
    <>
      <RiskAuditPanel role="admin" scopeKey="operator" />
      <HistoryProbe />
    </>,
    {
      station: 'admin',
      role: 'admin',
      locale: 'en',
      route:
        '/abuse-audit?audit_user=' +
        summary.user_id +
        '&audit_user_model=' +
        encodeURIComponent(tooLong),
    },
  );
  const model = screen.getByRole('textbox', { name: 'Model' });
  expect(model).toHaveValue(tooLong);
  expect(model).toHaveAccessibleDescription(/512 bytes/);
  expect(
    screen.getByRole('button', { expanded: true, name: 'Filter time, call type and model' }),
  ).toBeInTheDocument();
  expect(api.user).not.toHaveBeenCalled();
  await view.user.clear(model);
  await view.user.paste('🔥'.repeat(128));
  await view.user.click(within(model.closest('form')!).getByRole('button', { name: 'Search' }));
  await screen.findByText('Minute observations');
  expect(api.user.mock.lastCall?.[1].model).toBe('🔥'.repeat(128));
  const count = api.user.mock.calls.length;
  await view.user.click(screen.getByRole('button', { name: 'Browser back' }));
  expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue(tooLong);
  expect(screen.queryByText('Minute observations')).toBeNull();
  expect(api.user).toHaveBeenCalledTimes(count);
});

it('restores the user model draft with the query on Back and Forward', async () => {
  const view = await renderWithProviders(
    <>
      <RiskAuditPanel role="admin" scopeKey="operator" />
      <HistoryProbe />
    </>,
    {
      station: 'admin',
      role: 'admin',
      locale: 'en',
      route: `/risk-audit?audit_user=${summary.user_id}&audit_user_from=1790000000&audit_user_to=1790003600&audit_user_model=A`,
    },
  );
  expect(await screen.findByText(comparisonTitle('A'))).toBeVisible();
  const model = screen.getByRole('textbox', { name: 'Model' });
  expect(model).toHaveValue('A');
  const search = within(model.closest('form')!);
  expect(search.getByLabelText('From')).toHaveAttribute('step', '1');
  expect(search.getByLabelText('To')).toHaveAttribute('step', '1');
  await view.user.clear(model);
  await view.user.type(model, 'B');
  await view.user.click(search.getByRole('button', { name: 'Search' }));
  expect(await screen.findByText(comparisonTitle('B'))).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue('B');
  await view.user.click(screen.getByRole('button', { name: 'Browser back' }));
  expect(await screen.findByText(comparisonTitle('A'))).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue('A');
  await view.user.click(screen.getByRole('button', { name: 'Browser forward' }));
  expect(await screen.findByText(comparisonTitle('B'))).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue('B');
  expect(api.user.mock.calls.map(([, filters]) => filters.model)).toContain('A');
  expect(api.user.mock.calls.map(([, filters]) => filters.model)).toContain('B');
  for (const [, filters] of api.user.mock.calls)
    expect(filters).toMatchObject({ from: 1790000000, to: 1790003600 });
});

it.each(['admin', 'steward'] as const)(
  'starts and displays IP evidence only for the preselected account for %s',
  async (role) => {
    const userID = '7';
    const target = { ...scan, kind: 'user_ips', user_id: userID };
    const unrelated = { ...scan, kind: 'user_ips', id: 'scn_BBBBBBBBBBBBBBBBBBBBBQ' };
    api.recentTasks.mockResolvedValue([target, unrelated]);
    api.createTask.mockResolvedValue(target);
    api.taskResults.mockResolvedValue({
      scan: target,
      items: [
        {
          ip: '203.0.113.7',
          users: 1,
          requests: 1200,
          first_seen: 1,
          last_seen: 2,
          associations_truncated: false,
          associations: [
            {
              user_id: userID,
              call_kind: 'self',
              requests: 1200,
              dispatched: 1199,
              rejected: 1,
              first_seen: 1,
              last_seen: 2,
            },
          ],
        },
      ],
      page: '1',
      page_size: 20,
      total_items: '1',
      total_pages: '1',
      coverage: 'complete',
    });
    const view = await renderWithProviders(
      <RiskAuditPanel {...fullReview} role={role} scopeKey={role === 'admin' ? 'operator' : '6'} />,
      {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'level6',
        route:
          (role === 'admin' ? '/abuse-audit?' : '/steward?tab=risk&') +
          'audit_tab=user_ips&audit_ip_user=' +
          userID,
      },
    );
    view.queryClient.setQueryData(
      role === 'admin' ? ['admin', 'session'] : ['user', 'session'],
      role === 'admin'
        ? { admin: { username: 'operator' } }
        : { user: { id: '6', username: 'Steward', level: 6, effective_level: 6 } },
    );
    expect(await screen.findByRole('heading', { name: 'IP history for user 7' })).toBeVisible();
    expect(api.user).not.toHaveBeenCalled();
    const recent = screen.getByLabelText('Recent scans');
    expect(within(recent).getAllByRole('option')).toHaveLength(2);
    await view.user.click(screen.getByRole('button', { name: 'Start new scan' }));
    await waitFor(() =>
      expect(api.createTask).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'user_ips', user_id: userID }),
        expect.any(AbortSignal),
      ),
    );
    expect(await screen.findByRole('heading', { name: '203.0.113.7' })).toBeVisible();
    expect(screen.getAllByText('1,200').length).toBe(2);
    expect(api.taskResults.mock.calls[0][5]).toBe(userID);
    const link = screen.getByRole('link', { name: 'View original requests in this window' });
    expect(
      new URL(link.getAttribute('href')!, 'https://example.test').searchParams.get('user_id'),
    ).toBe(userID);
    expect(screen.getByRole('link', { name: 'Back to user profile' })).toHaveAttribute(
      'href',
      role === 'admin' ? '/users?user=7' : '/steward?tab=users&user=7',
    );
  },
);

it('does not widen an invalid selected user to a whole-site scan', async () => {
  await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    route: '/abuse-audit?audit_tab=user_ips&audit_ip_user=',
  });
  expect(await screen.findByText(/The selected user ID is invalid/)).toBeVisible();
  expect(api.recentTasks).not.toHaveBeenCalled();
  expect(api.createTask).not.toHaveBeenCalled();
});

it('retains the applied audit selection when Back overtakes the reset render', async () => {
  const view = await renderWithProviders(
    <>
      <RiskAuditPanel role="admin" scopeKey="operator" />
      <HistoryProbe />
    </>,
    {
      station: 'admin',
      role: 'admin',
      route: '/abuse-audit?audit_kind=self&audit_signal=rpm&audit_lookback_hours=168',
    },
  );
  const signal = screen.getByRole('combobox', { name: 'Risk filter' });
  const reset = within(signal.closest('form')!).getByRole('button', { name: 'Reset' });
  const back = screen.getByRole('button', { name: 'Browser back' });
  await view.user.selectOptions(signal, 'concurrency');
  await act(async () => {
    reset.click();
    back.click();
  });
  expect(screen.getByTestId('audit-location')).toHaveTextContent('audit_signal=rpm');
  expect(signal).toHaveValue('rpm');
  expect(screen.getByRole('combobox', { name: 'Call type' })).toHaveValue('self');
  expect(screen.getByRole('combobox', { name: 'Time range' })).toHaveValue('168');
  expect(api.createTask).not.toHaveBeenCalled();
});

it('resets risk, time and call type together and restores the complete selection on Back', async () => {
  const view = await renderWithProviders(
    <>
      <RiskAuditPanel role="admin" scopeKey="operator" />
      <HistoryProbe />
    </>,
    {
      station: 'admin',
      role: 'admin',
      route: '/abuse-audit?audit_kind=self&audit_signal=rpm&audit_lookback_hours=168',
    },
  );
  const signal = screen.getByRole('combobox', { name: 'Risk filter' });
  await view.user.click(within(signal.closest('form')!).getByRole('button', { name: 'Reset' }));
  expect(signal).toHaveValue('any');
  expect(screen.getByRole('combobox', { name: 'Call type' })).toHaveValue('total');
  expect(screen.getByRole('combobox', { name: 'Time range' })).toHaveValue('default');
  await view.user.click(screen.getByRole('button', { name: 'Browser back' }));
  expect(signal).toHaveValue('rpm');
  expect(screen.getByRole('combobox', { name: 'Call type' })).toHaveValue('self');
  expect(screen.getByRole('combobox', { name: 'Time range' })).toHaveValue('168');
});

it('offers recent account usage first, counts either signal once, and opens the exact saved interval', async () => {
  const recent = { ...scan, from: 1790000000, to: 1790086400, signal: 'any' };
  api.recentTasks.mockResolvedValue([
    recent,
    { ...recent, kind: 'client_hits', id: 'scn_BBBBBBBBBBBBBBBBBBBBBQ' },
  ]);
  api.taskResults.mockResolvedValue({
    scan: recent,
    items: [
      {
        ...summary,
        rpm_risk: true,
        high_rpm_minutes: 17,
        concurrency_risk: true,
        high_concurrency_minutes: 13,
      },
    ],
    page: '1',
    page_size: 20,
    total_items: '1',
    total_pages: '1',
  });
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    route: '/abuse-audit',
  });
  expect(await screen.findByText('17 min')).toBeVisible();
  expect(screen.getByText('13 min')).toBeVisible();
  expect(within(screen.getByRole('table')).getByText('Cloud 9007')).toBeVisible();
  expect(screen.getAllByRole('button', { name: 'Inspect' }).length).toBeGreaterThan(0);
  expect(api.createTask).not.toHaveBeenCalled();
  expect(within(screen.getByLabelText('Recent scans')).getAllByRole('option')).toHaveLength(2);
  await view.user.click(within(screen.getByRole('table')).getByRole('button', { name: 'Inspect' }));
  await waitFor(() =>
    expect(api.user).toHaveBeenCalledWith(
      summary.user_id,
      expect.objectContaining({ from: recent.from, to: recent.to, kind: 'total' }),
      expect.any(AbortSignal),
    ),
  );
  expect(
    await screen.findByRole('heading', { name: /Cloud 9007.*9007199254740993/ }),
  ).toBeVisible();
  expect(screen.getByRole('link', { name: 'Profile and actions' })).toHaveAttribute(
    'href',
    '/users?user=' + summary.user_id,
  );
  expect(screen.getByRole('link', { name: 'Shared browsers' })).toHaveAttribute(
    'href',
    '/abuse-audit?audit_tab=browsers&audit_browser_user=' + summary.user_id,
  );
  await view.user.click(screen.getByRole('button', { name: 'Back to results' }));
  await screen.findByText('17 min');
  expect(within(screen.getByRole('table')).getByRole('button', { name: 'Inspect' })).toHaveFocus();
});

it('returns to the selected occurrence of an account when a click does not focus it', async () => {
  const shared = { ...scan, kind: 'shared_ips', shared_ip_users: 3 };
  api.recentTasks.mockResolvedValue([shared]);
  api.taskResults.mockResolvedValue({
    scan: shared,
    items: ['203.0.113.1', '203.0.113.2'].map((ip) => ({
      ip,
      users: 3,
      requests: 5,
      first_seen: 1,
      last_seen: 2,
      associations_truncated: false,
      associations: [
        {
          user_id: summary.user_id,
          call_kind: 'self',
          requests: 3,
          dispatched: 2,
          rejected: 1,
          first_seen: 1,
          last_seen: 2,
        },
      ],
    })),
    page: '1',
    page_size: 20,
    total_items: '2',
    total_pages: '1',
    coverage: 'complete',
  });
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    route: '/abuse-audit?audit_tab=ips&audit_ips_scan=' + scanID,
  });
  const name = 'Inspect · User ID ' + summary.user_id;
  const [first, second] = await screen.findAllByRole('button', { name });
  first.focus();
  fireEvent.click(second);
  await view.user.click(await screen.findByRole('button', { name: 'Back to results' }));
  const buttons = await screen.findAllByRole('button', { name });
  expect(buttons[1]).toHaveFocus();
});

it('returns to the typed ID instead of an unrelated Inspect button in the results', async () => {
  const view = await renderWithProviders(<RiskAuditPanel role="admin" scopeKey="operator" />, {
    station: 'admin',
    role: 'admin',
    route: '/abuse-audit?audit_users_scan=' + scanID,
  });
  await screen.findByRole('table');
  const input = screen.getByRole('textbox', { name: 'User ID' });
  await view.user.type(input, summary.user_id + '{Enter}');
  await screen.findByText('Minute observations');
  await view.user.click(screen.getByRole('button', { name: 'Back to results' }));
  await screen.findByRole('table');
  expect(input).toHaveValue(summary.user_id);
  expect(input).toHaveFocus();
});

it('leaves the next lookup alone if the previous results arrive late', async () => {
  let finish!: () => void;
  const results = new Promise((resolve) => {
    finish = () =>
      resolve({
        items: [summary],
        has_more: false,
        from: 1790000000,
        to: 1790086400,
        scanned: 1,
        coverage: 'observed_minutes',
      });
  });
  api.users.mockReturnValueOnce(results);
  const view = await renderWithProviders(<RiskAuditPanel role="steward" scopeKey="5" canRead />, {
    station: 'user',
    role: 'level5',
    route: '/steward?tab=risk&audit_user=' + summary.user_id,
  });
  await view.user.click(await screen.findByRole('button', { name: 'Back to results' }));
  const input = screen.getByRole('textbox', { name: 'User ID' });
  await view.user.type(input, '74');
  await act(async () => finish());
  await screen.findByRole('table');
  expect(input).toHaveFocus();
  expect(input).toHaveValue('74');
});

it('skips empty batches for a read-only steward, with no scan, log or profile controls', async () => {
  const first = {
    items: [],
    has_more: true,
    next: '42',
    scanned: 42,
    from: 1790000000,
    to: 1790086400,
    coverage: 'observed_minutes',
  };
  api.users
    .mockResolvedValueOnce(first)
    .mockResolvedValue({ ...first, has_more: false, items: [summary] });
  const view = await renderWithProviders(<RiskAuditPanel role="steward" scopeKey="5" canRead />, {
    station: 'user',
    role: 'level5',
    route: '/steward?tab=risk&audit_model=unused',
  });
  await screen.findByText(/User ID: 9007199254740993/);
  expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
  expect(api.users.mock.calls[0][0].signal).toBe('any');
  expect(api.users.mock.calls[0][0].model).toBeUndefined();
  expect(api.users.mock.calls[0][0].view).toBe('matches');
  expect(screen.queryByText('Cloud 9007')).toBeNull();
  expect(api.users.mock.lastCall?.[0]).toMatchObject({
    after: '42',
    from: first.from,
    to: first.to,
  });
  expect(api.recentTasks).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Start new scan' })).toBeNull();
  expect(screen.queryByRole('tab', { name: 'Access events' })).toBeNull();
  await view.user.click(within(screen.getByRole('table')).getByRole('button', { name: 'Inspect' }));
  await screen.findByText('Minute observations');
  expect(screen.queryByText('Cloud 9007')).toBeNull();
  expect(screen.queryByRole('link', { name: 'Profile and actions' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'View original requests in this window' })).toBeNull();
  await view.user.click(screen.getByRole('button', { name: 'Back to results' }));
  await screen.findByText(/User ID: 9007199254740993/);
  expect(api.users.mock.lastCall?.[0]).toMatchObject({
    from: first.from,
    to: first.to,
  });
  expect(within(screen.getByRole('table')).getByRole('button', { name: 'Inspect' })).toHaveFocus();
  await view.user.click(screen.getByRole('tab', { name: 'Client rules' }));
  await waitFor(() => expect(api.numberedRules).toHaveBeenCalled());
  expect(screen.queryByRole('button', { name: 'New rule' })).toBeNull();
  expect(api.createTask).not.toHaveBeenCalled();
});
it('keeps access-only and configure-only permissions independent of call review', async () => {
  api.numberedAccess.mockRejectedValue(new ApiError('service_unavailable', 'Unavailable', 503));
  api.accessSummary.mockRejectedValue(new ApiError('service_unavailable', 'Unavailable', 503));
  const view = await renderWithProviders(
    <RiskAuditPanel role="steward" scopeKey="5" canReadAccess />,
    { station: 'user', role: 'level5', route: '/steward?tab=risk&audit_tab=users' },
  );
  await waitFor(() => expect(api.numberedAccess).toHaveBeenCalled());
  expect(screen.queryByRole('tab', { name: 'Client rules' })).toBeNull();
  expect(api.users).not.toHaveBeenCalled();
  expect(api.config).not.toHaveBeenCalled();
  view.unmount();
  await renderWithProviders(<RiskAuditPanel role="steward" scopeKey="5" canConfigure />, {
    station: 'user',
    role: 'level5',
    route: '/steward?tab=risk&audit_tab=users',
  });
  await screen.findByRole('button', { name: 'Save' });
  expect(api.config).toHaveBeenCalled();
  expect(api.recentTasks).not.toHaveBeenCalled();
});
