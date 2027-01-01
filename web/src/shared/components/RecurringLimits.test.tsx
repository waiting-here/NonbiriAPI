import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAdminSession } from '../../admin/data';
import {
  beginManagementSessionRequest,
  clearStationSession,
  noteManagementSessionSuccess,
} from '@shared/charityManagement';
import { recurringLimitsKeys } from '@shared/operations/recurringLimits';
import { renderWithProviders } from '../../../test/unit/support';
import { RecurringLimits } from './RecurringLimits';
import { DisplayTimeContext } from './timeContextValue';

const RULE_ID = `qlr_${'A'.repeat(21)}Q`;
const U128_MAX = ((1n << 128n) - 1n).toString();
const ZONES = {
  version: 'go1.26.6-zoneinfo',
  zones: ['America/Los_Angeles', 'Europe/Berlin', 'UTC'],
};

type RequestLog = { path: string; init?: RequestInit };

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function rule(overrides: Record<string, unknown> = {}) {
  return {
    id: RULE_ID,
    mode: 'reset',
    interval: '5h',
    alignment: 'first_success',
    anchor_local: null,
    time_zone: 'UTC',
    week_starts_on: null,
    metric: 'calls',
    limit: '100',
    used: '90',
    reserved: '5',
    remaining: '5',
    state: 'limited',
    period_start: 1_800_000_000,
    period_end: 1_800_018_000,
    next_transition_at: 1_800_018_000,
    ...overrides,
  };
}

function response(
  overrides: { revision?: string; rules?: unknown[]; donationId?: string; keyId?: string } = {},
) {
  return {
    donation_id: overrides.donationId ?? '7',
    key_id: overrides.keyId ?? '8',
    donation_revision: overrides.revision ?? '9',
    server_now: 1_800_000_000,
    rules: overrides.rules ?? [rule()],
  };
}

type ReadResult = unknown | Response | Error;
type WriteResult = Response | Error;

function seedAdminSession(queryClient: QueryClient, username = 'fixture-admin') {
  const session = { admin: { username } } as const;
  const generation = beginManagementSessionRequest(queryClient, 'admin');
  if (!noteManagementSessionSuccess(queryClient, 'admin', session, generation)) {
    throw new Error('Could not seed the admin station session.');
  }
  queryClient.setQueryData(['admin', 'session'], session);
}

function AdminSessionFixture({ children }: { children: ReactNode }) {
  const session = useAdminSession();
  return session.data ? children : null;
}

