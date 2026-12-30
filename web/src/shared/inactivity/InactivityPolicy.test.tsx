import { ApiError } from '@shared/query/http';
import { MemoryRouter } from 'react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InactivityPolicyPage } from './InactivityPolicyPage';
import { InactivityStatus, PolicySummary } from './InactivityStatus';
import { credits, getStatus, type Configuration, type Policy } from './api';
import { DisplayTimeContext } from '@shared/components/timeContextValue';

const requests = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@shared/query/http', async (load) => ({
  ...(await load<typeof import('@shared/query/http')>()),
  apiFetch: requests.apiFetch,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en' } }),
}));
afterEach(() => requests.apiFetch.mockReset());
const configuration: Configuration = {
  enabled: false,
  revision: '9007199254740993',
  updated_at: 1800000000,
  decay_grace_until: 0,
  protection_grace_until: 0,
  decay: {
    enabled: false,
    inactive_days: null,
    interval_days: null,
    assets: { general: null, game: null },
  },
  protection: { enabled: false, inactive_days: null },
};
function saveReply(current: Configuration) {
  return async (
    _path: string,
    options?: { method?: string; json?: { policy: Policy; expected_revision: string } },
  ) => {
    if (options?.method === 'PUT' && options.json) {
      const { policy, expected_revision } = options.json;
      current = {
        ...current,
        ...policy,
        execution_time: policy.execution_time,
        revision: String(BigInt(expected_revision) + 1n),
      };
    }
    return current;
  };
}

