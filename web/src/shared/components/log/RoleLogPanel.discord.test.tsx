import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { RoleLogPanel } from './RoleLogPanel';

const discordID = '18446744073709551615';
const scenarios = [
  { role: 'admin', station: 'admin', accountRole: 'admin', root: '/admin/api/logs' },
  { role: 'steward', station: 'user', accountRole: 'level5', root: '/api/steward/logs' },
  { role: 'steward', station: 'user', accountRole: 'level6', root: '/api/steward/logs' },
] as const;

function installEmptyLogs() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), window.location.origin);
    const body = url.pathname.endsWith('/time-zones')
      ? { version: 'go1.26.6-zoneinfo', zones: ['UTC'] }
      : url.pathname.endsWith('/time-context')
        ? { mode: 'site', offset_minutes: 0 }
        : {
            data: [],
            next_cursor: null,
            pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
          };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        ...(url.searchParams.has('lookback_seconds') && {
          'X-Nonbiri-Log-Window':
            1800000000 - Number(url.searchParams.get('lookback_seconds')) + ',1800000000',
        }),
      },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function HistoryProbe() {
  const { search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="query">{search}</output>
      <button onClick={() => navigate(-1)}>Previous view</button>
      <button onClick={() => navigate(1)}>Next view</button>
    </>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(scenarios)(
  'repairs a private filter and user ID without losing either during $accountRole edits',
  async ({ role, station, accountRole, root }) => {
    const fetchMock = installEmptyLogs();
    const original = 'a'.repeat(2049);
    const view = await renderWithProviders(
      <>
        <RoleLogPanel accountId="viewer" role={role} />
        <HistoryProbe />
      </>,
      {
        station,
        role: accountRole,
        route:
          '/logs?user_id=7&user_id=8&upstream_model=' +
          original +
          '&operation=bad&usage_total_mismatch=false',
      },
    );
    const list = () =>
      fetchMock.mock.calls
        .map(([path]) => String(path))
        .filter((path) => path.startsWith(root + '?'));
    const form = screen.getByTestId('log-filters');
    const model = within(form).getByLabelText('Model used');
    const id = within(form).getByLabelText('User ID');
    const op = form.querySelector<HTMLSelectElement>('select[name="operation"]')!;
    await waitFor(() =>
      expect(screen.getByTestId('query')).not.toHaveTextContent('upstream_model'),
    );
    expect(id).toHaveValue('');
    expect(model).toBeVisible();
    expect(model).toHaveValue(original);
    expect(model).toHaveAccessibleDescription(/2048 bytes/);
    expect(op).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(id, { target: { value: ' 8 ' } });
    fireEvent.change(op, { target: { value: 'chat_completions' } });
    await waitFor(() =>
      expect(screen.getByTestId('query')).toHaveTextContent('operation=chat_completions'),
    );
    expect(id).toHaveValue(' 8 ');
    expect(model).toHaveValue(original);
    expect(screen.queryByText('Export ▾')).toBeNull();
    expect(list()).toEqual([]);
    const replacement = '🐳'.repeat(150);
    fireEvent.change(model, { target: { value: ' ' + replacement + ' ' } });
    fireEvent.submit(form);
    const applied =
      'operation=chat_completions&user_id=8&upstream_model=' +
      encodeURIComponent(replacement) +
      '&usage_total_mismatch=false';
    await waitFor(() => expect(list()).toEqual([root + '?' + applied + '&page=1&page_size=20']));
    await view.user.click(screen.getByText('Export ▾'));
    expect(
      screen.getByRole(role === 'admin' ? 'link' : 'button', { name: 'Export CSV (spreadsheets)' }),
    ).toHaveAttribute(role === 'admin' ? 'href' : 'value', root + '/export.csv?' + applied);
    expect(screen.getByTestId('query')).not.toHaveTextContent('upstream_model');
    await view.user.click(screen.getByRole('button', { name: 'Previous view' }));
    await waitFor(() => expect(model).toHaveValue(original));
    expect(screen.queryByText('Export ▾')).toBeNull();
    expect(id).toHaveAttribute('aria-invalid', 'true');
    expect(list()).toHaveLength(1);
    await view.user.click(screen.getByRole('button', { name: 'Next view' }));
    await waitFor(() => expect(model).toHaveValue(replacement));
    expect(id).toHaveValue('8');
  },
);

it.each([
  ...scenarios,
  { role: 'user', station: 'user', accountRole: 'user', root: '/api/logs' } as const,
])(
  'distinguishes numeric error codes from final statuses for $accountRole',
  async ({ role, station, accountRole, root }) => {
    const fetchMock = installEmptyLogs();
    await renderWithProviders(<RoleLogPanel accountId="viewer" role={role} />, {
      station,
      role: accountRole,
      route: '/logs?error_code=503',
    });
    const form = screen.getByTestId('log-filters');
    const code = within(form).getByLabelText('Error code');
    const status = within(form).getByLabelText('Final status code');
    expect(code).toHaveValue('503');
    expect(code).toHaveAccessibleDescription(/503.*Final status code/);
    expect(code).not.toHaveAttribute('aria-invalid', 'true');
    expect(code).toHaveAttribute('placeholder', 'e.g. upstream');
    expect(status).toHaveValue('');
    const queries = () =>
      fetchMock.mock.calls
        .map(([input]) => new URL(String(input), window.location.origin))
        .filter((url) => url.pathname === root)
        .map((url) => url.searchParams);
    await waitFor(() => expect(queries()).toHaveLength(1));
    expect(queries()[0].get('error_code')).toBe('503');
    expect(queries()[0].has('status')).toBe(false);
    fireEvent.change(code, { target: { value: '600' } });
    expect(code).not.toHaveAccessibleDescription();
    fireEvent.change(code, { target: { value: '429' } });
    expect(code).toHaveAccessibleDescription(/429.*Final status code/);
    fireEvent.change(status, { target: { value: '502' } });
    expect(code).not.toHaveAccessibleDescription();
    expect(queries()).toHaveLength(1);
    fireEvent.submit(form);
    await waitFor(() => expect(queries()).toHaveLength(2));
    expect(queries()[1].get('error_code')).toBe('429');
    expect(queries()[1].get('status')).toBe('502');
  },
);

it('does not broaden a reversed time on unrelated edits and repairs it with a quick range', async () => {
  const fetchMock = installEmptyLogs();
  const view = await renderWithProviders(
    <>
      <RoleLogPanel accountId="viewer" role="admin" />
      <HistoryProbe />
    </>,
    { station: 'admin', role: 'admin', route: '/logs?from=3600&to=123&error_code=INVALID' },
  );
  const form = screen.getByTestId('log-filters');
  const end = form.querySelector('input[name=to]')!;
  const code = form.querySelector('input[name=error_code]')!;
  await waitFor(() =>
    expect(end).toHaveAccessibleDescription('Choose an end time later than the start time.'),
  );
  expect(code).toHaveValue('INVALID');
  expect(code).toHaveAttribute('aria-invalid', 'true');
  fireEvent.change(form.querySelector('select[name=operation]')!, {
    target: { value: 'model_discovery' },
  });
  await waitFor(() =>
    expect(screen.getByTestId('query')).toHaveTextContent('operation=model_discovery'),
  );
  expect(screen.getByTestId('query')).toHaveTextContent('from=3600&to=123');
  await view.user.click(screen.getByRole('button', { name: 'Last hour' }));
  await waitFor(() => expect(screen.getByTestId('query')).toHaveTextContent('range=1h'));
  expect(end).not.toHaveAttribute('aria-invalid', 'true');
  expect(code).toHaveValue('INVALID');
  expect(fetchMock.mock.calls.some(([p]) => String(p).includes('/admin/api/logs?'))).toBe(false);
  fireEvent.change(code, { target: { value: 'upstream_error' } });
  fireEvent.submit(form);
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(([p]) =>
        String(p).includes('/logs?operation=model_discovery&error_code=upstream_error&'),
      ),
    ).toBe(true),
  );
});

