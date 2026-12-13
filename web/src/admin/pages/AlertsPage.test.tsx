import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useLocation, useNavigate } from 'react-router';
import { installJsonFetchFixtures, renderWithProviders } from '../../../test/unit/support';
import { adminKeys } from '../data';
import { validAlertReturnTo } from '../features/operations/alertDetail';
import { AlertsPage } from './AlertsPage';
import deletionSnapshots from '../../../test/fixtures/account-deletion-alerts.json';

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.removeItem('nonbiri:admin:alerts-page-size:v1');
});

function session(username = 'root') {
  return { admin: { username } };
}

function alert(
  id = '1',
  resolved = false,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    kind: 'fetch_failed',
    message: `Alert ${id}`,
    ref: null,
    subject_user_id: null,
    created_at: 1_800_000_000,
    resolved,
    resolved_at: resolved ? 1_800_000_001 : null,
    ...overrides,
  };
}

function page(
  data: unknown[],
  pagination: Record<string, unknown> = {
    page: '1',
    page_size: 20,
    total_items: String(data.length),
    total_pages: '1',
  },
) {
  return { data, next_cursor: null, pagination };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location-search">{location.search}</output>;
}

function BackProbe() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      Back
    </button>
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('administrator alerts page', () => {
  it('keeps reclaimed pages separate from disk space and degrades one missing reading at a time', async () => {
    installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: session() },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
        body: {
          ...page([]),
          maintenance: {
            storage: {
              page_bytes: 18_150_000_000,
              reusable_bytes: 4_990_000_000,
              main_file_bytes: 18_120_000_000,
              wal_file_bytes: 0,
              volume_available_bytes: null,
            },
            retention: { status: 'scheduled', last_success_at: 1800000000 },
          },
        },
      },
    ]);
    const view = await renderWithProviders(<AlertsPage />, {
      station: 'admin',
      role: 'admin',
      locale: 'en',
      route: '/alerts?resolved=false&page=1&page_size=20',
    });
    const button = await screen.findByRole('button', { name: 'Database space' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await view.user.click(button);
    const panel = screen.getByRole('region', { name: 'Database space' });
    expect(panel.id).toBe(button.getAttribute('aria-controls'));
    expect(within(panel).getByText('13.16 GB')).toBeVisible();
    expect(within(panel).getByText('4.99 GB')).toBeVisible();
    expect(within(panel).getByText('18.12 GB')).toBeVisible();
    expect(within(panel).getByText('0 B')).toBeVisible();
    expect(within(panel).getByText('Unavailable')).toBeVisible();
    expect(screen.getByText(/Last full pass/)).toBeVisible();
    await view.user.click(button);
    expect(panel).not.toBeVisible();
  });

  it('distinguishes a stopped recovery worker from routine retention', async () => {
    const item = alert('29', false, {
      kind: 'worker_checkpoint_failed',
      ref: 'lifecycle_recovery_v1',
    });
    installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: session() },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
        body: page([item]),
      },
      {
        method: 'GET',
        path: '/admin/api/alerts/29',
        body: {
          alert: item,
          context_version: 1,
          related_logs: null,
          resolution_kind: '',
          occurred_facts: [
            { key: 'worker_domain', value: 'claims' },
            { key: 'safe_error_code', value: 'invariant_violation' },
          ],
          current_state: [{ key: 'next_attempt_at', value: 'blocked' }],
          targets: [
            { kind: 'worker_checkpoint', id: item.ref, available: true, status: 'blocked' },
          ],
        },
      },
    ]);
    await renderWithProviders(<AlertsPage />, {
      station: 'admin',
      role: 'admin',
      locale: 'en',
      route: '/alerts?resolved=false&page=1&page_size=20&alert_id=29',
    });
    expect(await screen.findByText(/restart the service to retry/)).toBeVisible();
    expect(screen.getByText('In-flight requests')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Resume cleanup' })).not.toBeInTheDocument();
  });

  it('resumes the modules shown in the drawer only after checking a changed list', async () => {
    const item = alert('29', true, {
      kind: 'worker_checkpoint_failed',
      ref: 'lifecycle_retention_v1',
    });
    let current = 'lake_notes';
    let submitted: string | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(
          input instanceof Request ? input.url : String(input),
          'http://admin.test',
        ).pathname;
        const status = submitted ? 'queued' : 'partially_blocked';
        if (path === '/admin/api/session') return jsonResponse(session());
        if (path === '/admin/api/alerts/retention/resume') {
          submitted = JSON.parse(String(init?.body)).revision;
          return jsonResponse({ status: 'queued' }, 202);
        }
        if (path === '/admin/api/alerts')
          return jsonResponse({
            ...page([item]),
            maintenance: {
              retention: {
                status,
                revision: '12',
                failures: [{ domain: 'audits', code: 'invariant_violation' }],
              },
            },
          });
        if (path === '/admin/api/alerts/29')
          return jsonResponse({
            alert: item,
            context_version: 1,
            related_logs: null,
            resolution_kind: 'manual',
            occurred_facts: [],
            current_state: submitted
              ? []
              : [{ key: 'worker_failure', value: current + ' / invariant_violation' }],
            targets: [{ kind: 'worker_checkpoint', id: item.ref, available: true, status }],
          });
        throw new Error(path);
      }),
    );
    const view = await renderWithProviders(<AlertsPage />, {
      station: 'admin',
      role: 'admin',
      locale: 'zh',
      route: '/alerts?resolved=true&page=1&page_size=20&alert_id=29',
    });
    const panel = within(await screen.findByRole('dialog'));
    expect(await panel.findByText(/清理状态已变化/)).toBeVisible();
    expect(panel.queryByRole('button', { name: '恢复清理' })).not.toBeInTheDocument();
    current = 'audits';
    await view.user.click(panel.getByRole('button', { name: '刷新' }));
    await view.user.click(await panel.findByRole('button', { name: '恢复清理' }));
    expect(await panel.findByText(/后台尚未完成/)).toBeVisible();
    expect(submitted).toBe('12');
    expect(panel.queryByRole('button', { name: '恢复清理' })).not.toBeInTheDocument();
  });

  it('preserves line breaks in the maintenance reason separately from the live switch', async () => {
    const reason = '更换存储盘\n留意公告里的恢复时间。';
    const item = alert('31', true, { kind: 'maintenance_enabled' });
    installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: session() },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=true&page=1&page_size=20',
        body: page([item]),
      },
      {
        method: 'GET',
        path: '/admin/api/alerts/31',
        body: {
          alert: item,
          context_version: 0,
          related_logs: null,
          resolution_kind: 'manual',
          occurred_facts: [
            { key: 'actor_role', value: 'steward' },
            { key: 'reason', value: reason },
          ],
          current_state: [{ key: 'maintenance_enabled', value: 'true' }],
          targets: [],
        },
      },
    ]);
    await renderWithProviders(<AlertsPage />, {
      station: 'admin',
      role: 'admin',
      locale: 'zh',
      route: '/alerts?resolved=true&page=1&page_size=20&alert_id=31',
    });
    expect((await screen.findByText(/更换存储盘/)).textContent).toBe(reason);
    expect(screen.getByText('已开启', { selector: 'dd' })).toBeVisible();
    expect(screen.getByText(/管理员手动处理/)).toBeVisible();
  });
  it.each([202, 409])(
    'distinguishes a queued cleanup from a stale revision even without open alerts (%i)',
    async (status) => {
      let revision: string | undefined;
      let state = 'partially_blocked';
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const path = new URL(
            input instanceof Request ? input.url : String(input),
            'http://admin.test',
          ).pathname;
          if (path === '/admin/api/session') return jsonResponse(session());
          if (path === '/admin/api/alerts/retention/resume') {
            expect(init?.method).toBe('POST');
            revision = JSON.parse(String(init?.body)).revision;
            state = status === 202 ? 'queued' : 'retrying';
            return status === 202
              ? jsonResponse({ status: 'queued' }, 202)
              : jsonResponse({ error: { code: 'conflict', message: 'Changed' } }, 409);
          }
          if (path === '/admin/api/alerts')
            return jsonResponse({
              ...page([]),
              maintenance: {
                headers: {
                  used_bytes: 1048576,
                  budget_bytes: 1048576,
                  remaining_bytes: 0,
                  near_limit: true,
                },
                retention: {
                  status: state,
                  revision: state === 'partially_blocked' ? '9007199254740993' : undefined,
                  last_success_at: 1800000000,
                  failures:
                    state === 'scheduled'
                      ? []
                      : [
                          { domain: 'image_activity', code: 'deadline_exceeded' },
                          { domain: 'audits', code: 'invariant_violation' },
                        ],
                },
              },
            });
          throw new Error(path);
        }),
      );
      const view = await renderWithProviders(<AlertsPage />, {
        station: 'admin',
        role: 'admin',
        locale: 'zh',
        route: '/alerts?resolved=false&page=1&page_size=20',
      });
      const button = await screen.findByRole('button', { name: '恢复清理' });
      expect(screen.getByText(/部分模块已暂停/)).toBeVisible();
      expect(screen.getByText(/执行超时/)).toHaveTextContent('喵帕斯的绘本');
      expect(screen.getByRole('link', { name: '查看容量设置' })).toHaveAttribute(
        'href',
        '/settings?group=limits',
      );
      await view.user.click(button);
      expect(await screen.findByText(status === 202 ? /已排队/ : /清理状态已变化/)).toBeVisible();
      expect(revision).toBe('9007199254740993');
      expect(screen.queryByRole('button', { name: '恢复清理' })).not.toBeInTheDocument();
      expect(screen.getByText(status === 202 ? /后台尚未完成/ : /等待自动重试/)).toBeVisible();
      if (status === 202) {
        expect(screen.queryByText(/执行超时/)).not.toBeInTheDocument();
        state = 'scheduled';
        await view.user.click(screen.getByRole('button', { name: /^刷新$/ }));
        expect(await screen.findByText(/过期数据清理 · 按计划运行/)).toBeVisible();
        expect(screen.getByText(/上次全部完成/)).toBeVisible();
        expect(screen.queryByText(/后台尚未完成/)).not.toBeInTheDocument();
      }
    },
  );
  it('finds returned requests by type and shows them with resolution controls', async () => {
    const returned = alert('4', false, {
      kind: 'forward_error',
      subtype: 'return_detected',
      ref: 'return-detected:source',
    });
    installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: session() },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
        body: page([returned, alert('5')]),
      },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=false&page=1&page_size=20&kind=forward_error',
        body: page([returned]),
      },
    ]);
    const view = await renderWithProviders(<AlertsPage />, {
      station: 'admin',
      role: 'admin',
      locale: 'en',
      route: '/alerts?resolved=false&page=1&page_size=20',
    });
    const row = await screen.findByRole('row', { name: /Request returned/ });
    expect(screen.getByText(/Processing continued without an automatic penalty/)).toBeVisible();
    expect(
      screen.queryByText('Upstream call did not complete. Open details for failure information.'),
    ).toBeNull();
    expect(within(row).getByRole('button', { name: 'Resolve' })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: 'Select alert 5' })).toBeVisible();
    await view.user.selectOptions(
      screen.getByRole('combobox', { name: 'Alert type' }),
      screen.getByRole('option', { name: 'Forwarding errors and returned requests' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('checkbox', { name: 'Select alert 5' })).not.toBeInTheDocument();
      expect(screen.getByRole('row', { name: /Request returned/ })).toBeVisible();
    });
  });

  it.each([
    ['zh', '风险审计的分钟统计已满', '请求和计费不受影响', '详情', '查看风险审计'],
    [
      'en',
      'Abuse audit at capacity',
      'Requests and billing are unaffected',
      'Details',
      'Open abuse audit',
    ],
  ] as const)(
    'shows a gap in minute summaries as its own alert type (%s)',
    async (locale, title, note, open, link) => {
      const capacity = alert('12', false, { kind: 'risk_minute_capacity' });
      installJsonFetchFixtures([
        { method: 'GET', path: '/admin/api/session', body: session() },
        {
          method: 'GET',
          path: '/admin/api/alerts?resolved=false&page=1&page_size=20&kind=risk_minute_capacity',
          body: page([capacity]),
        },
        {
          method: 'GET',
          path: '/admin/api/alerts/12',
          body: {
            alert: capacity,
            context_version: 0,
            occurred_facts: [],
            targets: [],
            current_state: [],
            related_logs: null,
            resolution_kind: '',
          },
        },
      ]);
      const view = await renderWithProviders(<AlertsPage />, {
        station: 'admin',
        role: 'admin',
        locale,
        route: '/alerts?resolved=false&page=1&page_size=20&kind=risk_minute_capacity',
      });
      const row = await screen.findByRole('row', { name: new RegExp(title) });
      expect(screen.getByRole('option', { name: title, selected: true })).toBeInTheDocument();
      expect(row).toHaveTextContent(note);
      await view.user.click(within(row).getByRole('button', { name: open }));
      expect(await screen.findByRole('link', { name: link })).toHaveAttribute(
        'href',
        '/abuse-audit',
      );
    },
  );

  it('rejects off-site and ambiguous return destinations', () => {
    expect(validAlertReturnTo('https://evil.invalid')).toBeNull();
    expect(validAlertReturnTo('//evil.invalid')).toBeNull();
    expect(validAlertReturnTo('/users\\evil')).toBeNull();
    expect(validAlertReturnTo('/users?deleted=9&page=4&page_size=50')).toBe(
      '/users?deleted=9&page=4&page_size=50',
    );
  });

  it.each([0, 1])(
    'opens donation alert context %s and keeps the endpoint-key log link',
    async (version) => {
      const donationAlert = alert('7', false, {
        kind: 'donation_failure_disabled',
        ref: 'donation-key:71:generation:2:fold:3',
      });
      installJsonFetchFixtures([
        { method: 'GET', path: '/admin/api/session', body: session() },
        {
          method: 'GET',
          path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
          body: page([donationAlert]),
        },
        {
          method: 'GET',
          path: '/admin/api/alerts/7',
          body: {
            alert: donationAlert,
            context_version: version,
            occurred_facts:
              version === 1
                ? [
                    { key: 'failure_streak', value: '3' },
                    { key: 'failure_threshold', value: '3' },
                  ]
                : [],
            targets: [
              { kind: 'donation', id: '2', available: true, status: 'approved' },
              { kind: 'donation_key', id: '71', available: true, status: 'failure_disabled' },
              { kind: 'endpoint_key', id: '83', available: true, status: 'enabled' },
            ],
            current_state: [],
            related_logs: {
              endpoint_key_id: '83',
              from: 1799999100,
              to: 1800000300,
              available: true,
            },
            resolution_kind: '',
          },
        },
      ]);
      await renderWithProviders(<AlertsPage />, {
        station: 'admin',
        role: 'admin',
        locale: 'en',
        route:
          '/alerts?resolved=false&page=1&page_size=20&alert_id=7&return_to=%2Fusers%3Fdeleted%3D9%26page%3D4%26page_size%3D50',
      });
      expect(await screen.findByRole('heading', { name: 'Alert details #7' })).toBeVisible();
      expect(screen.getByRole('link', { name: 'Return to previous page' })).toHaveAttribute(
        'href',
        '/users?deleted=9&page=4&page_size=50',
      );
      expect(
        await screen.findByRole('link', {
          name: 'From 15 minutes before to 5 minutes after this alert',
        }),
      ).toHaveAttribute(
        'href',
        expect.stringContaining(
          '/logs?endpoint_key_id=83&from=1799999100&to=1800000300&return_to=',
        ),
      );
      expect(screen.queryByRole('link', { name: /endpoint key.*71/i })).toBeNull();
      expect(
        screen.queryByRole('link', { name: 'View triggering attempt' }),
      ).not.toBeInTheDocument();
      if (version === 0) {
        expect(screen.getByText('Alert 7', { exact: true })).toBeVisible();
        expect(screen.getByText('donation-key:71:generation:2:fold:3')).toBeVisible();
        expect(
          screen.queryByText(
            'The donated key was automatically disabled after consecutive failures.',
          ),
        ).not.toBeInTheDocument();
      } else {
        expect(
          screen.getByText(
            'The donated key was automatically disabled after consecutive failures.',
          ),
        ).toBeVisible();
        expect(screen.getByText('Alert 7', { exact: true })).not.toBeVisible();
      }
    },
  );

  it.each([true, false])(
    'shows retained trigger facts with attempt availability %s',
    async (available) => {
      const ref = 'donation-use:51:health:11:generation:2:fold:10';
      const message = 'retained private operator explanation';
      const donationAlert = alert('7', false, { kind: 'donation_failure_disabled', ref, message });
      const requestID = `req_${'A'.repeat(21)}Q`;
      installJsonFetchFixtures([
        { method: 'GET', path: '/admin/api/session', body: session() },
        {
          method: 'GET',
          path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
          body: page([donationAlert]),
        },
        {
          method: 'GET',
          path: '/admin/api/alerts/7',
          body: {
            alert: donationAlert,
            context_version: 1,
            occurred_facts: [{ key: 'use_id', value: '51' }],
            targets: [],
            current_state: [],
            related_logs: null,
            resolution_kind: '',
            trigger_attempt: {
              request_id: requestID,
              attempt_seq: '23',
              connector_type: 'google-gemini',
              native_service: 'gemini_generate_content',
              reason: 'google_access_token_type_unsupported',
              status_code: 401,
              streak_before: '9',
              streak_after: '10',
              threshold: '10',
              available,
            },
          },
        },
      ]);
      const view = await renderWithProviders(<AlertsPage />, {
        station: 'admin',
        role: 'admin',
        locale: 'en',
        route: '/alerts?resolved=false&page=1&page_size=20&alert_id=7',
      });
      const trigger = await screen.findByRole('region', {
        name: 'Attempt that triggered disablement',
      });
      expect(trigger).toHaveTextContent('Google rejected the access token type · HTTP 401');
      expect(trigger).toHaveTextContent('Consecutive failures rose from 9 to 10');
      expect(
        screen.getByText(
          'A donated service was automatically disabled after consecutive failures.',
        ),
      ).toBeVisible();
      expect(screen.getByText(message)).not.toBeVisible();
      expect(screen.getByText(ref)).not.toBeVisible();
      await view.user.click(screen.getByText('Technical information', { selector: 'strong' }));
      expect(screen.getByText(message)).toBeVisible();
      expect(screen.getByText(ref)).toBeVisible();
      const link = within(trigger).queryByRole('link', { name: 'View triggering attempt' });
      if (available) {
        expect(link).toHaveAttribute('href', expect.stringContaining('attempt_seq=23'));
      } else {
        expect(link).not.toBeInTheDocument();
        expect(trigger).toHaveTextContent('This attempt is no longer available in request logs.');
      }
    },
  );

  it('confirms the administrator session before requesting private alerts', async () => {
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: {}, status: 401 },
    ]);

    await renderWithProviders(<AlertsPage />, { station: 'admin', role: 'admin' });

    expect(await screen.findByRole('heading', { name: 'Sign-in required' })).toBeVisible();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('turns an alert authorization failure into a closed error state', async () => {
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: session() },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
        status: 403,
        body: { error: { code: 'forbidden', message: 'denied' } },
      },
    ]);

    await renderWithProviders(<AlertsPage />, {
      station: 'admin',
      role: 'admin',
      route: '/alerts?resolved=false&page=1&page_size=20',
    });

    expect(
      await screen.findByText('This action is not allowed for the current account.'),
    ).toBeVisible();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('restores filter, page, and size from the URL and renders canonical metadata', async () => {
    const resolved = alert('7', true, { message: '<plain alert>' });
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: session() },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=true&page=2&page_size=50',
        body: page([resolved], { page: '2', page_size: 50, total_items: '51', total_pages: '2' }),
      },
    ]);

    await renderWithProviders(
      <>
        <AlertsPage />
        <LocationProbe />
      </>,
      {
        station: 'admin',
        role: 'admin',
        route: '/alerts?resolved=true&page=2&page_size=50',
      },
    );

    expect(await screen.findByRole('checkbox', { name: 'Select alert 7' })).toBeVisible();
    expect(screen.queryByText('<plain alert>')).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'Could not fetch the model list. Check the provider URL, key and permissions to list models.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Resolution status' })).toHaveValue('true');
    expect(screen.getByRole('combobox', { name: 'Items per page' })).toHaveValue('50');
    expect(screen.getByText('51 items')).toBeVisible();
    expect(screen.getByTestId('location-search')).toHaveTextContent(
      '?resolved=true&page=2&page_size=50',
    );
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      '/admin/api/session',
      '/admin/api/alerts?resolved=true&page=2&page_size=50',
    ]);
  });

  it('writes a filter change as one URL update with page one and the current size', async () => {
    const openRows = [alert('1')];
    const closedRows = [alert('2', true)];
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: session() },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=false&page=3&page_size=50',
        body: page(openRows, { page: '3', page_size: 50, total_items: '101', total_pages: '3' }),
      },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=true&page=1&page_size=50',
        body: page(closedRows, { page: '1', page_size: 50, total_items: '1', total_pages: '1' }),
      },
    ]);

    const rendered = await renderWithProviders(
      <>
        <AlertsPage />
        <LocationProbe />
      </>,
      {
        station: 'admin',
        role: 'admin',
        route: '/alerts?resolved=false&page=3&page_size=50',
      },
    );

    expect(await screen.findByRole('checkbox', { name: 'Select alert 1' })).toBeVisible();
    await rendered.user.selectOptions(
      screen.getByRole('combobox', { name: 'Resolution status' }),
      'true',
    );
    expect(await screen.findByRole('checkbox', { name: 'Select alert 2' })).toBeVisible();
    const search = new URLSearchParams(screen.getByTestId('location-search').textContent ?? '');
    expect(search.get('resolved')).toBe('true');
    expect(search.get('page')).toBe('1');
    expect(search.get('page_size')).toBe('50');
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(
      '/admin/api/alerts?resolved=true&page=1&page_size=50',
    );
    expect(screen.queryByRole('checkbox', { name: 'Select alert 1' })).not.toBeInTheDocument();
  });

  it('canonicalizes the default filter and presents a server-clamped last page', async () => {
    installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: session() },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=false&page=999&page_size=20',
        body: page([alert('21')], {
          page: '2',
          page_size: 20,
          total_items: '21',
          total_pages: '2',
        }),
      },
    ]);

    await renderWithProviders(
      <>
        <AlertsPage />
        <LocationProbe />
      </>,
      { station: 'admin', role: 'admin', route: '/alerts?page=999&page_size=20' },
    );

    expect(await screen.findByRole('checkbox', { name: 'Select alert 21' })).toBeVisible();
    expect(screen.getByText('21 items')).toBeVisible();
    expect(screen.getByText('That page is no longer available. Showing page 2.')).toBeVisible();
    const search = new URLSearchParams(screen.getByTestId('location-search').textContent ?? '');
    expect(search.get('resolved')).toBe('false');
    expect(search.get('page')).toBe('999');
  });

  it('resolves the only unresolved last-page row and refetches the reduced collection', async () => {
    let resolvedOnServer = false;
    let listCalls = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const target = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (target.pathname === '/admin/api/session' && method === 'GET') {
        return jsonResponse(session());
      }
      if (target.pathname === '/admin/api/alerts/41/resolve' && method === 'POST') {
        resolvedOnServer = true;
        return jsonResponse(alert('41', true));
      }
      if (target.pathname === '/admin/api/alerts' && method === 'GET') {
        listCalls += 1;
        if (!resolvedOnServer) {
          return jsonResponse(
            page([alert('41')], { page: '3', page_size: 20, total_items: '41', total_pages: '3' }),
          );
        }
        return jsonResponse(
          page(
            Array.from({ length: 20 }, (_, index) => alert(String(index + 20))),
            { page: '2', page_size: 20, total_items: '40', total_pages: '2' },
          ),
        );
      }
      throw new Error(`Unexpected request: ${method} ${target.pathname}${target.search}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderWithProviders(<AlertsPage />, {
      station: 'admin',
      role: 'admin',
      route: '/alerts?resolved=false&page=3&page_size=20',
    });

    expect(await screen.findByRole('checkbox', { name: 'Select alert 41' })).toBeVisible();
    await rendered.user.click(screen.getByRole('button', { name: 'Resolve' }));
    await waitFor(() => expect(resolvedOnServer).toBe(true));
    await waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(2));

    const postCalls = fetchMock.mock.calls.filter(([input, init]) => {
      const target = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      return (
        target.pathname === '/admin/api/alerts/41/resolve' && (init?.method ?? 'GET') === 'POST'
      );
    });
    expect(postCalls).toHaveLength(1);
    expect(postCalls[0]?.[0]).toBe('/admin/api/alerts/41/resolve');
    expect(JSON.parse(String(postCalls[0]?.[1]?.body))).toEqual({ resolved: true });

    expect(await screen.findByRole('checkbox', { name: 'Select alert 20' })).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole('checkbox', { name: 'Select alert 41' })).not.toBeInTheDocument(),
    );
    expect(screen.getByText('40 items')).toBeVisible();
    expect(screen.getByText('That page is no longer available. Showing page 2.')).toBeVisible();
    const listRequests = fetchMock.mock.calls
      .filter(([input, init]) => {
        const target = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        );
        return target.pathname === '/admin/api/alerts' && (init?.method ?? 'GET') === 'GET';
      })
      .map(([input]) => String(input));
    expect(listRequests).toEqual([
      '/admin/api/alerts?resolved=false&page=3&page_size=20',
      '/admin/api/alerts?resolved=false&page=3&page_size=20',
    ]);
  });

  it.each([401, 403] as const)(
    'clears old rows after a resolve mutation returns %s',
    async (status) => {
      const fetchMock = installJsonFetchFixtures([
        { method: 'GET', path: '/admin/api/session', body: session() },
        {
          method: 'GET',
          path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
          body: page([alert('1')]),
        },
        {
          method: 'POST',
          path: '/admin/api/alerts/1/resolve',
          status,
          body: {
            error: {
              code: status === 401 ? 'unauthorized' : 'forbidden',
              message: 'mutation denied',
            },
          },
        },
      ]);

      const rendered = await renderWithProviders(<AlertsPage />, {
        station: 'admin',
        role: 'admin',
        route: '/alerts?resolved=false&page=1&page_size=20',
      });

      expect(await screen.findByRole('checkbox', { name: 'Select alert 1' })).toBeVisible();
      await rendered.user.click(screen.getByRole('button', { name: 'Resolve' }));
      await waitFor(() =>
        expect(screen.queryByRole('checkbox', { name: 'Select alert 1' })).not.toBeInTheDocument(),
      );
      expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeInTheDocument();
      expect(
        screen.getByText(
          status === 401
            ? 'Your session is not active. Sign in to continue.'
            : 'This action is not allowed for the current account.',
        ),
      ).toBeVisible();
      expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
        '/admin/api/session',
        '/admin/api/alerts?resolved=false&page=1&page_size=20',
        '/admin/api/alerts/1/resolve',
      ]);
    },
  );

  it('keeps denied alert rows hidden through a failed retry and restores a successful fresh read', async () => {
    const failedRetry = deferred<Response>();
    const restoredRetry = deferred<Response>();
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path === '/admin/api/session') return jsonResponse(session());
        if (path.startsWith('/admin/api/alerts?')) {
          reads++;
          if (reads === 1) return jsonResponse(page([alert('1')]));
          return reads === 2 ? failedRetry.promise : restoredRetry.promise;
        }
        if (path === '/admin/api/alerts/1/resolve' && init?.method === 'POST')
          return jsonResponse({ error: { code: 'forbidden', message: 'Denied' } }, 403);
        throw new Error('Unexpected request: ' + path);
      }),
    );
    const view = await renderWithProviders(<AlertsPage />, {
      station: 'admin',
      role: 'admin',
      route: '/alerts?resolved=false&page=1&page_size=20',
    });
    await screen.findByRole('checkbox', { name: 'Select alert 1' });
    await view.user.click(screen.getByRole('button', { name: 'Resolve' }));
    await view.user.click(await screen.findByRole('button', { name: 'Retry' }));
    await view.user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(reads).toBe(2);
    expect(screen.queryByRole('checkbox', { name: 'Select alert 1' })).not.toBeInTheDocument();
    await act(async () =>
      failedRetry.resolve(
        jsonResponse({ error: { code: 'unavailable', message: 'Offline' } }, 503),
      ),
    );
    expect(screen.queryByRole('checkbox', { name: 'Select alert 1' })).not.toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.queryByRole('checkbox', { name: 'Select alert 1' })).not.toBeInTheDocument();
    await act(async () => restoredRetry.resolve(jsonResponse(page([alert('2')]))));
    expect(await screen.findByRole('checkbox', { name: 'Select alert 2' })).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: 'Select alert 1' })).not.toBeInTheDocument();
    expect(view.queryClient.getQueryData(adminKeys.session)).toEqual(session());
    expect(reads).toBe(3);
  });

  it('keeps the same account rows visible while a new page is busy, but disables row actions', async () => {
    const nextPage = deferred<Response>();
    const firstRows = [
      alert('1'),
      ...Array.from({ length: 19 }, (_, index) => alert(String(index + 2))),
    ];
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const target = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (target.pathname === '/admin/api/alerts/21/resolve')
        return Promise.resolve(jsonResponse(alert('21', true)));
      if (target.pathname === '/admin/api/session') return Promise.resolve(jsonResponse(session()));
      if (target.pathname === '/admin/api/alerts' && target.searchParams.get('page') === '1') {
        return Promise.resolve(
          jsonResponse(
            page(firstRows, { page: '1', page_size: 20, total_items: '21', total_pages: '2' }),
          ),
        );
      }
      if (target.pathname === '/admin/api/alerts' && target.searchParams.get('page') === '2') {
        return nextPage.promise.then((response) => response.clone());
      }
      throw new Error(`Unexpected request: ${target.pathname}${target.search}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderWithProviders(<AlertsPage />, {
      station: 'admin',
      role: 'admin',
      route: '/alerts?resolved=false&page=1&page_size=20',
    });

    expect(await screen.findByRole('checkbox', { name: 'Select alert 1' })).toBeVisible();
    await rendered.user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('page=2'))).toBe(true),
    );
    expect(screen.getByRole('checkbox', { name: 'Select alert 1' })).toBeVisible();
    expect(document.querySelector('[aria-busy="true"]')).toBeInTheDocument();
    const resolve = screen.getAllByRole('button', { name: 'Resolve' })[0];
    expect(resolve).toBeDisabled();
    const reads = fetchMock.mock.calls.length;
    await rendered.user.click(resolve);
    expect(fetchMock).toHaveBeenCalledTimes(reads);
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Items per page' })).toBeDisabled();

    await act(async () => {
      nextPage.resolve(
        jsonResponse(
          page([alert('21')], { page: '2', page_size: 20, total_items: '21', total_pages: '2' }),
        ),
      );
      await nextPage.promise;
    });
    expect(await screen.findByRole('checkbox', { name: 'Select alert 21' })).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: 'Select alert 1' })).not.toBeInTheDocument();
    const resolveAfter = screen.getByRole('button', { name: 'Resolve' });
    expect(resolveAfter).toBeEnabled();
    await rendered.user.click(resolveAfter);
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) => String(input).endsWith('/alerts/21/resolve')),
      ).toBe(true),
    );
  });

  it('restores a previous URL collection on browser back', async () => {
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: session() },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
        body: page([alert('1', false, { message: 'Alert open' })]),
      },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=true&page=1&page_size=20',
        body: page([alert('2', true, { message: 'Alert closed' })]),
      },
    ]);

    const rendered = await renderWithProviders(
      <>
        <AlertsPage />
        <BackProbe />
        <LocationProbe />
      </>,
      {
        station: 'admin',
        role: 'admin',
        route: '/alerts?resolved=false&page=1&page_size=20',
      },
    );

    expect(await screen.findByRole('checkbox', { name: 'Select alert 1' })).toBeVisible();
    await rendered.user.selectOptions(
      screen.getByRole('combobox', { name: 'Resolution status' }),
      'true',
    );
    expect(await screen.findByRole('checkbox', { name: 'Select alert 2' })).toBeVisible();
    await rendered.user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('checkbox', { name: 'Select alert 1' })).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Resolution status' })).toHaveValue('false');
    expect(screen.getByTestId('location-search')).toHaveTextContent(
      '?resolved=false&page=1&page_size=20',
    );
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(
      '/admin/api/alerts?resolved=false&page=1&page_size=20',
    );
  });

  it('does not let a late old-account response replace the current account page', async () => {
    const oldPage = deferred<Response>();
    let currentAccount = 'A';
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const target = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (target.pathname === '/admin/api/session')
        return Promise.resolve(jsonResponse(session('A')));
      if (target.pathname === '/admin/api/alerts') {
        return currentAccount === 'A'
          ? oldPage.promise
          : Promise.resolve(jsonResponse(page([alert('2', false, { message: 'Alert B' })])));
      }
      throw new Error(`Unexpected request: ${target.pathname}${target.search}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<AlertsPage />, {
      station: 'admin',
      role: 'admin',
      route: '/alerts?resolved=false&page=1&page_size=20',
    });

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) => String(input).includes('/admin/api/alerts')),
      ).toBe(true),
    );
    currentAccount = 'B';
    rendered.queryClient.setQueryData(adminKeys.session, session('B'));
    expect(await screen.findByRole('checkbox', { name: 'Select alert 2' })).toBeVisible();

    await act(async () => {
      oldPage.resolve(jsonResponse(page([alert('1', false, { message: 'Alert A' })])));
      await oldPage.promise;
    });
    await waitFor(() =>
      expect(screen.queryByRole('checkbox', { name: 'Select alert 1' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('checkbox', { name: 'Select alert 2' })).toBeVisible();
  });
});

it.each([
  ['issue_projection_incomplete', 'issue', 'iss_' + 'A'.repeat(22), 'current'],
  ['fishing_retry_exhausted', 'fishing_batch', 'fb_' + 'A'.repeat(22), 'reserved'],
  ['rps_terminal_retrying', 'rps_session', 'rps_' + 'A'.repeat(22), 'terminal_processing'],
])(
  'opens only the exact %s target diagnostic after refresh',
  async (alertKind, targetKind, id, state) => {
    const row = alert('77', false, { kind: alertKind, ref: id });
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: session() },
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
        body: page([row]),
      },
      {
        method: 'GET',
        path: '/admin/api/alerts/77',
        body: {
          alert: row,
          context_version: 1,
          occurred_facts: [],
          targets: [{ kind: targetKind, id, available: true, status: state }],
          current_state: [],
          related_logs: null,
          resolution_kind: '',
        },
      },
      {
        method: 'GET',
        path: `/admin/api/alerts/targets/${targetKind}/${id}`,
        body: {
          kind: targetKind,
          id,
          facts: [{ key: 'state', value: state }],
          related_issue_ids: [],
        },
      },
    ]);
    const rendered = await renderWithProviders(
      <>
        <AlertsPage />
        <LocationProbe />
      </>,
      {
        station: 'admin',
        role: 'admin',
        locale: 'en',
        route: `/alerts?resolved=false&alert_id=77&target_kind=${targetKind}&target_id=${id}`,
      },
    );
    const heading = await screen.findByRole('heading', {
      name: new RegExp(`Diagnostic details.*${id}`),
    });
    expect(heading).toBeVisible();
    expect(await within(heading.closest('.card')!).findByText(state)).toBeVisible();
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(
      `/admin/api/alerts/targets/${targetKind}/${id}`,
    );
    await rendered.user.click(screen.getByRole('button', { name: 'Close diagnostic' }));
    expect(screen.queryByRole('heading', { name: /Diagnostic details|Issue summary/ })).toBeNull();
    expect(screen.getByTestId('location-search')).not.toHaveTextContent('target_id=');
    const target = screen.getByText(new RegExp(`#${id}`)).closest('li');
    expect(target).not.toBeNull();
    await rendered.user.click(within(target!).getByRole('button', { name: 'Inspect here' }));
    expect(
      await screen.findByRole('heading', { name: new RegExp(`Diagnostic details.*${id}`) }),
    ).toBeVisible();
  },
);

it('shows only real retained issue references for an incomplete projection alert and keeps the user link', async () => {
  const issueID = 'iss_' + 'A'.repeat(22);
  const row = alert('78', false, {
    kind: 'issue_projection_incomplete',
    ref: '',
    subject_user_id: '42',
  });
  const fetchMock = installJsonFetchFixtures([
    { method: 'GET', path: '/admin/api/session', body: session() },
    {
      method: 'GET',
      path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
      body: page([row]),
    },
    {
      method: 'GET',
      path: '/admin/api/alerts/78',
      body: {
        alert: row,
        context_version: 1,
        occurred_facts: [],
        targets: [{ kind: 'user', id: '42', available: true, status: 'active' }],
        current_state: [],
        related_logs: null,
        resolution_kind: '',
      },
    },
    {
      method: 'GET',
      path: '/admin/api/alerts/targets/issue_user/42',
      body: {
        kind: 'issue_user',
        id: '42',
        facts: [
          { key: 'projection_phase', value: 'checkpointed' },
          { key: 'retained_issue_count', value: '1' },
        ],
        related_issue_ids: [issueID],
      },
    },
  ]);
  const rendered = await renderWithProviders(<AlertsPage />, {
    station: 'admin',
    role: 'admin',
    locale: 'en',
    route: '/alerts?resolved=false&alert_id=78&target_kind=issue_user&target_id=42',
  });
  expect(await screen.findByRole('link', { name: 'Open related page' })).toHaveAttribute(
    'href',
    '/users?user=42',
  );
  expect(await screen.findByText(issueID)).toBeVisible();
  expect(screen.getByText('Saved rebuild checkpoint')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Issue summary · User #42' })).toBeVisible();
  expect(screen.getByText(/User #42 · Not banned/)).toBeVisible();
  expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(
    '/admin/api/alerts/targets/issue_user/42',
  );
  await rendered.user.click(screen.getByRole('button', { name: 'Close diagnostic' }));
  expect(screen.queryByText(issueID)).toBeNull();
  await rendered.user.click(screen.getByRole('button', { name: 'Check issue records' }));
  expect(await screen.findByText(issueID)).toBeVisible();
});

it('does not reinterpret a normal user target as issue projection from crafted URL parameters', async () => {
  const row = alert('79', false, { kind: 'fetch_failed', subject_user_id: '42' });
  const fetchMock = installJsonFetchFixtures([
    { method: 'GET', path: '/admin/api/session', body: session() },
    {
      method: 'GET',
      path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
      body: page([row]),
    },
    {
      method: 'GET',
      path: '/admin/api/alerts/79',
      body: {
        alert: row,
        context_version: 1,
        occurred_facts: [],
        targets: [{ kind: 'user', id: '42', available: true, status: 'active' }],
        current_state: [],
        related_logs: null,
        resolution_kind: '',
      },
    },
  ]);
  await renderWithProviders(<AlertsPage />, {
    station: 'admin',
    role: 'admin',
    locale: 'en',
    route: '/alerts?resolved=false&alert_id=79&target_kind=issue_user&target_id=42',
  });
  expect(await screen.findByRole('link', { name: 'Open related page' })).toHaveAttribute(
    'href',
    '/users?user=42',
  );
  expect(screen.queryByRole('button', { name: 'Check issue records' })).toBeNull();
  expect(screen.queryByRole('heading', { name: /Diagnostic details|Issue summary/ })).toBeNull();
  expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain(
    '/admin/api/alerts/targets/issue_user/42',
  );
});

it('does not open a stale user target from a crafted projection diagnostic URL', async () => {
  const row = alert('80', false, {
    kind: 'issue_projection_incomplete',
    ref: '',
    subject_user_id: '42',
  });
  const fetchMock = installJsonFetchFixtures([
    { method: 'GET', path: '/admin/api/session', body: session() },
    {
      method: 'GET',
      path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
      body: page([row]),
    },
    {
      method: 'GET',
      path: '/admin/api/alerts/80',
      body: {
        alert: row,
        context_version: 1,
        occurred_facts: [],
        targets: [
          {
            kind: 'user',
            id: '42',
            available: false,
            status: 'missing',
            unavailable_reason: 'deleted',
          },
        ],
        current_state: [],
        related_logs: null,
        resolution_kind: '',
      },
    },
  ]);
  await renderWithProviders(<AlertsPage />, {
    station: 'admin',
    role: 'admin',
    locale: 'en',
    route: '/alerts?resolved=false&alert_id=80&target_kind=issue_user&target_id=42',
  });
  expect(
    (await screen.findByText(/User #42 · The object is no longer available/)).closest('li'),
  ).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Check issue records' })).toBeNull();
  expect(screen.queryByRole('heading', { name: /Diagnostic details|Issue summary/ })).toBeNull();
  expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain(
    '/admin/api/alerts/targets/issue_user/42',
  );
});

it('filters deletion alerts and resolves only selected unresolved rows', async () => {
  let bulkBody: unknown;
  let done = false;
  const snapshot = {
    user_id: '99',
    discord_id: '123456789012345678',
    general_balance: '-2.5',
    game_balance: '1',
    donation_credit: '0',
    sketch_paper: '0',
    sketch_brush: '0',
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = new URL(
      input instanceof Request ? input.url : String(input),
      window.location.origin,
    );
    if (target.pathname === '/admin/api/session') return jsonResponse(session());
    if (target.pathname === '/admin/api/alerts/resolve') {
      bulkBody = JSON.parse(String(init?.body));
      done = true;
      return jsonResponse({ resolved_count: 1 });
    }
    if (target.pathname === '/admin/api/alerts') {
      expect(target.searchParams.get('kind')).toBe('account_deleted');
      return jsonResponse(
        page(
          done ? [] : [alert('7', false, { kind: 'account_deleted', account_deletion: snapshot })],
        ),
      );
    }
    throw new Error('Unexpected request');
  });
  vi.stubGlobal('fetch', fetchMock);
  const rendered = await renderWithProviders(<AlertsPage />, {
    station: 'admin',
    role: 'admin',
    route: '/alerts?resolved=false&kind=account_deleted',
  });
  await rendered.user.click(
    await screen.findByText(rendered.i18n.t('admin.alerts.presentation.deletionSnapshot'), {
      selector: 'strong',
    }),
  );
  expect(await screen.findByText('123456789012345678')).toBeVisible();
  expect(screen.getByText('-2.5')).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole('checkbox', { name: 'Select alert 7' })).toBeEnabled(),
  );
  await rendered.user.click(screen.getByRole('checkbox', { name: 'Select alert 7' }));
  await rendered.user.click(screen.getByRole('button', { name: 'Resolve selected (1)' }));
  expect(bulkBody).toBeUndefined();
  await rendered.user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: rendered.i18n.t('admin.alerts.resolve'),
    }),
  );
  await waitFor(() => expect(bulkBody).toEqual({ ids: ['7'] }));
  await waitFor(() => expect(screen.queryByText('123456789012345678')).not.toBeInTheDocument());
});