function mount(component: React.ReactNode, onReady?: (client: QueryClient) => void) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(['admin', 'session'], { admin: { username: 'operator' } });
  onReady?.(client);
  return render(
    <QueryClientProvider client={client}>
      <DisplayTimeContext.Provider value={{ mode: 'site', offset_minutes: 480 }}>
        <MemoryRouter>{component}</MemoryRouter>
      </DisplayTimeContext.Provider>
    </QueryClientProvider>,
  );
}
describe('inactivity policy', () => {
  it('formats full precision balances without Number coercion', () => {
    expect(credits('170141183460469231731687303715884105727')).toBe(
      '170141183460469231731687303715884105.727',
    );
    expect(credits('1')).toBe('0.001');
    expect(credits('-1001')).toBe('-1.001');
  });
  it('keeps defaults disabled and previews without saving', async () => {
    requests.apiFetch.mockImplementation((path: string) =>
      path.endsWith('/preview')
        ? Promise.resolve({
            data: [
              {
                user_id: '9007199254740994',
                exempt_reason: 'disabled',
                action: 'none',
                scheduled_at: null,
                general_milli: '0',
                game_milli: '0',
              },
            ],
            next_cursor: null,
            pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
            as_of: 1800000000,
            configuration,
          })
        : Promise.resolve(configuration),
    );
    mount(<InactivityPolicyPage />);
    expect(await screen.findByLabelText('Enable inactivity policy')).not.toBeChecked();
    expect(screen.queryByLabelText('Inactive days')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Preview accounts' }));
    expect(await screen.findByText('9007199254740994')).toBeInTheDocument();
    const preview = requests.apiFetch.mock.calls.find((call) =>
      String(call[0]).endsWith('/preview'),
    );
    expect(preview?.[1].json.expected_revision).toBe('9007199254740993');
    expect(requests.apiFetch.mock.calls.some((call) => call[1]?.method === 'PUT')).toBe(false);
    fireEvent.click(screen.getByLabelText('Enable inactivity policy'));
    expect(screen.queryByText('9007199254740994')).not.toBeInTheDocument();
  });
  it('reuses the exact uncertain save request and key', async () => {
    let writes = 0;
    requests.apiFetch.mockImplementation((_path: string, options?: { method?: string }) => {
      if (options?.method === 'PUT' && writes++ === 0)
        return Promise.reject(new Error('lost response'));
      return Promise.resolve(writes === 2 ? nextConfig() : configuration);
    });
    mount(<InactivityPolicyPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save policy' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry save' }));
    await waitFor(() =>
      expect(requests.apiFetch.mock.calls.filter((call) => call[1]?.method === 'PUT')).toHaveLength(
        2,
      ),
    );
    const calls = requests.apiFetch.mock.calls.filter((call) => call[1]?.method === 'PUT');
    expect(calls[1][1].headers['Idempotency-Key']).toBe(calls[0][1].headers['Idempotency-Key']);
    expect(calls[1][1].json).toEqual(calls[0][1].json);
    expect(await screen.findByText('Policy saved.')).toBeVisible();
  });
  it('navigates preview pages, changes size, jumps and clears results after editing', async () => {
    requests.apiFetch.mockImplementation(
      (path: string, options?: { json?: { page: string; page_size: number } }) => {
        if (!path.endsWith('/preview')) return Promise.resolve(configuration);
        const { page, page_size: size } = options!.json!;
        return Promise.resolve({
          data: [
            {
              user_id: `account-page-${page}`,
              action: 'none',
              exempt_reason: 'disabled',
              scheduled_at: null,
              general_milli: '0',
              game_milli: '0',
            },
          ],
          next_cursor: null,
          as_of: 1800000000,
          configuration,
          pagination: {
            page,
            page_size: size,
            total_items: '200',
            total_pages: String(Math.ceil(200 / size)),
          },
        });
      },
    );
    mount(<InactivityPolicyPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview accounts' }));
    expect(await screen.findByText('account-page-1')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'common.next' }));
    expect(await screen.findByText('account-page-2')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'common.previous' }));
    expect(await screen.findByText('account-page-1')).toBeVisible();
    fireEvent.change(screen.getByLabelText('common.pageControls.jump'), { target: { value: '8' } });
    fireEvent.keyDown(screen.getByLabelText('common.pageControls.jump'), { key: 'Enter' });
    expect(await screen.findByText('account-page-8')).toBeVisible();
    fireEvent.change(screen.getByLabelText('common.pageControls.size'), {
      target: { value: '50' },
    });
    expect(await screen.findByText('account-page-1')).toBeVisible();
    const calls = requests.apiFetch.mock.calls.filter((call) =>
      String(call[0]).endsWith('/preview'),
    );
    expect(calls.map((call) => [call[1].json.page, call[1].json.page_size])).toEqual([
      ['1', 20],
      ['2', 20],
      ['1', 20],
      ['8', 20],
      ['1', 50],
    ]);
    fireEvent.change(screen.getByLabelText('Execution time (optional)'), {
      target: { value: '12:00' },
    });
    expect(screen.queryByText('account-page-1')).not.toBeInTheDocument();
    expect(requests.apiFetch.mock.calls.some((call) => call[1]?.method === 'PUT')).toBe(false);
  });
  it('saves and clears the optional clock while displaying the site timezone', async () => {
    requests.apiFetch.mockImplementation(saveReply(configuration));
    mount(<InactivityPolicyPage />);
    const input = await screen.findByLabelText('Execution time (optional)');
    expect(input).toHaveValue('');
    expect(screen.getByText(/Site timezone: UTC\+08:00/)).toBeVisible();
    fireEvent.change(input, { target: { value: '12:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save policy' }));
    await screen.findByText('Policy saved.');
    fireEvent.change(screen.getByLabelText('Execution time (optional)'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save policy' }));
    await waitFor(() =>
      expect(requests.apiFetch.mock.calls.filter((call) => call[1]?.method === 'PUT')).toHaveLength(
        2,
      ),
    );
    const saved = requests.apiFetch.mock.calls.filter((call) => call[1]?.method === 'PUT');
    expect(saved[0][1].json.policy.execution_time).toBe('12:00');
    expect(saved[1][1].json.policy.execution_time).toBeUndefined();
    expect(await screen.findByText('Policy saved.')).toBeVisible();
  });
  it('shows the owner activity dates and donor non-exemption', async () => {
    requests.apiFetch.mockResolvedValue({
      configuration,
      activity: {
        observation_started_at: 1800000000,
        last_active_at: null,
        last_decay_at: null,
        activity_seq: '0',
        activity_epoch: '0',
      },
      exempt_reason: 'disabled',
      decay_at: null,
      protection_at: null,
    });
    mount(<InactivityStatus accountId="17" />);
    expect(await screen.findByText('Observation started')).toBeInTheDocument();
    expect(screen.getByText(/Donors are not exempt/)).toBeInTheDocument();
    expect(requests.apiFetch).toHaveBeenCalledWith(
      '/api/inactivity-policy/status',
      expect.anything(),
    );
    expect(requests.apiFetch.mock.calls.some((call) => call[1]?.method)).toBe(false);
  });
});