it('keeps a long personal model intact and focuses a byte error instead of searching its prefix', async () => {
  const fetchMock = installEmptyLogs();
  const view = await renderWithProviders(
    <>
      <RoleLogPanel accountId="viewer" role="user" />
      <HistoryProbe />
    </>,
    { station: 'user', role: 'user', route: '/logs?status=200' },
  );
  const form = screen.getByTestId('log-filters');
  const model = within(form).getByLabelText('Model');
  const text = '🐳'.repeat(128);
  await view.user.click(model);
  await view.user.paste(text + 'a');
  await view.user.keyboard('{Enter}');
  expect(model).toHaveValue(text + 'a');
  expect(model).toHaveFocus();
  expect(model).toHaveAccessibleDescription(/512 bytes/);
  expect(fetchMock.mock.calls.some(([p]) => String(p).includes('model='))).toBe(false);
  fireEvent.change(model, { target: { value: text } });
  fireEvent.submit(form);
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(
        ([p]) =>
          String(p) ===
          '/api/logs?model=' + encodeURIComponent(text) + '&status=200&page=1&page_size=20',
      ),
    ).toBe(true),
  );
  expect(screen.getByTestId('query')).not.toHaveTextContent('model=');
});

it.each(scenarios)(
  'keeps common filters visible and restores the exact $accountRole Discord filter and export',
  async ({ role, station, accountRole, root }) => {
    const fetchMock = installEmptyLogs();
    const view = await renderWithProviders(
      <>
        <RoleLogPanel accountId="viewer" role={role} />
        <HistoryProbe />
      </>,
      {
        station,
        role: accountRole,
        route: '/logs?discord_id=' + discordID + '&user_id=7&charity_model=Shared',
      },
    );
    const form = screen.getByTestId('log-filters');
    const discord = within(form).getByLabelText('Discord ID');
    const charity = within(form).getByLabelText('Called charity model');
    const upstream = within(form).getByLabelText('Model used');
    expect(discord).toHaveValue(discordID);
    expect(discord).toHaveAttribute('type', 'text');
    expect(discord.closest('details')).toBeNull();
    expect(charity.closest('details')).toBeNull();
    expect(upstream.closest('details')).not.toBeNull();
    expect(upstream).not.toBeVisible();
    const expected = `${root}?user_id=7&discord_id=${discordID}&charity_model=Shared&page=1&page_size=20`;
    await waitFor(() =>
      expect(fetchMock.mock.calls.map(([path]) => String(path))).toContain(expected),
    );
    await view.user.click(screen.getByText('Export ▾'));
    expect(
      screen.getByRole(role === 'admin' ? 'link' : 'button', { name: 'Export CSV (spreadsheets)' }),
    ).toHaveAttribute(
      role === 'admin' ? 'href' : 'value',
      `${root}/export.csv?user_id=7&discord_id=${discordID}&charity_model=Shared`,
    );
    await view.user.click(within(form).getByText('More filters · 1', { exact: true }));
    expect(upstream).toBeVisible();
    fireEvent.change(upstream, { target: { value: 'vendor/model' } });
    fireEvent.submit(form);
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([path]) =>
          String(path).includes('upstream_model=vendor%2Fmodel'),
        ),
      ).toBe(true),
    );
    expect(screen.getByTestId('query')).not.toHaveTextContent('upstream_model');
    expect(discord).toHaveValue(discordID);
    await view.user.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(discord).toHaveValue(''));
    expect(screen.getByTestId('query')).not.toHaveTextContent('discord_id=');
    await view.user.click(screen.getByRole('button', { name: 'Previous view' }));
    await waitFor(() => expect(discord).toHaveValue(discordID));
    expect(upstream).toHaveValue('vendor/model');
    await view.user.click(screen.getByRole('button', { name: 'Next view' }));
    await waitFor(() => expect(discord).toHaveValue(''));
  },
);