it('renders current deletion snapshots with all filters and opens both retained details', async () => {
  const rows = [
    alert('9', false),
    alert('8', true, { kind: 'account_deleted', account_deletion: deletionSnapshots.v2 }),
    alert('7', false, { kind: 'account_deleted', account_deletion: deletionSnapshots.v1 }),
  ];
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const target = new URL(
      input instanceof Request ? input.url : String(input),
      window.location.origin,
    );
    if (target.pathname === '/admin/api/session') return jsonResponse(session());
    if (target.pathname === '/admin/api/alerts') {
      const resolved = target.searchParams.get('resolved');
      const kind = target.searchParams.get('kind');
      return jsonResponse(
        page(
          rows.filter(
            (row) =>
              (resolved === null || row.resolved === (resolved === 'true')) &&
              (kind === null || row.kind === kind),
          ),
        ),
      );
    }
    const selected = rows.find((row) => target.pathname === `/admin/api/alerts/${row.id}`);
    if (selected)
      return jsonResponse({
        alert: selected,
        context_version: 0,
        occurred_facts: [],
        targets: [
          { kind: 'deleted_account', id: selected.id, available: true, status: 'retained' },
        ],
        current_state: [],
        related_logs: null,
        resolution_kind: 'legacy',
      });
    throw new Error(`Unexpected request: ${target.pathname}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  const rendered = await renderWithProviders(<AlertsPage />, {
    station: 'admin',
    role: 'admin',
    route: '/alerts?resolved=all',
  });
  for (const summary of await screen.findAllByText(
    rendered.i18n.t('admin.alerts.presentation.deletionSnapshot'),
    { selector: 'strong' },
  ))
    await rendered.user.click(summary);
  expect(await screen.findByText(deletionSnapshots.v1.discord_id)).toBeVisible();
  expect(screen.getByText(deletionSnapshots.v2.discord_id)).toBeVisible();
  expect(screen.getByRole('checkbox', { name: 'Select alert 9' })).toBeVisible();
  expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(
    '/admin/api/alerts?page=1&page_size=20',
  );
  await rendered.user.selectOptions(
    screen.getByRole('combobox', { name: 'Alert type' }),
    'account_deleted',
  );
  await waitFor(() =>
    expect(screen.queryByRole('checkbox', { name: 'Select alert 9' })).not.toBeInTheDocument(),
  );
  for (const [id, snapshot] of [
    ['7', deletionSnapshots.v1],
    ['8', deletionSnapshots.v2],
  ] as const) {
    const row = screen.getByText(snapshot.discord_id).closest('tr');
    await rendered.user.click(within(row!).getByRole('button', { name: 'Details' }));
    expect(await screen.findByRole('heading', { name: `Alert details #${id}` })).toBeVisible();
    await rendered.user.click(screen.getByRole('button', { name: 'Close details' }));
  }
  await rendered.user.selectOptions(
    screen.getByRole('combobox', { name: 'Resolution status' }),
    'true',
  );
  await waitFor(() =>
    expect(screen.queryByText(deletionSnapshots.v1.discord_id)).not.toBeInTheDocument(),
  );
  expect(screen.getByText(deletionSnapshots.v2.discord_id)).toBeVisible();
  await rendered.user.selectOptions(
    screen.getByRole('combobox', { name: 'Resolution status' }),
    'false',
  );
  for (const summary of await screen.findAllByText(
    rendered.i18n.t('admin.alerts.presentation.deletionSnapshot'),
    { selector: 'strong' },
  ))
    await rendered.user.click(summary);
  expect(await screen.findByText(deletionSnapshots.v1.discord_id)).toBeVisible();
  await waitFor(() =>
    expect(screen.queryByText(deletionSnapshots.v2.discord_id)).not.toBeInTheDocument(),
  );
});