describe('account activity responses', () => {
  const status = {
    configuration,
    activity: { observation_started_at: 1800000000, last_active_at: null },
    exempt_reason: 'future_reason',
    decay_at: null,
    protection_at: null,
  };
  it('accepts a new reason, optional timestamps and extra fields without editing the policy', async () => {
    const response = { ...status, extra: true, protection_at: 1800000100 };
    requests.apiFetch.mockResolvedValue(response);
    await expect(getStatus()).resolves.toEqual(response);
    requests.apiFetch.mockResolvedValue({ ...status, exempt_reason: '__proto__' });
    mount(<InactivityStatus accountId="17" />);
    expect(await screen.findByText('__proto__')).toBeInTheDocument();
  });

  it.each([
    {},
    true,
    { ...status, exempt_reason: {} },
    { ...status, activity: null },
    { ...status, activity: { ...status.activity, observation_started_at: -1 } },
    { ...status, activity: { ...status.activity, last_active_at: 'not a time' } },
    { ...status, decay_at: 253402300800 },
    { ...status, protection_at: false },
    { ...status, configuration: { ...configuration, decay: { enabled: true } } },
    {
      ...status,
      configuration: { ...configuration, protection: { enabled: true, inactive_days: null } },
    },
    {
      ...status,
      configuration: {
        ...configuration,
        execution_time: '12:00',
        site_timezone_offset_minutes: 999,
      },
    },
  ])('rejects an unreadable status before rendering (%#)', async (response) => {
    requests.apiFetch.mockResolvedValue(response);
    await expect(getStatus()).rejects.toMatchObject({ code: 'invalid_response' });
  });
});