it.each(['0', '01', '18446744073709551616', discordID + '&discord_id=' + discordID])(
  'blocks an invalid or repeated Discord URL filter %s until reset',
  async (value) => {
    const fetchMock = installEmptyLogs();
    const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="admin" />, {
      station: 'admin',
      role: 'admin',
      route: '/logs?discord_id=' + value,
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Discord ID filter is invalid');
    expect(screen.queryByText('Export ▾')).toBeNull();
    expect(
      fetchMock.mock.calls
        .map(([path]) => String(path))
        .some((path) => new URL(path, window.location.origin).pathname === '/admin/api/logs'),
    ).toBe(false);
    await view.user.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.map(([path]) => String(path))).toContain(
        '/admin/api/logs?page=1&page_size=20',
      ),
    );
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

it('rejects an invalid Discord draft without applying a broader query', async () => {
  installEmptyLogs();
  const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="steward" />, {
    station: 'user',
    role: 'level5',
  });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Discord ID'), { target: { value: '01' } });
  fireEvent.submit(screen.getByTestId('log-filters'));
  expect(screen.getByRole('alert')).toHaveTextContent('Discord ID filter is invalid');
  await view.user.click(screen.getByRole('button', { name: 'Last hour' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Discord ID filter is invalid');
  fireEvent.change(screen.getByLabelText('Discord ID'), { target: { value: discordID } });
  fireEvent.submit(screen.getByTestId('log-filters'));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.getByLabelText('Discord ID')).toHaveValue(discordID);
});

it('keeps a repeated key ID in the URL until it is corrected, including across quick ranges', async () => {
  const fetchMock = installEmptyLogs();
  const view = await renderWithProviders(
    <>
      <RoleLogPanel accountId="viewer" role="admin" />
      <HistoryProbe />
    </>,
    {
      station: 'admin',
      role: 'admin',
      route: '/logs?endpoint_key_id=7&endpoint_key_id=8',
    },
  );
  const key = await screen.findByRole('textbox', { name: 'Endpoint key ID' });
  expect(key).toHaveAccessibleDescription(/key ID filter is invalid/);
  await view.user.click(screen.getByRole('button', { name: 'Last hour' }));
  expect(screen.getByTestId('query')).toHaveTextContent('endpoint_key_id=7&endpoint_key_id=8');
  expect(screen.getByTestId('query')).toHaveTextContent('range=1h');
  expect(fetchMock.mock.calls.some(([path]) => String(path).includes('/admin/api/logs?'))).toBe(
    false,
  );
  await view.user.type(key, '8{Enter}');
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(
        ([path]) =>
          String(path).includes('/admin/api/logs?endpoint_key_id=8&') &&
          String(path).includes('lookback_seconds=3600'),
      ),
    ).toBe(true),
  );
  expect(screen.getByTestId('query')).not.toHaveTextContent('endpoint_key_id=7');
});