function installQuotaFetch({
  role = 'admin',
  reads = [response()],
  zoneReads = [ZONES],
  writes = [jsonResponse({ donation_id: '7', key_id: '8', donation_revision: '10' })],
}: {
  role?: 'admin' | 'owner' | 'steward';
  reads?: ReadResult[];
  zoneReads?: ReadResult[];
  writes?: WriteResult[];
} = {}): { fetchMock: ReturnType<typeof vi.fn>; requests: RequestLog[] } {
  const base = role === 'admin' ? '/admin/api' : role === 'steward' ? '/api/steward' : '/api';
  const endpoint = `${base}/donations/7/keys/8/recurring-limits`;
  let readIndex = 0;
  let zoneReadIndex = 0;
  let writeIndex = 0;
  const requests: RequestLog[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    requests.push({ path, init });
    if (path === '/admin/api/session' && method === 'GET') {
      return jsonResponse({ admin: { username: 'fixture-admin' } });
    }
    if (path.includes('/time/recurrence?') && method === 'GET') {
      return jsonResponse({
        transitions: ['2027-01-31T03:00:01', '2027-02-28T03:00:01', '2027-03-31T03:00:01'].map(
          (local) => ({
            instant: Date.parse(`${local}Z`) / 1000,
            local,
            time_zone: 'UTC',
            offset_seconds: 0,
            adjustment: 'none',
          }),
        ),
      });
    }
    if (path === `${role === 'steward' ? '/api' : base}/time-zones` && method === 'GET') {
      const value = zoneReads[Math.min(zoneReadIndex++, zoneReads.length - 1)];
      if (value instanceof Response) return value;
      if (value instanceof Error) throw value;
      return jsonResponse(value);
    }
    if (path === endpoint && method === 'GET') {
      const value = reads[Math.min(readIndex++, reads.length - 1)];
      if (value instanceof Response) return value;
      if (value instanceof Error) throw value;
      return jsonResponse(value);
    }
    if (path === endpoint && method === 'PUT') {
      const result = writes[Math.min(writeIndex++, writes.length - 1)];
      if (result instanceof Error) throw result;
      return result;
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, requests };
}

function putRequests(requests: readonly RequestLog[]): RequestLog[] {
  return requests.filter(({ init }) => init?.method === 'PUT');
}

function getDetailRequests(requests: readonly RequestLog[]): RequestLog[] {
  return requests.filter(
    ({ path, init }) => path.endsWith('/recurring-limits') && (init?.method ?? 'GET') === 'GET',
  );
}

async function renderAdmin(
  props: Partial<ComponentProps<typeof RecurringLimits>> = {},
  options: { locale?: 'en' | 'zh' } = {},
) {
  const rendered = await renderWithProviders(
    <AdminSessionFixture>
      <RecurringLimits role="admin" donationId="7" keyId="8" accountId="account-a" {...props} />
    </AdminSessionFixture>,
    { station: 'admin', role: 'admin', locale: options.locale ?? 'en' },
  );
  return rendered;
}

afterEach(() => vi.unstubAllGlobals());

describe('RecurringLimits', () => {
  it('keeps the draft on a failed refresh and retries just the rule read', async () => {
    const fail = () =>
      jsonResponse({ error: { code: 'internal', message: 'private upstream text' } }, 503);
    const { requests } = installQuotaFetch({
      reads: [
        response(),
        fail(),
        fail(),
        response({ revision: '10', rules: [rule({ used: '92', remaining: '3' })] }),
      ],
      writes: [jsonResponse({ donation_id: '7', key_id: '8', donation_revision: '11' })],
    });
    const { user, queryClient } = await renderAdmin();
    const limit = await screen.findByLabelText('Limit');
    const save = screen.getByRole('button', { name: 'Save recurring limits' });
    fireEvent.change(limit, { target: { value: '123' } });
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: recurringLimitsKeys.root('admin', 'account-a'),
      });
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('last successful read');
    expect(alert).not.toHaveTextContent('private upstream text');
    expect(limit).toHaveValue('123');
    expect(save).toBeDisabled();
    fireEvent.submit(save.closest('form')!);
    expect(putRequests(requests)).toHaveLength(0);
    const retry = within(alert).getByRole('button', { name: 'Retry' });
    await user.click(retry);
    await waitFor(() => expect(retry).toHaveFocus());
    expect(getDetailRequests(requests)).toHaveLength(3);
    fireEvent.change(limit, { target: { value: '125' } });
    await user.click(retry);
    await waitFor(() => expect(alert).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Recurring charity limits' })).toHaveFocus();
    expect(limit).toHaveValue('125');
    expect(getDetailRequests(requests)).toHaveLength(4);
    expect(putRequests(requests)).toHaveLength(0);
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(putRequests(requests)).toHaveLength(1));
    expect(JSON.parse(String(putRequests(requests)[0].init?.body))).toMatchObject({
      expected_revision: '10',
      rules: [{ limit: '125' }],
    });
  });

  it('waits for reconnection on retry and leaves focus on an edited limit', async () => {
    const { requests } = installQuotaFetch({
      reads: [
        response(),
        jsonResponse({ error: { code: 'internal' } }, 503),
        response({ revision: '10' }),
      ],
    });
    const { user, queryClient } = await renderAdmin();
    const limit = await screen.findByLabelText('Limit');
    fireEvent.change(limit, { target: { value: '120' } });
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: recurringLimitsKeys.root('admin', 'account-a'),
      });
    });
    const retry = await screen.findByRole('button', { name: 'Retry' });
    try {
      onlineManager.setOnline(false);
      await user.click(retry);
      await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'));
      expect(screen.getByRole('alert')).toHaveTextContent('when you reconnect');
      await user.click(retry);
      expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeDisabled();
      expect(getDetailRequests(requests)).toHaveLength(2);
      await user.click(limit);
      fireEvent.change(limit, { target: { value: '125' } });
      await act(async () => onlineManager.setOnline(true));
      await waitFor(() => expect(retry).not.toBeInTheDocument());
      expect(limit).toHaveFocus();
      expect(limit).toHaveValue('125');
      expect(getDetailRequests(requests)).toHaveLength(3);
      expect(putRequests(requests)).toHaveLength(0);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('lets the owner refresh stale usage without exposing any write controls', async () => {
    const { requests } = installQuotaFetch({
      role: 'owner',
      reads: [
        response(),
        jsonResponse({ error: { code: 'internal' } }, 503),
        response({ revision: '10', rules: [rule({ limit: '120', remaining: '25' })] }),
      ],
    });
    const { user, queryClient } = await renderWithProviders(
      <RecurringLimits role="owner" donationId="7" keyId="8" accountId="account-a" />,
      { station: 'user', role: 'user', locale: 'zh' },
    );
    await screen.findByRole('progressbar');
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: recurringLimitsKeys.root('owner', 'account-a'),
      });
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('上次读取');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    await user.click(within(alert).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(alert).not.toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole('progressbar')).toHaveAttribute(
        'aria-valuetext',
        expect.stringContaining('25次'),
      ),
    );
    expect(getDetailRequests(requests)).toHaveLength(3);
    expect(putRequests(requests)).toHaveLength(0);
  });

  it('retains the rule fold when refreshing usage and opens new rule IDs', async () => {
    const nextId = 'qlr_' + 'B'.repeat(21) + 'Q';
    const { requests } = installQuotaFetch({
      reads: [
        response(),
        response({
          revision: '10',
          rules: [
            rule({ limit: '101', remaining: '6' }),
            rule({ id: nextId, limit: '102', remaining: '7' }),
          ],
        }),
      ],
    });
    const { user, queryClient } = await renderAdmin();
    const first = await screen.findByRole('button', { name: /^Collapse.*Rule 1/i });
    await user.click(first);
    expect(first).toHaveAttribute('aria-expanded', 'false');
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: recurringLimitsKeys.root('admin', 'account-a'),
      });
    });
    await screen.findByRole('button', { name: /^Collapse.*Rule 2/i });
    expect(getDetailRequests(requests)).toHaveLength(2);
    expect(first).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByLabelText('Limit')).toHaveValue('102');
    await user.click(first);
    expect(screen.getAllByLabelText('Limit')[0]).toHaveValue('101');
  });

  it('leaves the post-save read to the receipt retry when the editor is reopened', async () => {
    const { requests } = installQuotaFetch({
      reads: [
        response(),
        jsonResponse({ error: { code: 'internal' } }, 503),
        response({ revision: '10', rules: [rule({ limit: '104', remaining: '9' })] }),
      ],
    });
    const rendered = await renderAdmin();
    fireEvent.change(await screen.findByLabelText('Limit'), { target: { value: '104' } });
    await rendered.user.click(screen.getByRole('button', { name: 'Save recurring limits' }));
    const retry = await screen.findByRole('button', { name: 'Reload current server rules' });
    for (const visible of [false, true]) {
      rendered.rerender(
        <AdminSessionFixture>
          <RecurringLimits
            role="admin"
            donationId="7"
            keyId="8"
            accountId="account-a"
            visible={visible}
          />
        </AdminSessionFixture>,
      );
    }
    expect(getDetailRequests(requests)).toHaveLength(2);
    await rendered.user.click(retry);
    await waitFor(() => expect(retry).not.toBeInTheDocument());
    expect(getDetailRequests(requests)).toHaveLength(3);
    expect(putRequests(requests)).toHaveLength(1);
  });

  it('defers an invalidated reset preview while the rule is collapsed', async () => {
    const { requests } = installQuotaFetch({
      reads: [
        response({
          rules: [
            rule({
              interval: 'month',
              alignment: 'exact_time',
              anchor_local: '2027-01-31T03:00:01',
            }),
          ],
        }),
      ],
    });
    const { user, queryClient } = await renderAdmin();
    const previews = () => requests.filter(({ path }) => path.includes('/time/recurrence?'));
    const first = (_: string, element: Element | null) =>
      element?.tagName === 'LI' && element.textContent === '2027-01-31 03:00:01 (UTC+00:00)';
    await screen.findByText(first);
    expect(previews()).toHaveLength(1);
    const toggle = screen.getByRole('button', { name: /^Collapse.*Rule 1/i });
    await user.click(toggle);
    expect(screen.queryByText(first)).not.toBeInTheDocument();
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['admin', 'quota-recurrence'] });
    });
    expect(previews()).toHaveLength(1);
    await user.click(toggle);
    await waitFor(() => expect(previews()).toHaveLength(2));
    await screen.findByText(first);
  });

  it.each(['read', 'save'] as const)(
    'keeps other steward actions available after a quota %s refusal',
    async (phase) => {
      const rejected = jsonResponse(
        { error: { code: 'steward_permission_denied', message: 'Permission denied.' } },
        403,
      );
      const { requests } = installQuotaFetch({
        role: 'steward',
        reads: phase === 'read' ? [rejected] : [response()],
        writes: [rejected],
      });
      const lost = vi.fn();
      const view = await renderWithProviders(
        <RecurringLimits
          role="steward"
          donationId="7"
          keyId="8"
          accountId="3"
          onCapabilityLoss={lost}
        />,
        { station: 'user', locale: 'en' },
      );
      const recheck = vi.spyOn(view.queryClient, 'invalidateQueries');
      view.queryClient.setQueryData(['user', 'session'], {
        user: { id: '3', username: 'fixture', effective_level: 5 },
      });
      if (phase === 'save') {
        const field = await screen.findByLabelText('Limit', { selector: 'input' });
        fireEvent.change(field, { target: { value: '101' } });
        await view.user.click(screen.getByRole('button', { name: 'Save recurring limits' }));
        await waitFor(() => expect(putRequests(requests)).toHaveLength(1));
      }
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'View and edit recurring and per-model quotas',
      );
      expect(lost).not.toHaveBeenCalled();
      expect(getDetailRequests(requests)).toHaveLength(1);
      expect(screen.queryByRole('button')).toBeNull();
      expect(view.queryClient.getQueryState(['user', 'session'])?.isInvalidated).toBe(true);
      expect(
        recheck.mock.calls.filter(([options]) => options?.queryKey?.[1] === 'session'),
      ).toHaveLength(1);
    },
  );

  it('shows a local example only for a complete server time zone', async () => {
    const { requests } = installQuotaFetch({
      zoneReads: [{ ...ZONES, zones: ['Asia/Kolkata', 'Mars/Phobos', 'UTC'] }],
    });
    await renderAdmin();
    const field = await screen.findByRole('combobox', { name: 'Time zone' });
    const save = screen.getByRole('button', { name: 'Save recurring limits' });
    await waitFor(() => expect(field).toHaveAccessibleDescription(/UTC · current offset UTC/));
    for (const value of ['', 'Asia/Kol', 'Asia/Tokyo', 'Unknown/City']) {
      fireEvent.change(field, { target: { value } });
      expect(field).toHaveValue(value);
      expect(field).toHaveAccessibleDescription(
        'Choose a time zone from the list to see local time.',
      );
      expect(save).toBeDisabled();
    }
    fireEvent.change(field, { target: { value: 'Asia/Kolkata' } });
    expect(field).toHaveAccessibleDescription(
      /Asia\/Kolkata · current offset UTC\+5:30 · local example/,
    );
    expect(save).toBeEnabled();
    fireEvent.change(field, { target: { value: 'Mars/Phobos' } });
    expect(field).toHaveAccessibleDescription('Mars/Phobos · This browser cannot show local time.');
    expect(save).toBeEnabled();
    expect(putRequests(requests)).toHaveLength(0);
  });

  it('closes a rule timezone portal when its ancestor donation read becomes locked', async () => {
    const { requests } = installQuotaFetch();
    const rendered = await renderAdmin();
    const zone = await screen.findByRole('combobox', { name: 'Time zone' });
    await rendered.user.clear(zone);
    await rendered.user.type(zone, 'U');
    await rendered.user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: 'UTC' })).toBeVisible();
    rendered.rerender(
      <AdminSessionFixture>
        <RecurringLimits role="admin" donationId="7" keyId="8" accountId="account-a" disabled />
      </AdminSessionFixture>,
    );
    expect(zone).toBeDisabled();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await rendered.user.keyboard('{Enter}');
    expect(zone).toHaveValue('U');
    expect(putRequests(requests)).toHaveLength(0);
  });

  it('previews exact resets in the rule zone and saves the original second-precision anchor', async () => {
    const { requests } = installQuotaFetch({
      reads: [
        response({
          rules: [
            rule({
              interval: 'month',
              alignment: 'exact_time',
              anchor_local: '2027-01-31T03:00:01',
            }),
          ],
        }),
      ],
    });
    await renderAdmin();
    await screen.findByText('Next three resets');
    const preview = (await screen.findByText('2027-01-31')).closest('li')!;
    expect(preview).toBeVisible();
    expect(preview.textContent).toBe('2027-01-31 03:00:01 (UTC+00:00)');
    await waitFor(() =>
      expect(requests.some(({ path }) => path.includes('/admin/api/time/recurrence?'))).toBe(true),
    );
    const anchor = screen.getByLabelText('Reset date and time');
    expect((anchor as HTMLInputElement).value).toMatch(/^2027-01-31T03:00:01(?:\.000)?$/);
    fireEvent.change(screen.getByLabelText('Limit', { selector: 'input' }), {
      target: { value: '101' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save recurring limits' }));
    await waitFor(() => expect(putRequests(requests)).toHaveLength(1));
    const payload = JSON.parse(String(putRequests(requests)[0]?.init?.body));
    expect(payload.rules[0]).toMatchObject({
      alignment: 'exact_time',
      anchor_local: '2027-01-31T03:00:01',
      time_zone: 'UTC',
      week_starts_on: null,
    });
  });

  it.each(['en', 'zh'] as const)(
    'asks for the reset date and time when exact alignment has no anchor (%s)',
    async (locale) => {
      const { requests } = installQuotaFetch({
        reads: [response({ rules: [rule({ interval: 'month' })] })],
      });
      await renderAdmin({}, { locale });
      fireEvent.change(await screen.findByLabelText(locale === 'en' ? 'Starts at' : '起算方式'), {
        target: { value: 'exact_time' },
      });
      await screen.findByText(
        locale === 'en' ? 'Enter the reset date and time.' : '请填写刷新日期与时间。',
      );
      expect(
        screen.getByRole('button', {
          name: locale === 'en' ? 'Save recurring limits' : '保存循环限量',
        }),
      ).toBeDisabled();
      expect(putRequests(requests)).toHaveLength(0);
      expect(requests.some(({ path }) => path.includes('/time/recurrence?'))).toBe(false);
    },
  );

  it('shows an exact recurrence preview to the read-only key owner', async () => {
    const { requests } = installQuotaFetch({
      role: 'owner',
      reads: [
        response({
          rules: [
            rule({
              interval: 'month',
              alignment: 'exact_time',
              anchor_local: '2027-01-31T03:00:01',
            }),
          ],
        }),
      ],
    });
    await renderWithProviders(
      <RecurringLimits role="owner" donationId="7" keyId="8" accountId="account-a" />,
      { station: 'user', role: 'user', locale: 'en' },
    );
    await screen.findByText('Next three resets');
    await waitFor(() =>
      expect(requests.some(({ path }) => path.includes('/api/time/recurrence?'))).toBe(true),
    );
    expect(screen.queryByRole('button', { name: 'Save recurring limits' })).toBeNull();
  });
  for (const locale of ['en', 'zh'] as const) {
    for (const mode of ['reset', 'sliding'] as const) {
      it(`renders all five recurring measures in ${locale} for ${mode} usage and collapsed summaries`, async () => {
        const cases = [
          {
            metric: 'calls',
            values: ['1,234 calls', '56 calls', '831,210 calls', '832,500 calls'],
            zh: ['1,234次', '56次', '831,210次', '832,500次'],
          },
          {
            metric: 'tokens',
            values: ['1,234 tokens', '56 tokens', '831,210 tokens', '832,500 tokens'],
            zh: ['1,234 Token', '56 Token', '831,210 Token', '832,500 Token'],
          },
          {
            metric: 'input_tokens',
            values: ['1,234 tokens', '56 tokens', '831,210 tokens', '832,500 tokens'],
            zh: ['1,234 Token', '56 Token', '831,210 Token', '832,500 Token'],
          },
          {
            metric: 'output_tokens',
            values: ['1,234 tokens', '56 tokens', '831,210 tokens', '832,500 tokens'],
            zh: ['1,234 Token', '56 Token', '831,210 Token', '832,500 Token'],
          },
          {
            metric: 'credits',
            values: [
              '1,234.012 credits',
              '56.003 credits',
              '831,210.108 credits',
              '832,500.123 credits',
            ],
            zh: ['1,234.012积分', '56.003积分', '831,210.108积分', '832,500.123积分'],
          },
        ];
        installQuotaFetch({
          role: 'owner',
          reads: [
            response({
              rules: cases.map(({ metric }, index) =>
                rule({
                  id: `qlr_${String(index).repeat(21)}Q`,
                  metric,
                  mode,
                  interval: '1h',
                  alignment: mode === 'sliding' ? null : 'first_success',
                  limit: metric === 'credits' ? '832500.123' : '832500',
                  used: metric === 'credits' ? '1234.012' : '1234',
                  reserved: metric === 'credits' ? '56.003' : '56',
                  remaining: metric === 'credits' ? '831210.108' : '831210',
                  state: 'available',
                  period_start: mode === 'sliding' ? null : 1_800_000_000,
                  period_end: mode === 'sliding' ? null : 1_800_003_600,
                  next_transition_at: 1_800_003_600,
                }),
              ),
            }),
          ],
        });
        const { container } = await renderWithProviders(
          <RecurringLimits role="owner" donationId="7" keyId="8" accountId="account-a" />,
          { station: 'user', role: 'user', locale },
        );
        await waitFor(() =>
          expect(container.querySelectorAll('.recurring-limits__rule')).toHaveLength(5),
        );
        const cards = container.querySelectorAll('.recurring-limits__rule');
        cases.forEach(({ values, zh }, index) => {
          const card = cards[index] as HTMLElement;
          const expected = locale === 'zh' ? zh : values;
          expect(
            Array.from(
              card.querySelectorAll('.recurring-limits__metrics dd'),
              (node) => node.textContent,
            ),
          ).toEqual(expected);
          const progress = within(card).getByRole('progressbar');
          expect(progress).toHaveAttribute('aria-valuenow', '0.15');
          for (const value of expected.slice(0, 3))
            expect(progress.getAttribute('aria-valuetext')).toContain(value);
          const toggle = within(card).getByRole('button');
          for (const value of [expected[0]!, expected[3]!]) expect(toggle).toHaveTextContent(value);
          fireEvent.click(toggle);
          expect(toggle).toHaveAttribute('aria-expanded', 'false');
          expect(card.querySelector('.recurring-limits__metrics')).toBeNull();
          for (const value of [expected[0]!, expected[3]!]) expect(toggle).toHaveTextContent(value);
        });
      });
    }

    it(`keeps units and pending reservations when the server rotates a period in ${locale}`, async () => {
      const input = rule({
        metric: 'input_tokens',
        interval: '1h',
        limit: '832500',
        used: '1234',
        reserved: '56',
        remaining: '831210',
        state: 'available',
      });
      const credits = rule({
        id: `qlr_${'B'.repeat(21)}Q`,
        metric: 'credits',
        interval: '1h',
        limit: '832500.123',
        used: '1234.012',
        reserved: '56.003',
        remaining: '831210.108',
        state: 'available',
      });
      const rotated = [input, credits].map((entry) => ({
        ...entry,
        used: '0',
        remaining: entry.metric === 'credits' ? '832444.12' : '832444',
        state: 'waiting_first_success',
        period_start: null,
        period_end: null,
        next_transition_at: null,
      }));
      installQuotaFetch({
        role: 'owner',
        reads: [
          response({ rules: [input, credits] }),
          { ...response({ rules: rotated }), server_now: 1_800_003_600 },
        ],
      });
      const { container, queryClient } = await renderWithProviders(
        <RecurringLimits role="owner" donationId="7" keyId="8" accountId="account-a" />,
        { station: 'user', role: 'user', locale },
      );
      const expectedUsed = locale === 'zh' ? '1,234 Token' : '1,234 tokens';
      await waitFor(() =>
        expect(container.querySelector('.recurring-limits__metrics dd')).toHaveTextContent(
          expectedUsed,
        ),
      );
      await act(async () => {
        await queryClient.invalidateQueries({
          queryKey: recurringLimitsKeys.detail('owner', 'account-a', '7', '8'),
        });
      });
      const expected =
        locale === 'zh'
          ? [
              '0 Token',
              '56 Token',
              '832,444 Token',
              '832,500 Token',
              '0积分',
              '56.003积分',
              '832,444.12积分',
              '832,500.123积分',
            ]
          : [
              '0 tokens',
              '56 tokens',
              '832,444 tokens',
              '832,500 tokens',
              '0 credits',
              '56.003 credits',
              '832,444.12 credits',
              '832,500.123 credits',
            ];
      await waitFor(() =>
        expect(
          Array.from(
            container.querySelectorAll('.recurring-limits__metrics dd'),
            (node) => node.textContent,
          ),
        ).toEqual(expected),
      );
      const summaries = container.querySelectorAll('.recurring-limits__summary-text');
      expect(summaries[0]).toHaveTextContent(expected[0]!);
      expect(summaries[0]).toHaveTextContent(expected[3]!);
      expect(summaries[1]).toHaveTextContent(expected[4]!);
      expect(summaries[1]).toHaveTextContent(expected[7]!);
    });

    it(`renders the one-hour input-token rule before its first success in ${locale}`, async () => {
      installQuotaFetch({
        role: 'owner',
        reads: [
          response({
            rules: [
              rule({
                metric: 'input_tokens',
                interval: '1h',
                time_zone: 'America/Indianapolis',
                limit: '832500',
                used: '0',
                reserved: '0',
                remaining: '832500',
                state: 'waiting_first_success',
                period_start: null,
                period_end: null,
                next_transition_at: null,
              }),
            ],
          }),
        ],
      });
      const { container } = await renderWithProviders(
        <RecurringLimits role="owner" donationId="7" keyId="8" accountId="account-a" />,
        { station: 'user', role: 'user', locale },
      );
      const expected =
        locale === 'zh'
          ? ['0 Token', '0 Token', '832,500 Token', '832,500 Token']
          : ['0 tokens', '0 tokens', '832,500 tokens', '832,500 tokens'];
      await waitFor(() =>
        expect(
          Array.from(
            container.querySelectorAll('.recurring-limits__metrics dd'),
            (node) => node.textContent,
          ),
        ).toEqual(expected),
      );
      expect(container.querySelector('.recurring-limits__summary-text')).toHaveTextContent(
        expected[2]!,
      );
      expect(container.querySelector('.recurring-limits__summary-text')).not.toHaveTextContent(
        locale === 'zh' ? '积分' : 'credits',
      );
      expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
      expect(
        screen.getByText(
          locale === 'zh'
            ? '等待首次成功公益调用；发送或 HTTP 头都不会启动此周期。'
            : 'Waiting for the first successful charity call. A dispatch or HTTP header does not start this period.',
        ),
      ).toBeInTheDocument();
    });

    it(`keeps the server usage unit while editing a different measure in ${locale}`, async () => {
      installQuotaFetch({
        reads: [
          response({
            rules: [
              rule({
                metric: 'input_tokens',
                limit: '832500',
                used: '1234',
                reserved: '56',
                remaining: '831210',
              }),
            ],
          }),
        ],
      });
      const { container } = await renderAdmin({}, { locale });
      const metricSelect = await screen.findByLabelText(locale === 'zh' ? '计量维度' : 'Measure');
      for (const metric of ['credits', 'calls', 'output_tokens']) {
        fireEvent.change(metricSelect, { target: { value: metric } });
        const limit =
          locale === 'zh'
            ? metric === 'credits'
              ? '832,500积分'
              : metric === 'calls'
                ? '832,500次'
                : '832,500 Token'
            : metric === 'credits'
              ? '832,500 credits'
              : metric === 'calls'
                ? '832,500 calls'
                : '832,500 tokens';
        expect(container.querySelector('.recurring-limits__summary-text')).toHaveTextContent(limit);
        const used = locale === 'zh' ? '1,234 Token' : '1,234 tokens';
        expect(container.querySelector('.recurring-limits__summary-text')).toHaveTextContent(used);
        expect(container.querySelector('.recurring-limits__metrics dd')).toHaveTextContent(used);
        expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toContain(used);
      }
    });
  }

  it('renders U128 usage and limit strings without numeric truncation', async () => {
    installQuotaFetch({
      role: 'owner',
      reads: [
        response({
          rules: [
            rule({
              limit: U128_MAX,
              used: U128_MAX,
              reserved: '0',
              remaining: '0',
            }),
          ],
        }),
      ],
    });

    await renderWithProviders(
      <RecurringLimits role="owner" donationId="7" keyId="8" accountId="account-a" />,
      { station: 'user', role: 'user', locale: 'en' },
    );

    await screen.findByRole('heading', { name: 'Recurring charity limits' });
    await waitFor(() => expect(screen.getAllByTitle(U128_MAX)).toHaveLength(2));
    const amount = `${U128_MAX.replace(/\B(?=(\d{3})+(?!\d))/g, ',')} calls`;
    expect(screen.getAllByText(amount, { selector: 'dd' })).toHaveLength(2);
    const toggle = screen.getByRole('button', { name: /Collapse rule/ });
    expect(toggle).toHaveTextContent(`${amount} / ${amount}`);
    expect(toggle.getAttribute('aria-label')).toContain(`${amount} / ${amount}`);
    expect(screen.queryByRole('button', { name: 'Save recurring limits' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move up' })).not.toBeInTheDocument();
  });

  it('keeps owner views read-only and selects the Chinese copy when requested', async () => {
    installQuotaFetch({ role: 'owner' });

    await renderWithProviders(
      <RecurringLimits role="owner" donationId="7" keyId="8" accountId="account-a" />,
      { station: 'user', role: 'user', locale: 'zh' },
    );

    expect(await screen.findByRole('heading', { name: '公益循环限量' })).toBeVisible();
    expect(screen.getByText('当前密钥所有者只能查看。')).toBeVisible();
    expect(screen.getByRole('button', { name: /次 \/ 100次/ })).toHaveTextContent(/次 \/ 100次/);
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuetext',
      expect.stringContaining('在途预留: 5次'),
    );
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuetext',
      expect.stringContaining('剩余: 5次'),
    );
    expect(screen.getByText(/此周期从所选时区内首次成功公益调用开始/)).toBeVisible();
    expect(screen.queryByText('刷新时间按规则所选时区的日历计算。')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '保存循环限量' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '添加循环规则' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除规则' })).not.toBeInTheDocument();
  });

  it('keeps terminal or expired admin views on the role-specific read path', async () => {
    const { requests } = installQuotaFetch();

    await renderAdmin({ readOnly: true });

    expect(await screen.findByRole('heading', { name: 'Recurring charity limits' })).toBeVisible();
    expect(
      screen.getByText(
        'This donation key is terminal or expired; recurring limits can no longer be changed.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save recurring limits' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add recurring rule' })).not.toBeInTheDocument();
    expect(getDetailRequests(requests)).toHaveLength(1);
    expect(getDetailRequests(requests)[0]?.path).toBe(
      '/admin/api/donations/7/keys/8/recurring-limits',
    );
    expect(requests.some(({ path }) => path.endsWith('/time-zones'))).toBe(false);
  });

  it('keeps a rule in reach through insertion, repeated moves and deletion', async () => {
    const { requests } = installQuotaFetch();
    const { user } = await renderAdmin();
    const add = await screen.findByRole('button', { name: 'Add recurring rule' });
    const summary = (n: number) =>
      screen.getByRole('button', { name: new RegExp(`^(Expand|Collapse) rule: Rule ${n} `) });
    const action = (name: string, i: number) => screen.getAllByRole('button', { name })[i]!;
    const first = summary(1);
    await user.click(screen.getByRole('button', { name: '+ Daily reset' }));
    expect(summary(2)).toHaveFocus();
    const daily = summary(2);
    await user.click(daily);
    await user.click(add);
    const last = summary(3);
    expect(last).toHaveFocus();
    await user.type(screen.getAllByLabelText('Limit').at(-1)!, '77');
    const move = action('Move up', 2);
    await user.click(move);
    expect(move).toHaveFocus();
    expect(summary(2)).toBe(last);
    await user.keyboard('{Enter}');
    expect(summary(1)).toBe(last);
    expect(last).toHaveFocus();
    expect(screen.getAllByLabelText('Limit')[0]).toHaveValue('77');
    expect(daily).toHaveAttribute('aria-expanded', 'false');

    await user.click(action('Delete rule', 1));
    expect(first).not.toBeInTheDocument();
    expect(daily).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(daily).toHaveAttribute('aria-expanded', 'true');
    await user.click(action('Delete rule', 1));
    expect(last).toHaveFocus();
    expect(screen.getByLabelText('Limit')).toHaveValue('77');
    await user.click(action('Delete rule', 0));
    expect(add).toHaveFocus();
    expect(putRequests(requests)).toHaveLength(0);
  });

  it('follows the last preset even as the action is disabled by the rule cap', async () => {
    const rules = Array.from({ length: 15 }, (_, i) =>
      rule({ id: `qlr_${String.fromCharCode(65 + i).repeat(21)}Q` }),
    );
    const { requests } = installQuotaFetch({ reads: [response({ rules })] });
    const { user, container } = await renderAdmin({}, { locale: 'zh' });
    const cards = () => container.querySelectorAll<HTMLElement>('.recurring-limits__rule');
    await waitFor(() => expect(cards()).toHaveLength(15));
    const toolbar = container.querySelector<HTMLElement>('.recurring-limits__toolbar')!;
    const weekly = within(toolbar).getByRole('button', { name: '+ 每周重置' });
    await user.click(weekly);
    expect(weekly).toBeDisabled();
    expect(cards()).toHaveLength(16);
    const added = cards()[15]!;
    const last = within(added).getByRole('button', { name: /^收起规则: 规则 16 / });
    expect(last).toHaveFocus();
    await user.click(within(added).getByRole('button', { name: '上移' }));
    expect(cards()[14]).toBe(added);
    expect(last).toHaveAccessibleName(/^收起规则: 规则 15 /);
    await user.click(within(added).getByRole('button', { name: '下移' }));
    expect(cards()[15]).toBe(added);
    expect(last).toHaveAccessibleName(/^收起规则: 规则 16 /);
    expect(last).toHaveFocus();
    expect(putRequests(requests)).toHaveLength(0);
  });

  it('labels unsaved rules and empty comparison collections clearly', async () => {
    installQuotaFetch({
      reads: [response({ rules: [] }), response({ revision: '10', rules: [] })],
      writes: [jsonResponse({ error: { code: 'conflict', message: 'stale revision' } }, 409)],
    });
    const rendered = await renderAdmin();
    await screen.findByRole('heading', { name: 'Recurring charity limits' });
    await rendered.user.click(screen.getByRole('button', { name: 'Add recurring rule' }));
    expect(screen.getByText('Unsaved new rule')).toBeVisible();
    const timeZone = screen.getByLabelText('Time zone');
    await rendered.user.clear(timeZone);
    await rendered.user.type(timeZone, 'UTC');
    await rendered.user.type(screen.getByLabelText('Limit'), '100');
    await rendered.user.click(screen.getByRole('button', { name: 'Save recurring limits' }));

    expect(await screen.findByText('The rules changed while you were editing.')).toBeVisible();
    expect(screen.getByText('No recurring rules are configured for this key.')).toBeVisible();
    expect(screen.getAllByText(/Unsaved new rule/).length).toBeGreaterThan(0);
  });

  it('compares the site offset at each end of a clock change', async () => {
    const start = Date.UTC(2026, 2, 8, 9, 0) / 1000;
    const end = start + 3600;
    installQuotaFetch({
      role: 'owner',
      reads: [
        response({
          rules: [
            rule({
              time_zone: 'America/Los_Angeles',
              interval: '1h',
              period_start: start,
              period_end: end,
              next_transition_at: end,
            }),
          ],
        }),
      ],
    });
    await renderWithProviders(
      <DisplayTimeContext.Provider value={{ mode: 'site', offset_minutes: -480 }}>
        <RecurringLimits role="owner" donationId="7" keyId="8" accountId="account-a" />
      </DisplayTimeContext.Provider>,
      { station: 'user', role: 'user', locale: 'en' },
    );
    const period = (await screen.findByText('Current period:')).closest('p')!;
    expect(period).toHaveTextContent('America/Los_Angeles UTC-8');
    expect(period).toHaveTextContent('America/Los_Angeles UTC-7');
    expect(period.textContent?.match(/Site time/g)).toHaveLength(1);
    expect(period).not.toHaveTextContent('Browser time');
  });

  it('does not duplicate UTC or an identical reference time', async () => {
    installQuotaFetch({ role: 'owner' });
    await renderWithProviders(
      <DisplayTimeContext.Provider value={{ mode: 'site', offset_minutes: 0 }}>
        <RecurringLimits role="owner" donationId="7" keyId="8" accountId="account-a" />
      </DisplayTimeContext.Provider>,
      { station: 'user', role: 'user', locale: 'en' },
    );
    const period = (await screen.findByText('Current period:')).closest('p')!;
    expect(period.textContent?.match(/\(UTC\)/g)).toHaveLength(2);
    expect(period).not.toHaveTextContent('Site time');
  });

  it('uses the actual calendar alignment copy and marks unsupported offsets explicitly', async () => {
    installQuotaFetch({
      role: 'owner',
      reads: [
        response({
          rules: [
            rule({
              interval: 'day',
              alignment: 'calendar',
              time_zone: 'Mars/Phobos',
              week_starts_on: null,
            }),
          ],
        }),
      ],
    });

    await renderWithProviders(
      <RecurringLimits role="owner" donationId="7" keyId="8" accountId="account-a" />,
      { station: 'user', role: 'user', locale: 'en' },
    );

    expect(await screen.findByRole('heading', { name: 'Recurring charity limits' })).toBeVisible();
    expect(
      screen.getByText(/This rule resets at calendar boundaries in the selected time zone/),
    ).toBeVisible();
    expect(
      screen.queryByText(/This period starts at the first successful charity call/),
    ).not.toBeInTheDocument();
    const period = screen.getByText('Current period:').closest('p')!;
    expect(period).toBeVisible();
    expect(period).toHaveTextContent('Mars/Phobos offset unavailable');
    expect(period).toHaveTextContent('2027-01-15 08:00:00 UTC');
    expect(period).not.toHaveTextContent('1800000000s');
  });

  it('reads and saves a one-hour reset rule in the exact English wire shape', async () => {
    const { requests } = installQuotaFetch({
      reads: [response({ rules: [rule({ interval: '1h' })] })],
    });
    const rendered = await renderAdmin();
    await screen.findByRole('heading', { name: 'Recurring charity limits' });

    const interval = await screen.findByLabelText('Period');
    expect(interval).toHaveValue('1h');
    expect(screen.queryByRole('option', { name: 'Calendar boundary' })).not.toBeInTheDocument();

    const limit = screen.getByLabelText('Limit');
    await rendered.user.clear(limit);
    await rendered.user.type(limit, '101');
    await rendered.user.click(screen.getByRole('button', { name: 'Save recurring limits' }));
    await waitFor(() => expect(screen.getByText('Recurring limits saved.')).toBeVisible());

    expect(JSON.parse(String(putRequests(requests)[0]?.init?.body))).toEqual({
      expected_revision: '9',
      rules: [
        {
          id: RULE_ID,
          mode: 'reset',
          interval: '1h',
          alignment: 'first_success',
          anchor_local: null,
          time_zone: 'UTC',
          week_starts_on: null,
          metric: 'calls',
          limit: '101',
        },
      ],
    });
  });

  it('keeps the 5h new-rule default and legalizes one-hour mode switches in Chinese', async () => {
    installQuotaFetch({ reads: [response({ rules: [] })] });
    const rendered = await renderAdmin({}, { locale: 'zh' });
    await screen.findByRole('heading', { name: '公益循环限量' });
    await rendered.user.click(screen.getByRole('button', { name: '添加循环规则' }));

    const interval = screen.getByLabelText('周期');
    const alignment = screen.getByLabelText('起算方式');
    expect(interval).toHaveValue('5h');
    expect(alignment).toHaveValue('first_success');
    expect(screen.getByRole('button', { name: /周期: 5 小时/ })).toHaveTextContent('周期: 5 小时');

    await rendered.user.selectOptions(interval, 'week');
    await rendered.user.selectOptions(alignment, 'calendar');
    expect(screen.getByLabelText('周起始日')).toHaveValue('1');

    await rendered.user.selectOptions(interval, '1h');
    expect(interval).toHaveValue('1h');
    expect(screen.getByLabelText('起算方式')).toHaveValue('first_success');
    expect(screen.queryByLabelText('周起始日')).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '自然边界' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /周期: 1 小时/ })).toHaveTextContent('周期: 1 小时');

    await rendered.user.selectOptions(screen.getByLabelText('模式'), 'sliding');
    expect(screen.queryByLabelText('起算方式')).not.toBeInTheDocument();
    await rendered.user.selectOptions(screen.getByLabelText('模式'), 'reset');
    expect(screen.getByLabelText('起算方式')).toHaveValue('first_success');
  });

  it('shows the read error and retry when the initial single-key GET fails', async () => {
    installQuotaFetch({
      reads: [
        jsonResponse({ error: { code: 'internal', message: 'temporary read failure' } }, 500),
        response(),
      ],
    });

    const rendered = await renderAdmin();
    expect(await screen.findByRole('heading', { name: 'Something went wrong' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    await rendered.user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Recurring charity limits' })).toBeVisible();
    expect(await screen.findByLabelText('Limit')).toHaveValue('100');
  });

  it('keeps the access-loss state visible after an owner GET revokes access', async () => {
    installQuotaFetch({
      role: 'owner',
      reads: [jsonResponse({ error: { code: 'unauthorized', message: 'signed out' } }, 401)],
    });

    await renderWithProviders(
      <RecurringLimits role="owner" donationId="7" keyId="8" accountId="account-a" />,
      { station: 'user', role: 'user', locale: 'en' },
    );

    expect(
      await screen.findByText(
        'Your session no longer has access to these recurring limits. Sign in again to continue.',
      ),
    ).toBeVisible();
  });

  it('offers a real retry when the editable time-zone registry GET fails', async () => {
    const { requests } = installQuotaFetch({
      zoneReads: [new Error('time-zone read failed'), ZONES],
    });
    const rendered = await renderAdmin();
    await screen.findByRole('heading', { name: 'Recurring charity limits' });
    expect(
      await screen.findByText('The time-zone registry is unavailable. Retry before saving.'),
    ).toBeVisible();
    await rendered.user.click(screen.getByRole('button', { name: 'Retry time-zone registry' }));
    await waitFor(() =>
      expect(
        screen.queryByText('The time-zone registry is unavailable. Retry before saving.'),
      ).not.toBeInTheDocument(),
    );
    expect(requests.filter(({ path }) => path === '/admin/api/time-zones')).toHaveLength(2);
  });

  it('shows only legal mode combinations and the structural impact before saving', async () => {
    installQuotaFetch();
    const rendered = await renderAdmin();
    await screen.findByRole('heading', { name: 'Recurring charity limits' });
    const mode = await screen.findByLabelText('Mode');
    const interval = screen.getByLabelText('Period');

    await rendered.user.selectOptions(mode, 'sliding');
    expect(screen.queryByLabelText('Starts at')).not.toBeInTheDocument();
    expect(
      screen.getByText(/Rule 1 changes structure and starts counting again from this save\./),
    ).toBeVisible();

    await rendered.user.selectOptions(mode, 'reset');
    await rendered.user.selectOptions(interval, 'week');
    await rendered.user.selectOptions(screen.getByLabelText('Starts at'), 'calendar');
    expect(screen.getByLabelText('Week starts on')).toHaveValue('1');
    expect(
      screen.getByText(/Rule 1 changes structure and starts counting again from this save\./),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeEnabled();

    const limit = screen.getByLabelText('Limit');
    await rendered.user.clear(limit);
    await rendered.user.type(limit, '150');
    expect(
      screen.getByText('Changing a limit keeps recorded usage and in-flight reservations.'),
    ).toBeVisible();
    expect(screen.getByText('Calls already sent keep their original rules.')).toBeVisible();
  });

  it('retains the exact payload and idempotency key for an unknown-result retry', async () => {
    const { requests } = installQuotaFetch({
      reads: [response(), response({ revision: '10', rules: [rule({ limit: '101' })] })],
      writes: [
        new Error('response lost'),
        jsonResponse({ donation_id: '7', key_id: '8', donation_revision: '10' }),
      ],
    });
    const rendered = await renderAdmin();
    await screen.findByRole('heading', { name: 'Recurring charity limits' });
    const limit = await screen.findByLabelText('Limit');
    await rendered.user.clear(limit);
    await rendered.user.type(limit, '101');
    await rendered.user.click(screen.getByRole('button', { name: 'Save recurring limits' }));

    expect(await screen.findByText('The save result is unknown.')).toBeVisible();
    expect(getDetailRequests(requests)).toHaveLength(1);
    expect(screen.getByLabelText('Limit')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeDisabled();
    fireEvent.submit(
      screen.getByRole('button', { name: 'Save recurring limits' }).closest('form')!,
    );
    expect(putRequests(requests)).toHaveLength(1);
    await rendered.user.click(screen.getByRole('button', { name: 'Retry the same save' }));
    await waitFor(() => expect(screen.getByText('Recurring limits saved.')).toBeVisible());

    const puts = putRequests(requests);
    expect(puts).toHaveLength(2);
    expect(new Headers(puts[0]?.init?.headers).get('Idempotency-Key')).toMatch(
      /^[A-Za-z0-9_-]{22}$/,
    );
    expect(new Headers(puts[1]?.init?.headers).get('Idempotency-Key')).toBe(
      new Headers(puts[0]?.init?.headers).get('Idempotency-Key'),
    );
    expect(puts.map(({ init }) => init?.body)).toEqual([
      JSON.stringify({
        expected_revision: '9',
        rules: [
          {
            id: RULE_ID,
            mode: 'reset',
            interval: '5h',
            alignment: 'first_success',
            anchor_local: null,
            time_zone: 'UTC',
            week_starts_on: null,
            metric: 'calls',
            limit: '101',
          },
        ],
      }),
      JSON.stringify({
        expected_revision: '9',
        rules: [
          {
            id: RULE_ID,
            mode: 'reset',
            interval: '5h',
            alignment: 'first_success',
            anchor_local: null,
            time_zone: 'UTC',
            week_starts_on: null,
            metric: 'calls',
            limit: '101',
          },
        ],
      }),
    ]);
  });

  it('keeps the success fact while requiring authority resynchronization after a GET failure', async () => {
    const { requests } = installQuotaFetch({
      reads: [
        response(),
        jsonResponse({ error: { code: 'internal', message: 'temporary read failure' } }, 502),
        response({ revision: '10', rules: [rule({ limit: '101' })] }),
        response({ revision: '11', rules: [rule({ limit: '102' })] }),
      ],
      writes: [
        jsonResponse({ donation_id: '7', key_id: '8', donation_revision: '10' }),
        jsonResponse({ donation_id: '7', key_id: '8', donation_revision: '11' }),
      ],
    });
    const onSaved = vi.fn();
    const rendered = await renderAdmin({ onSaved });
    await screen.findByRole('heading', { name: 'Recurring charity limits' });
    const limit = await screen.findByLabelText('Limit');
    await rendered.user.clear(limit);
    await rendered.user.type(limit, '101');
    await rendered.user.click(screen.getByRole('button', { name: 'Save recurring limits' }));

    expect(await screen.findByText('Recurring limits saved.')).toBeVisible();
    expect(await screen.findByText(/latest server state could not be confirmed/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeDisabled();
    expect(putRequests(requests)).toHaveLength(1);
    expect(getDetailRequests(requests)).toHaveLength(2);
    expect(onSaved).toHaveBeenCalledTimes(1);

    await rendered.user.click(screen.getByRole('button', { name: 'Reload current server rules' }));
    await waitFor(() => expect(getDetailRequests(requests)).toHaveLength(3));
    await waitFor(() => expect(screen.getByLabelText('Limit')).toHaveValue('101'));
    expect(
      screen.queryByText(/latest server state could not be confirmed/),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeDisabled();

    await rendered.user.clear(screen.getByLabelText('Limit'));
    await rendered.user.type(screen.getByLabelText('Limit'), '102');
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeEnabled();
    await rendered.user.click(screen.getByRole('button', { name: 'Save recurring limits' }));
    await waitFor(() => expect(putRequests(requests)).toHaveLength(2));
    expect(getDetailRequests(requests)).toHaveLength(4);
    expect(onSaved).toHaveBeenCalledTimes(2);
  });

  it('cancels a manual authority reload when logout precedes the old view unmount', async () => {
    const { requests } = installQuotaFetch({
      reads: [
        response(),
        jsonResponse({ error: { code: 'internal', message: 'temporary read failure' } }, 502),
        response({ revision: '10', rules: [rule({ limit: '101' })] }),
      ],
    });
    const onSaved = vi.fn();
    const rendered = await renderAdmin({ onSaved });
    const limit = await screen.findByLabelText('Limit');
    await rendered.user.clear(limit);
    await rendered.user.type(limit, '101');
    await rendered.user.click(screen.getByRole('button', { name: 'Save recurring limits' }));
    const reload = await screen.findByRole('button', { name: 'Reload current server rules' });
    expect(getDetailRequests(requests)).toHaveLength(2);
    expect(onSaved).toHaveBeenCalledTimes(1);
    let readsAfterLogout = 0;
    await act(async () => {
      clearStationSession(rendered.queryClient, 'admin');
      readsAfterLogout = getDetailRequests(requests).length;
      fireEvent.click(reload);
      expect(getDetailRequests(requests)).toHaveLength(readsAfterLogout);
      rendered.unmount();
      await Promise.resolve();
    });
    expect(rendered.queryClient.getQueryData(['admin', 'session'])).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Recurring charity limits' })).toBeNull();
    expect(getDetailRequests(requests)).toHaveLength(readsAfterLogout);
    expect(putRequests(requests)).toHaveLength(1);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('loads authority on 409 while preserving the local draft for review', async () => {
    const { requests } = installQuotaFetch({
      reads: [
        response(),
        response({
          revision: '10',
          rules: [
            rule({
              limit: '140',
              interval: 'week',
              alignment: 'calendar',
              time_zone: 'Europe/Berlin',
              week_starts_on: 3,
            }),
          ],
        }),
      ],
      writes: [jsonResponse({ error: { code: 'conflict', message: 'stale revision' } }, 409)],
    });
    const rendered = await renderAdmin();
    await screen.findByRole('heading', { name: 'Recurring charity limits' });
    const limit = await screen.findByLabelText('Limit');
    await rendered.user.clear(limit);
    await rendered.user.type(limit, '120');
    await rendered.user.click(screen.getByRole('button', { name: 'Save recurring limits' }));

    expect(await screen.findByText('The rules changed while you were editing.')).toBeVisible();
    expect(screen.getAllByText(/140 calls/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/120 calls/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Starts at: Calendar boundary/)).toBeVisible();
    expect(screen.queryByText(/Reset date and time:/)).not.toBeInTheDocument();
    expect(screen.getByText(/Time zone: Europe\/Berlin/)).toBeVisible();
    expect(screen.getByText(/Week starts on: Wednesday/)).toBeVisible();
    expect(limit).toHaveValue('120');
    expect(getDetailRequests(requests)).toHaveLength(2);
    expect(putRequests(requests)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
    fireEvent.submit(
      screen.getByRole('button', { name: 'Save recurring limits' }).closest('form')!,
    );
    expect(putRequests(requests)).toHaveLength(1);

    await rendered.user.click(screen.getByRole('button', { name: 'Keep my draft' }));
    expect(screen.queryByText('The rules changed while you were editing.')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Limit')).toHaveValue('120');
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeEnabled();
  });

  it('shows both local reset times when only the seconds differ in a conflict', async () => {
    const local = (seconds: string) => `2027-01-31T03:00:${seconds}`;
    const exact = (seconds: string) =>
      rule({ interval: 'month', alignment: 'exact_time', anchor_local: local(seconds) });
    const { requests } = installQuotaFetch({
      reads: [
        response({ rules: [exact('01')] }),
        response({ revision: '10', rules: [exact('02')] }),
      ],
      writes: [jsonResponse({ error: { code: 'conflict', message: 'stale revision' } }, 409)],
    });
    await renderAdmin();
    const input = await screen.findByLabelText('Reset date and time');
    fireEvent.change(input, { target: { value: local('03') } });
    fireEvent.click(screen.getByRole('button', { name: 'Save recurring limits' }));

    const warning = await screen.findByText('The rules changed while you were editing.');
    const comparison = within(warning.closest('aside')!).getAllByRole('listitem');
    expect(comparison).toHaveLength(2);
    expect(comparison[0]).toHaveTextContent('Reset date and time: 2027-01-31 03:00:02');
    expect(comparison[1]).toHaveTextContent('Reset date and time: 2027-01-31 03:00:03');
    for (const line of comparison) expect(line).toHaveTextContent('Time zone: UTC');
    expect(putRequests(requests)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep my draft' }));
    expect((input as HTMLInputElement).value).toMatch(/^2027-01-31T03:00:03(?:\.000)?$/);
    expect(putRequests(requests)).toHaveLength(1);
  });

  it('anchors a kept draft to the latest authority revision', async () => {
    installQuotaFetch({
      reads: [response(), response({ revision: '10', rules: [rule({ limit: '140' })] })],
      writes: [jsonResponse({ error: { code: 'conflict', message: 'stale revision' } }, 409)],
    });
    const rendered = await renderAdmin();
    await screen.findByRole('heading', { name: 'Recurring charity limits' });
    const limit = await screen.findByLabelText('Limit');
    await rendered.user.clear(limit);
    await rendered.user.type(limit, '120');
    await rendered.user.click(screen.getByRole('button', { name: 'Save recurring limits' }));
    await screen.findByText('The rules changed while you were editing.');
    await rendered.user.click(screen.getByRole('button', { name: 'Keep my draft' }));

    await rendered.user.clear(screen.getByLabelText('Limit'));
    await rendered.user.type(screen.getByLabelText('Limit'), '140');
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeDisabled();
  });

  it('keeps the conflict comparison when the same account refreshes its session', async () => {
    let resolveRead!: (value: Response) => void;
    const pendingRead = new Promise<Response>((resolve) => {
      resolveRead = resolve;
    });
    let reads = 0;
    let writes = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const path = String(input);
        if (path === '/admin/api/session')
          return jsonResponse({ admin: { username: 'fixture-admin' } });
        if (path === '/admin/api/time-zones') return jsonResponse(ZONES);
        if (path === '/admin/api/donations/7/keys/8/recurring-limits') {
          if (init?.method === 'PUT') {
            writes += 1;
            return jsonResponse({ error: { code: 'conflict', message: 'stale revision' } }, 409);
          }
          reads += 1;
          return reads === 1 ? jsonResponse(response()) : pendingRead;
        }
        throw new Error(`Unexpected request: ${path}`);
      }),
    );
    const onSaved = vi.fn();
    const rendered = await renderAdmin({ onSaved });
    const limit = await screen.findByLabelText('Limit');
    await rendered.user.clear(limit);
    await rendered.user.type(limit, '120');
    await rendered.user.click(screen.getByRole('button', { name: 'Save recurring limits' }));
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => {
      seedAdminSession(rendered.queryClient);
      resolveRead(jsonResponse(response({ revision: '10', rules: [rule({ limit: '140' })] })));
      await pendingRead;
    });
    expect(screen.getByLabelText('Limit')).toHaveValue('120');
    expect(screen.getByText('The rules changed while you were editing.')).toBeVisible();
    expect(screen.queryByText('Recurring limits saved.')).not.toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    expect(writes).toBe(1);
    expect(reads).toBe(2);
  });

  it('can discard a normal draft and restores the current baseline', async () => {
    installQuotaFetch();
    const rendered = await renderAdmin();
    await screen.findByRole('heading', { name: 'Recurring charity limits' });
    const limit = await screen.findByLabelText('Limit');
    await rendered.user.clear(limit);
    await rendered.user.type(limit, '120');
    expect(screen.getByRole('button', { name: 'Discard changes' })).toBeEnabled();
    await rendered.user.click(screen.getByRole('button', { name: 'Discard changes' }));

    expect(screen.getByLabelText('Limit')).toHaveValue('100');
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Discard changes' })).not.toBeInTheDocument();
  });

  it('blocks saving until a failed conflict read is retried and explicitly resolved', async () => {
    const { requests } = installQuotaFetch({
      reads: [
        response(),
        jsonResponse({ error: { code: 'internal', message: 'temporary read failure' } }, 500),
        response({ revision: '10', rules: [rule({ limit: '140' })] }),
      ],
      writes: [jsonResponse({ error: { code: 'conflict', message: 'stale revision' } }, 409)],
    });
    const rendered = await renderAdmin();
    await screen.findByRole('heading', { name: 'Recurring charity limits' });
    const limit = await screen.findByLabelText('Limit');
    await rendered.user.clear(limit);
    await rendered.user.type(limit, '120');
    await rendered.user.click(screen.getByRole('button', { name: 'Save recurring limits' }));

    expect(await screen.findByText(/The latest server rules could not be loaded/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reload current server rules' })).toBeEnabled();
    fireEvent.submit(
      screen.getByRole('button', { name: 'Save recurring limits' }).closest('form')!,
    );
    expect(putRequests(requests)).toHaveLength(1);

    await rendered.user.click(screen.getByRole('button', { name: 'Reload current server rules' }));
    expect(await screen.findByText('The rules changed while you were editing.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeDisabled();
    expect(getDetailRequests(requests)).toHaveLength(3);
    await rendered.user.click(screen.getByRole('button', { name: 'Keep my draft' }));
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeEnabled();
    expect(screen.getByLabelText('Limit')).toHaveValue('120');
  });

  it('isolates cached data and draft state when the account scope changes', async () => {
    const { requests } = installQuotaFetch({
      reads: [
        response({ rules: [rule({ limit: '100' })] }),
        response({ rules: [rule({ limit: '200' })] }),
      ],
    });
    const rendered = await renderAdmin();
    await screen.findByRole('heading', { name: 'Recurring charity limits' });
    await waitFor(() => expect(screen.getByLabelText('Limit')).toHaveValue('100'));
    const oldKey = recurringLimitsKeys.detail('admin', 'account-a', '7', '8');
    expect(rendered.queryClient.getQueryData(oldKey)).toBeDefined();

    seedAdminSession(rendered.queryClient, 'fixture-admin-b');
    rendered.rerender(
      <RecurringLimits role="admin" donationId="7" keyId="8" accountId="account-b" />,
    );
    await waitFor(() => expect(screen.getByLabelText('Limit')).toHaveValue('200'));
    expect(rendered.queryClient.getQueryData(oldKey)).toBeUndefined();
    expect(getDetailRequests(requests)).toHaveLength(2);
  });

  it('does not let a late GET from the previous account replace the new draft', async () => {
    const endpoint = '/admin/api/donations/7/keys/8/recurring-limits';
    let resolveAccountA!: (value: Response) => void;
    let resolveAccountB!: (value: Response) => void;
    const accountA = new Promise<Response>((resolve) => {
      resolveAccountA = resolve;
    });
    const accountB = new Promise<Response>((resolve) => {
      resolveAccountB = resolve;
    });
    let detailCalls = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input);
      const method = init?.method ?? 'GET';
      if (path === '/admin/api/session' && method === 'GET') {
        return jsonResponse({ admin: { username: 'fixture-admin' } });
      }
      if (path === '/admin/api/time-zones' && method === 'GET') return jsonResponse(ZONES);
      if (path === endpoint && method === 'GET') {
        detailCalls += 1;
        return detailCalls === 1 ? accountA : accountB;
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderAdmin();
    await waitFor(() => expect(detailCalls).toBe(1));
    seedAdminSession(rendered.queryClient, 'fixture-admin-b');
    rendered.rerender(
      <RecurringLimits role="admin" donationId="7" keyId="8" accountId="account-b" />,
    );
    await waitFor(() => expect(detailCalls).toBe(2));
    resolveAccountA(jsonResponse(response({ rules: [rule({ limit: '111' })] })));
    resolveAccountB(jsonResponse(response({ rules: [rule({ limit: '222' })] })));

    await waitFor(() => expect(screen.getByLabelText('Limit')).toHaveValue('222'));
    expect(screen.getByLabelText('Limit')).not.toHaveValue('111');
  });

  it('ignores late reconcile and saved callbacks after switching account scope', async () => {
    const endpoint = '/admin/api/donations/7/keys/8/recurring-limits';
    let resolveWrite!: (value: Response) => void;
    const pendingWrite = new Promise<Response>((resolve) => {
      resolveWrite = resolve;
    });
    let detailCalls = 0;
    let writeCalls = 0;
    const requests: RequestLog[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input);
      const method = init?.method ?? 'GET';
      requests.push({ path, init });
      if (path === '/admin/api/session' && method === 'GET') {
        return jsonResponse({ admin: { username: 'fixture-admin' } });
      }
      if (path === '/admin/api/time-zones' && method === 'GET') return jsonResponse(ZONES);
      if (path === endpoint && method === 'GET') {
        detailCalls += 1;
        if (detailCalls === 1) return jsonResponse(response());
        if (detailCalls === 2) return jsonResponse(response({ rules: [rule({ limit: '200' })] }));
        return jsonResponse(response({ rules: [rule({ limit: '333' })] }));
      }
      if (path === endpoint && method === 'PUT') {
        writeCalls += 1;
        return pendingWrite;
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const onSavedA = vi.fn();
    const onSavedB = vi.fn();

    const rendered = await renderAdmin({ onSaved: onSavedA });
    await screen.findByRole('heading', { name: 'Recurring charity limits' });
    const oldLimit = await screen.findByLabelText('Limit');
    await rendered.user.clear(oldLimit);
    await rendered.user.type(oldLimit, '101');
    await rendered.user.click(screen.getByRole('button', { name: 'Save recurring limits' }));
    await waitFor(() => expect(writeCalls).toBe(1));

    seedAdminSession(rendered.queryClient, 'fixture-admin-b');
    rendered.rerender(
      <RecurringLimits
        role="admin"
        donationId="7"
        keyId="8"
        accountId="account-b"
        onSaved={onSavedB}
      />,
    );
    await waitFor(() => expect(screen.getByLabelText('Limit')).toHaveValue('200'));
    const newLimit = screen.getByLabelText('Limit');
    await rendered.user.clear(newLimit);
    await rendered.user.type(newLimit, '201');

    resolveWrite(jsonResponse({ donation_id: '7', key_id: '8', donation_revision: '10' }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByLabelText('Limit')).toHaveValue('201');
    expect(detailCalls).toBe(2);
    expect(onSavedA).not.toHaveBeenCalled();
    expect(onSavedB).not.toHaveBeenCalled();
  });

  it('keeps malformed numeric drafts out of the request path', async () => {
    const { requests } = installQuotaFetch();
    const rendered = await renderAdmin();
    await screen.findByRole('heading', { name: 'Recurring charity limits' });
    const limit = await screen.findByLabelText('Limit');
    await rendered.user.clear(limit);
    await rendered.user.type(limit, '001');
    expect(screen.getByText(/canonical non-negative integer/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save recurring limits' })).toBeDisabled();
    fireEvent.submit(
      screen.getByRole('button', { name: 'Save recurring limits' }).closest('form')!,
    );
    expect(putRequests(requests)).toHaveLength(0);
  });
});