it('uses the returned revision immediately after saving without another reload', async () => {
  const updated = { ...configuration, revision: '9007199254740994' };
  requests.apiFetch.mockImplementation(saveReply(configuration));
  mount(<InactivityPolicyPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Save policy' }));
  expect(await screen.findByText('Policy saved.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Save policy' }));
  await waitFor(() =>
    expect(requests.apiFetch.mock.calls.filter((call) => call[1]?.method === 'PUT')).toHaveLength(
      2,
    ),
  );
  expect(await screen.findByText('Policy saved.')).toBeVisible();
  expect(
    requests.apiFetch.mock.calls.filter((call) => call[1]?.method === 'PUT')[1][1].json
      .expected_revision,
  ).toBe(updated.revision);
  expect(requests.apiFetch.mock.calls.filter((call) => !call[1]?.method)).toHaveLength(1);
});
it('validates enabled actions before previewing and reveals their required fields', async () => {
  requests.apiFetch.mockResolvedValue(configuration);
  mount(<InactivityPolicyPage />);
  fireEvent.click(await screen.findByLabelText('Enable inactivity policy'));
  fireEvent.click(screen.getByRole('button', { name: 'Preview accounts' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Enable credit decay or protective bans',
  );
  expect(requests.apiFetch.mock.calls.some((call) => call[1]?.method)).toBe(false);
  fireEvent.click(screen.getByLabelText('Enable credit decay'));
  expect(screen.getByLabelText('Inactive days')).toBeRequired();
});

it('loads execution and policy audit history only when their folds open', async () => {
  requests.apiFetch.mockImplementation((path: string) =>
    Promise.resolve(
      path.includes('/runs?') || path.includes('/audits?')
        ? {
            data: [],
            next_cursor: null,
            pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
          }
        : configuration,
    ),
  );
  mount(<InactivityPolicyPage />);
  await screen.findByRole('switch', { name: 'Enable inactivity policy' });
  expect(requests.apiFetch.mock.calls.map((call) => call[0])).toEqual([
    '/admin/api/inactivity-policy',
  ]);
  const runs = screen.getByText('Execution records').closest('details')!;
  fireEvent.click(runs.querySelector('summary')!);
  await waitFor(() =>
    expect(
      requests.apiFetch.mock.calls.filter((call) => String(call[0]).includes('/runs?')),
    ).toHaveLength(1),
  );
  expect(requests.apiFetch.mock.calls.some((call) => String(call[0]).includes('/audits?'))).toBe(
    false,
  );
  fireEvent.click(runs.querySelector('summary')!);
  fireEvent.click(runs.querySelector('summary')!);
  expect(
    requests.apiFetch.mock.calls.filter((call) => String(call[0]).includes('/runs?')),
  ).toHaveLength(1);
  fireEvent.click(screen.getByText('Configuration and preview audit'));
  await waitFor(() =>
    expect(
      requests.apiFetch.mock.calls.filter((call) => String(call[0]).includes('/audits?')),
    ).toHaveLength(1),
  );
  expect(requests.apiFetch.mock.calls.some((call) => call[1]?.method)).toBe(false);
});

const nextConfig = (overrides: Partial<Configuration> = {}) => ({
  ...configuration,
  revision: '9007199254740994',
  ...overrides,
});
const savedRequests = () =>
  requests.apiFetch.mock.calls.filter(([, options]) => options?.method === 'PUT');
const clock = () => screen.getByLabelText('Execution time (optional)');
const editTime = (value: string) => fireEvent.change(clock(), { target: { value } });
const action = (name: string) => screen.getByRole('button', { name });

it('retains a draft through a failed reload and connects it to an updated interval without writing', async () => {
  requests.apiFetch
    .mockResolvedValueOnce(configuration)
    .mockRejectedValueOnce(new Error('offline'))
    .mockImplementation(
      saveReply(nextConfig({ protection: { enabled: true, inactive_days: 88 } })),
    );
  mount(<InactivityPolicyPage />);
  await screen.findByLabelText('Execution time (optional)');
  editTime('10:15');
  fireEvent.click(action('Reload'));
  await screen.findByRole('alert');
  expect(clock()).toHaveValue('10:15');
  fireEvent.click(action('Reload'));
  fireEvent.click(await screen.findByRole('button', { name: 'Combine in draft' }));
  expect(clock()).toHaveValue('10:15');
  expect(screen.getByLabelText('Inactive days before ban')).toHaveValue('88');
  expect(savedRequests()).toHaveLength(0);
  fireEvent.click(action('Save policy'));
  await waitFor(() => expect(savedRequests()).toHaveLength(1));
  expect(savedRequests()[0][1].json).toMatchObject({
    expected_revision: nextConfig().revision,
    policy: { execution_time: '10:15', protection: { enabled: true, inactive_days: 88 } },
  });
});

it('requires a choice for the same setting after a conflict and never saves the choice automatically', async () => {
  requests.apiFetch
    .mockResolvedValueOnce(configuration)
    .mockRejectedValueOnce(new ApiError('conflict', 'Older settings', 409))
    .mockImplementation(saveReply(nextConfig({ execution_time: '08:40' })));
  mount(<InactivityPolicyPage />);
  await screen.findByLabelText('Execution time (optional)');
  editTime('18:35');
  fireEvent.click(action('Save policy'));
  const combine = await screen.findByRole('button', { name: 'Combine in draft' });
  expect(combine).toBeDisabled();
  expect(action('Save policy')).toBeDisabled();
  expect(screen.getByText('08:40')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: 'Keep mine' }));
  fireEvent.click(combine);
  expect(clock()).toHaveValue('18:35');
  expect(savedRequests()).toHaveLength(1);
  fireEvent.click(action('Save policy'));
  await waitFor(() => expect(savedRequests()).toHaveLength(2));
  expect(savedRequests()[1][1].json.expected_revision).toBe(nextConfig().revision);
  expect(savedRequests()[1][1].headers['Idempotency-Key']).not.toBe(
    savedRequests()[0][1].headers['Idempotency-Key'],
  );
});

it('checks before retrying, never posts on a failed check, and recognizes an already matching revision', async () => {
  requests.apiFetch
    .mockResolvedValueOnce(configuration)
    .mockRejectedValueOnce(new Error('lost'))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(nextConfig({ execution_time: '08:15' }));
  mount(<InactivityPolicyPage />);
  await screen.findByLabelText('Execution time (optional)');
  editTime('08:15');
  fireEvent.click(action('Save policy'));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry save' }));
  await screen.findByText(/could not check/i);
  expect(savedRequests()).toHaveLength(1);
  fireEvent.click(action('Retry save'));
  await screen.findByText(/already match/i);
  expect(savedRequests()).toHaveLength(1);
  expect(clock()).toHaveValue('08:15');
});