it('keeps personal log filters limited to the signed-in account', async () => {
  const fetchMock = installEmptyLogs();
  await renderWithProviders(<RoleLogPanel accountId="viewer" role="user" />, {
    station: 'user',
    role: 'user',
    route: '/logs?discord_id=' + discordID,
  });
  expect(screen.queryByLabelText('Discord ID')).toBeNull();
  await waitFor(() =>
    expect(fetchMock.mock.calls.map(([path]) => String(path))).toContain(
      '/api/logs?page=1&page_size=20',
    ),
  );
});

it('keeps a pasted endpoint key ID whole and correctable before updating the URL', async () => {
  const fetchMock = installEmptyLogs();
  const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="admin" />, {
    station: 'admin',
    role: 'admin',
    route: '/logs?user_id=7',
  });
  const form = screen.getByTestId('log-filters');
  await view.user.click(within(form).getByText('More filters · 1'));
  const key = within(form).getByRole('textbox', { name: 'Endpoint key ID' });
  await view.user.click(key);
  await view.user.paste('12345678901234567890');
  await view.user.keyboard('{Enter}');
  expect(key).toHaveValue('12345678901234567890');
  expect(key).toHaveFocus();
  expect(key).toHaveAccessibleDescription(
    'Check the numeric ID. Use up to 19 digits with no leading zero.',
  );
  expect(fetchMock.mock.calls.some(([path]) => String(path).includes('endpoint_key_id='))).toBe(
    false,
  );
  await view.user.clear(key);
  await view.user.paste('9223372036854775807');
  await view.user.keyboard('{Enter}');
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(([path]) =>
        String(path).includes('user_id=7&endpoint_key_id=9223372036854775807'),
      ),
    ).toBe(true),
  );
});