it('keeps a later policy when another tab has already saved after a lost reply', async () => {
  requests.apiFetch
    .mockResolvedValueOnce(configuration)
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValue({
      ...nextConfig({ execution_time: '02:45' }),
      revision: '9007199254740995',
    });
  mount(<InactivityPolicyPage />);
  await screen.findByLabelText('Execution time (optional)');
  editTime('10:30');
  fireEvent.click(action('Save policy'));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry save' }));
  await screen.findByRole('button', { name: 'Combine in draft' });
  expect(clock()).toHaveValue('10:30');
  expect(screen.getByText('02:45')).toBeVisible();
  expect(savedRequests()).toHaveLength(1);
  expect(screen.queryByText('Policy saved.')).toBeNull();
});

it('identifies a failed preview page at the list and retries precisely that page', async () => {
  let fails = true;
  requests.apiFetch.mockImplementation(
    async (path: string, options?: { json?: { page: string } }) => {
      if (!path.endsWith('/preview')) return configuration;
      const page = options!.json!.page;
      if (page === '2' && fails) throw new Error('second page unavailable');
      return {
        configuration,
        as_of: 1800000000,
        data: [
          {
            user_id: 'user-' + page,
            exempt_reason: '',
            action: 'none',
            scheduled_at: null,
            general_milli: '0',
            game_milli: '0',
          },
        ],
        pagination: { page, page_size: 20, total_items: '21', total_pages: '2' },
      };
    },
  );
  mount(<InactivityPolicyPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Preview accounts' }));
  await screen.findByText('user-1');
  const region = screen.getByRole('group', { name: 'Candidate policy preview' });
  expect(region).toHaveFocus();
  fireEvent.click(action('common.next'));
  const retry = await within(region).findByRole('button', { name: 'Retry preview' });
  expect(region).toHaveFocus();
  expect(within(region).queryByText('user-1')).toBeNull();
  fails = false;
  fireEvent.click(retry);
  expect(await within(region).findByText('user-2')).toBeVisible();
  expect(savedRequests()).toHaveLength(0);
});

it('uses the singular for one day in the shared policy summary', () => {
  const policy: Policy = {
    ...configuration,
    enabled: true,
    decay: { ...configuration.decay, enabled: true, inactive_days: 1, interval_days: 1 },
    protection: { enabled: true, inactive_days: 1 },
  };
  const view = render(<PolicySummary policy={policy} zh={false} />);
  expect(screen.getByText('After 1 inactive day, decay runs daily.')).toBeVisible();
  expect(screen.getByText(/After 1 inactive day, the account/)).toBeVisible();
  view.rerender(
    <PolicySummary
      policy={{ ...policy, decay: { ...policy.decay, inactive_days: 2, interval_days: 3 } }}
      zh={false}
    />,
  );
  expect(screen.getByText('After 2 inactive days, decay runs every 3 days.')).toBeVisible();
});
it('never rounds long credit entries or replaces an invalid draft with the previous amount', async () => {
  const base: Configuration = {
    ...configuration,
    enabled: true,
    decay: {
      enabled: true,
      inactive_days: 1,
      interval_days: 1,
      assets: { general: { mode: 'fixed', value: '1', floor: '0' }, game: null },
    },
  };
  requests.apiFetch.mockImplementation(saveReply(base));
  mount(<InactivityPolicyPage />);
  const input = await screen.findByLabelText('Decay per period');
  const exact = '170141183460469231731687303715884105.727';
  fireEvent.change(input, { target: { value: exact } });
  expect(input).toHaveValue(exact);
  expect(input).not.toHaveAttribute('aria-invalid', 'true');
  fireEvent.change(input, { target: { value: exact.slice(0, -1) + '8' } });
  expect(input).toHaveAttribute('aria-invalid', 'true');
  fireEvent.click(action('Save policy'));
  expect(savedRequests()).toHaveLength(0);
  fireEvent.change(input, { target: { value: '1.010' } });
  expect(input).toHaveValue('1.010');
  fireEvent.click(action('Save policy'));
  await waitFor(() => expect(savedRequests()).toHaveLength(1));
  expect(savedRequests()[0][1].json.policy.decay.assets.general.value).toBe('1010');
});

it('can turn off an incomplete rule without silently replacing a balance floor or charge', async () => {
  const base: Configuration = {
    ...configuration,
    decay: {
      enabled: true,
      inactive_days: 30,
      interval_days: 5,
      assets: { general: { mode: 'percent', value: '125', floor: '3500' }, game: null },
    },
  };
  requests.apiFetch.mockImplementation(saveReply(base));
  mount(<InactivityPolicyPage />);
  fireEvent.change(await screen.findByLabelText('Decay per period'), { target: { value: '101' } });
  fireEvent.click(action('Save policy'));
  expect(savedRequests()).toHaveLength(0);
  fireEvent.click(screen.getByLabelText('Enable credit decay'));
  expect(screen.getByText(/last saved decay settings/i)).toBeVisible();
  fireEvent.click(action('Save policy'));
  await waitFor(() => expect(savedRequests()).toHaveLength(1));
  expect(savedRequests()[0][1].json.policy.decay).toEqual({ ...base.decay, enabled: false });
  expect(await screen.findByText('Policy saved.')).toBeVisible();
});

it('keeps edits on a background refresh and clears them only after confirming discard', async () => {
  let client!: QueryClient;
  requests.apiFetch.mockResolvedValue(configuration);
  mount(<InactivityPolicyPage />, (value) => {
    client = value;
  });
  await screen.findByLabelText('Execution time (optional)');
  editTime('09:25');
  act(() => {
    client.setQueryData(['admin', 'inactivity-policy'], nextConfig({ execution_time: '10:10' }));
  });
  await screen.findByRole('button', { name: 'Combine in draft' });
  expect(clock()).toHaveValue('09:25');
  fireEvent.click(action('Discard draft'));
  let confirm = await screen.findByRole('alertdialog');
  fireEvent.click(within(confirm).getByRole('button', { name: 'common.cancel' }));
  expect(clock()).toHaveValue('09:25');
  fireEvent.click(action('Discard draft'));
  confirm = await screen.findByRole('alertdialog');
  fireEvent.click(within(confirm).getByRole('button', { name: 'Discard draft' }));
  expect(clock()).toHaveValue('10:10');
  expect(savedRequests()).toHaveLength(0);
});

it('rechecks after a successful replay even if the original request finished during the check', async () => {
  const first = nextConfig({ execution_time: '08:15' });
  const newest = { ...first, revision: '9007199254740995', execution_time: '17:30' };
  requests.apiFetch
    .mockResolvedValueOnce(configuration)
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce(configuration)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(newest);
  mount(<InactivityPolicyPage />);
  await screen.findByLabelText('Execution time (optional)');
  editTime('08:15');
  fireEvent.click(action('Save policy'));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry save' }));
  await screen.findByText(/newer policy is shown/i);
  expect(clock()).toHaveValue('17:30');
  expect(savedRequests()).toHaveLength(2);
  expect(savedRequests()[0][1]).toEqual(savedRequests()[1][1]);
});

it.each(['leave', 'switch'])(
  'does not submit the retry after a %s during its check',
  async (kind) => {
    let client!: QueryClient;
    let release!: (value: Configuration) => void;
    const waiting = new Promise<Configuration>((resolve) => {
      release = resolve;
    });
    requests.apiFetch
      .mockResolvedValueOnce(configuration)
      .mockRejectedValueOnce(new Error('lost'))
      .mockReturnValueOnce(waiting);
    const mounted = mount(<InactivityPolicyPage />, (next) => {
      client = next;
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Save policy' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry save' }));
    await waitFor(() => expect(requests.apiFetch).toHaveBeenCalledTimes(3));
    if (kind === 'leave') mounted.unmount();
    else
      act(() => {
        client.setQueryData(['admin', 'session'], { admin: { username: 'next-admin' } });
      });
    await act(async () => {
      release(configuration);
      await waiting;
    });
    expect(savedRequests()).toHaveLength(1);
    if (kind === 'switch') {
      await waitFor(() => expect(screen.queryByLabelText('Execution time (optional)')).toBeNull());
      expect(client.getQueryData(['admin', 'session'])).toEqual({
        admin: { username: 'next-admin' },
      });
    }
  },
);

it('does not treat a non-advancing or unrelated reply as an accepted policy', async () => {
  requests.apiFetch
    .mockResolvedValueOnce(configuration)
    .mockResolvedValueOnce(nextConfig({ execution_time: '17:15' }))
    .mockResolvedValueOnce(configuration)
    .mockResolvedValueOnce(configuration);
  mount(<InactivityPolicyPage />);
  await screen.findByLabelText('Execution time (optional)');
  editTime('10:10');
  fireEvent.click(action('Save policy'));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry save' }));
  await waitFor(() => expect(savedRequests()).toHaveLength(2));
  await waitFor(() => expect(action('Retry save')).toBeEnabled());
  expect(clock()).toHaveValue('10:10');
  expect(screen.queryByText('Policy saved.')).toBeNull();
});

it('does not submit a fresh edit as a retry of an earlier lost save', async () => {
  requests.apiFetch
    .mockResolvedValueOnce(configuration)
    .mockRejectedValueOnce(new Error('lost'))
    .mockImplementation(saveReply(configuration));
  mount(<InactivityPolicyPage />);
  await screen.findByLabelText('Execution time (optional)');
  editTime('07:45');
  fireEvent.click(action('Save policy'));
  await screen.findByRole('button', { name: 'Retry save' });
  editTime('10:00');
  expect(action('Save policy')).toBeDisabled();
  fireEvent.click(action('Check save'));
  await screen.findByText(/version is unchanged/i);
  expect(savedRequests()).toHaveLength(1);
  fireEvent.click(action('Save policy'));
  await screen.findByText('Policy saved.');
  const calls = savedRequests();
  expect(calls).toHaveLength(2);
  expect(calls[1][1].json.policy.execution_time).toBe('10:00');
  expect(calls[1][1].headers['Idempotency-Key']).not.toBe(calls[0][1].headers['Idempotency-Key']);
});

it('replaces a stale preview in place when another page changes the policy', async () => {
  requests.apiFetch
    .mockResolvedValueOnce(configuration)
    .mockRejectedValueOnce(new ApiError('conflict', 'Earlier revision', 409))
    .mockResolvedValueOnce(nextConfig({ execution_time: '10:45' }));
  mount(<InactivityPolicyPage />);
  await screen.findByLabelText('Execution time (optional)');
  editTime('09:00');
  fireEvent.click(action('Preview accounts'));
  const results = await screen.findByRole('group', { name: 'Candidate policy preview' });
  await within(results).findByText(/policy changed/i);
  expect(within(results).queryByRole('button', { name: 'Retry preview' })).toBeNull();
  fireEvent.click(within(results).getByRole('button', { name: 'Back to draft' }));
  expect(screen.getByRole('group', { name: 'Review and save policy' })).toHaveFocus();
  expect(clock()).toHaveValue('09:00');
  expect(screen.getByText('10:45')).toBeVisible();
  expect(savedRequests()).toHaveLength(0);
});

it('will not accept a different preview page and keeps the first row out of the retry panel', async () => {
  requests.apiFetch.mockResolvedValueOnce(configuration).mockResolvedValueOnce({
    configuration,
    as_of: 1800000000,
    data: [{ user_id: 'wrong-page' }],
    pagination: { page: '2', page_size: 20, total_items: '30', total_pages: '2' },
  });
  mount(<InactivityPolicyPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Preview accounts' }));
  await screen.findByRole('button', { name: 'Retry preview' });
  expect(screen.queryByText('wrong-page')).not.toBeInTheDocument();
  expect(savedRequests()).toHaveLength(0);
});

it('retains invalid day input verbatim and accepts valid dates after corrections', async () => {
  const policy = nextConfig({ protection: { enabled: true, inactive_days: 95 } });
  requests.apiFetch.mockImplementation(saveReply(policy));
  mount(<InactivityPolicyPage />);
  const days = await screen.findByLabelText('Inactive days before ban');
  for (const value of ['4e1', '36501', '3.0000000000000001', '-1', '0']) {
    fireEvent.change(days, { target: { value } });
    fireEvent.click(action('Save policy'));
    expect(days).toHaveValue(value);
    expect(days).toHaveFocus();
    expect(days).toHaveAttribute('aria-invalid', 'true');
    expect(savedRequests()).toHaveLength(0);
  }
  fireEvent.change(days, { target: { value: '36500' } });
  fireEvent.click(action('Save policy'));
  await screen.findByText('Policy saved.');
  expect(savedRequests()[0][1].json.policy.protection.inactive_days).toBe(36500);
});
