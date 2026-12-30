import permissionCopy from '../i18n/common/en.json';
import { defaultStewardPermissions } from '@shared/operations/stewardPermissions';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { EndpointPolicies } from './EndpointPolicies';
import type { EndpointBackoffPolicy } from '@shared/operations/endpointPolicies';
vi.mock('./AsyncLeaveDialog', () => ({ AsyncLeaveDialog: () => null }));
const identity = { connector_type: 'openai-compatible', base_url: 'https://provider.example/v1' };
const initial: EndpointBackoffPolicy = {
  ...identity,
  revision: '2',
  rules: [{ kind: 'code', value: 'quota_empty', period: 'auto' }],
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
function fixture(
  write?: (body: Record<string, unknown>, init: RequestInit) => Promise<Response>,
  readDetail?: (url: URL, init?: RequestInit) => Promise<Response>,
) {
  const requests: string[] = [];
  const writes: RequestInit[] = [];
  let policy = initial;
  let failList = false;
  let routeCount = 1;
  let routeMode: 'worker' | 'legacy' | 'direct' = 'worker';
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input), 'https://example.test');
      requests.push(url.pathname + url.search);
      if (init?.method === 'PUT') {
        writes.push(init);
        if (write) return write(JSON.parse(String(init.body)), init);
        policy = { ...policy, ...JSON.parse(String(init.body)), revision: '3' };
        return json(policy);
      }
      if (url.pathname.endsWith('/endpoint-backoff-options'))
        return json({ connector_types: ['openai-compatible', 'google-gemini'] });
      if (url.pathname.endsWith('/egress/cloudflare-routes'))
        return json({
          enabled: true,
          mode: routeMode,
          worker_origin: routeMode === 'worker' ? 'https://worker.example' : '',
          routes: Array.from({ length: routeCount }, (_, index) => ({
            source_base_url:
              index === 0 ? identity.base_url : `https://provider-${index}.example/v1`,
            gateway_origin: 'https://gateway.example',
            credential_header: 'X-Api-Key',
            credential_query_parameter: 'key',
            retain_credential_header: true,
          })),
        });
      if (url.pathname.endsWith('/endpoint-backoff-policy'))
        if (readDetail) return readDetail(url, init);
      if (url.pathname.endsWith('/endpoint-backoff-policy'))
        return json({
          ...policy,
          connector_type: url.searchParams.get('connector_type'),
          base_url: url.searchParams.get('base_url'),
        });
      if (failList) return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
      const size = Number(url.searchParams.get('page_size') || 20);
      const pages = Math.ceil(91 / size);
      const page = Math.min(Number(url.searchParams.get('page') || 1), pages);
      return json({
        data: [
          {
            ...identity,
            revision: policy.revision,
            rule_count: String(policy.rules.length),
            key_count: '21',
          },
        ],
        next_cursor: null,
        pagination: {
          page: String(page),
          page_size: size,
          total_items: '91',
          total_pages: String(pages),
        },
      });
    }),
  );
  return {
    requests,
    writes,
    update: (next: EndpointBackoffPolicy) => {
      policy = next;
    },
    failList: (value: boolean) => {
      failList = value;
    },
    routeMode: (value: typeof routeMode) => {
      routeMode = value;
    },
    routeCount: (value: number) => {
      routeCount = value;
    },
  };
}
async function open(
  route = '/endpoint-policies?page=2&page_size=10&q=provider',
  role: 'admin' | 'steward' = 'admin',
) {
  const view = await renderWithProviders(
    <EndpointPolicies role={role} accountId="fixture-admin" />,
    { station: role === 'admin' ? 'admin' : 'user', route },
  );
  if (role === 'admin') {
    act(() => {
      view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    });
  }
  return view;
}
afterEach(() => vi.unstubAllGlobals());
describe('endpoint policy management', () => {
  it('explains rejected searches and counts the actual query before applying it', async () => {
    const data = fixture();
    const { user } = await open();
    const search = await screen.findByRole('searchbox', { name: 'Search endpoints' });
    const submit = screen.getByRole('button', { name: 'Search' });
    await screen.findByText(identity.base_url);
    const before = data.requests.length;
    const long = 'https://north.example/' + 'a'.repeat(112);
    fireEvent.change(search, { target: { value: long } });
    expect(search).toHaveValue(long);
    expect(search).toHaveAccessibleDescription(/128/);
    expect(submit).toBeDisabled();
    await user.click(search);
    await user.keyboard('{Enter}');
    expect(data.requests).toHaveLength(before);
    fireEvent.change(search, { target: { value: 'a\u0001b' } });
    expect(search).toHaveAccessibleDescription(/control/i);
    const exact = '🌊'.repeat(128);
    fireEvent.change(search, { target: { value: ' ' + exact + ' ' } });
    expect(submit).toBeEnabled();
    await user.click(submit);
    await waitFor(() => expect(data.requests).toHaveLength(before + 1));
    const applied = new URL(data.requests.at(-1)!, 'https://example.test').searchParams;
    expect(applied.get('q')).toBe(exact);
    expect(applied.get('page')).toBe('1');
    expect(applied.get('page_size')).toBe('10');
    expect(search).toHaveValue(exact);
  });

  it('restores the private outbound route filter and its page on browser back', async () => {
    const data = fixture();
    data.routeCount(21);
    function RouteHistory() {
      const location = useLocation();
      const navigate = useNavigate();
      if (location.pathname === '/other')
        return <button onClick={() => navigate(-1)}>Return via history</button>;
      return (
        <>
          <output aria-label="Current URL">{location.pathname + location.search}</output>
          <button onClick={() => navigate('/other')}>Other page</button>
          <EndpointPolicies role="admin" accountId="fixture-admin" />
        </>
      );
    }
    const view = await renderWithProviders(<RouteHistory />, {
      station: 'admin',
      route: '/endpoint-policies?view=routes',
    });
    act(() =>
      view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } }),
    );
    let panel = within(screen.getByRole('tabpanel', { name: 'Outbound routes' }));
    const search = await panel.findByRole('searchbox', { name: 'Search' });
    await view.user.type(search, 'provider-');
    fireEvent.change(panel.getByRole('combobox', { name: 'Items per page' }), {
      target: { value: '10' },
    });
    const jump = panel.getByRole('textbox', { name: 'Go to page' });
    fireEvent.change(jump, { target: { value: '2' } });
    fireEvent.keyDown(jump, { key: 'Enter' });
    await waitFor(() => expect(panel.getByText('https://provider-20.example/v1')).toBeVisible());
    expect(screen.getByLabelText('Current URL')).not.toHaveTextContent('provider-');
    await view.user.click(screen.getByRole('button', { name: 'Other page' }));
    await view.user.click(screen.getByRole('button', { name: 'Return via history' }));
    panel = within(await screen.findByRole('tabpanel', { name: 'Outbound routes' }));
    expect(await panel.findByRole('searchbox', { name: 'Search' })).toHaveValue('provider-');
    expect(panel.getByRole('textbox', { name: 'Go to page' })).toHaveValue('2');
    expect(panel.getByText('https://provider-20.example/v1')).toBeVisible();
  });
  it.each([5, 6])('opens an old routes bookmark as rules only for level %i', async (level) => {
    const data = fixture();
    const view = await renderWithProviders(<EndpointPolicies role="steward" accountId="7" />, {
      station: 'user',
      route: '/endpoint-policies?view=routes&routes_page=2&q=provider',
    });
    const policy = defaultStewardPermissions(level);
    policy.permissions['charity.backoff'] = true;
    act(() => {
      view.queryClient.setQueryData(
        ['user', 'operations', 'steward', 'endpoint-policies', 'routes', '7:' + level + ':0'],
        {
          enabled: false,
          mode: 'worker',
          worker_origin: 'https://old-worker.example',
          routes: [],
        },
      );
      view.queryClient.setQueryData(['user', 'session'], {
        user: { id: '7', effective_level: level, steward_permissions: policy },
      });
    });
    expect(await screen.findByRole('button', { name: 'Edit rules' })).toBeVisible();
    expect(screen.getByRole('searchbox', { name: 'Search endpoints' })).toHaveValue('provider');
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByText(/outbound routes|old-worker.example/i)).toBeNull();
    expect(data.requests.some((path) => path.includes('cloudflare-routes'))).toBe(false);
    expect(data.requests.some((path) => path.includes('endpoint-backoff-policies'))).toBe(true);
    act(() =>
      view.queryClient.setQueryData(['user', 'session'], {
        user: { id: '8', effective_level: 5, steward_permissions: defaultStewardPermissions(5) },
      }),
    );
    expect(await screen.findByText(permissionCopy.management.permissions.denied)).toBeVisible();
    expect(screen.queryByText('https://provider.example/v1')).toBeNull();
  });

  it('retains list filters, page and draft while switching tabs and returning', async () => {
    const data = fixture();
    const view = await open();
    await view.user.click(await screen.findByRole('button', { name: 'Edit rules' }));
    fireEvent.change(await screen.findByLabelText('Rule 1 value'), {
      target: { value: 'draft-kept' },
    });
    await view.user.click(screen.getByRole('tab', { name: 'Outbound routes' }));
    await screen.findByText('https://gateway.example');
    expect(screen.getByText('Header: X-Api-Key and query parameter: key')).toBeVisible();
    expect(screen.getByText('https://worker.example')).toBeVisible();
    expect(
      screen.getByText(
        'The universal Worker takes priority. These legacy endpoint routes are not used.',
      ),
    ).toBeVisible();
    expect(screen.getByText(/Check connectivity and health separately/)).toBeVisible();
    await view.user.click(screen.getByRole('tab', { name: 'Extra backoff rules' }));
    expect(screen.getByLabelText('Rule 1 value')).toHaveValue('draft-kept');
    await view.user.click(screen.getByRole('button', { name: 'Back to endpoints' }));
    expect(screen.getByRole('searchbox')).toHaveValue('provider');
    expect(screen.getByLabelText('Go to page')).toHaveValue('2');
    await view.user.click(screen.getByRole('button', { name: 'Edit rules' }));
    expect(screen.getByLabelText('Rule 1 value')).toHaveValue('draft-kept');
    expect(data.writes).toHaveLength(0);
  });
  it.each(['worker', 'legacy', 'direct'] as const)(
    'shows only useful legacy empty state for %s mode',
    async (mode) => {
      const data = fixture();
      data.routeCount(0);
      data.routeMode(mode);
      await open('/endpoint-policies?view=routes');
      const panel = screen.getByRole('tabpanel', { name: 'Outbound routes' });
      await within(panel).findByText('Forwarding service');
      expect(
        within(panel).getByText(/connects directly to the fixed Codex endpoints/),
      ).toBeVisible();
      const status = {
        worker: /Model lists and key checks use the universal Cloudflare Worker/,
        legacy: /Model lists and key checks use matching legacy routes/,
        direct: /model lists and key checks go directly to the provider/,
      };
      expect(within(panel).getByText(status[mode])).toBeVisible();
      if (mode === 'worker') {
        expect(within(panel).getByText('https://worker.example')).toBeVisible();
        expect(
          within(panel).queryByRole('heading', { name: 'No legacy endpoint routes configured' }),
        ).not.toBeInTheDocument();
      } else {
        expect(
          within(panel).getByRole('heading', { name: 'No legacy endpoint routes configured' }),
        ).toBeVisible();
      }
      expect(within(panel).queryByRole('table')).not.toBeInTheDocument();
    },
  );
  it('changes list size and jumps to a specified page', async () => {
    const data = fixture();
    const view = await open();
    fireEvent.change(await screen.findByLabelText('Items per page'), { target: { value: '20' } });
    await waitFor(() =>
      expect(data.requests.some((path) => path.includes('page=1&page_size=20'))).toBe(true),
    );
    await waitFor(() => expect(screen.getByLabelText('Go to page')).toBeEnabled());
    fireEvent.change(await screen.findByLabelText('Go to page'), { target: { value: '4' } });
    fireEvent.keyDown(screen.getByLabelText('Go to page'), { key: 'Enter' });
    await waitFor(() =>
      expect(data.requests.some((path) => path.includes('page=4&page_size=20'))).toBe(true),
    );
    await waitFor(() => expect(view.container).toHaveTextContent('91'));
  });
  it('paginates loaded routes locally, keeps the page across tabs and clamps a shorter refresh', async () => {
    const data = fixture();
    data.routeCount(21);
    const view = await open('/endpoint-policies?view=routes');
    const panel = screen.getByRole('tabpanel', { name: 'Outbound routes' });
    await within(panel).findByRole('table');
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Items per page' }), {
      target: { value: '10' },
    });
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Go to page' }), {
      target: { value: '2' },
    });
    fireEvent.keyDown(within(panel).getByRole('textbox', { name: 'Go to page' }), { key: 'Enter' });
    expect(within(panel).getByRole('textbox', { name: 'Go to page' })).toHaveValue('2');
    expect(within(panel).getAllByRole('row')).toHaveLength(11);
    await view.user.click(screen.getByRole('tab', { name: 'Extra backoff rules' }));
    await view.user.click(screen.getByRole('tab', { name: 'Outbound routes' }));
    expect(within(panel).getByRole('textbox', { name: 'Go to page' })).toHaveValue('2');
    data.routeCount(5);
    await view.user.click(within(panel).getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(within(panel).getAllByRole('row')).toHaveLength(6));
    expect(within(panel).queryByRole('textbox', { name: 'Go to page' })).not.toBeInTheDocument();
    expect(within(panel).getByText('5 items')).toBeVisible();
    data.routeCount(21);
    await view.user.click(within(panel).getByRole('button', { name: 'Refresh' }));
    expect(await within(panel).findByRole('textbox', { name: 'Go to page' })).toHaveValue('1');
    expect(within(panel).getByRole('combobox', { name: 'Items per page' })).toHaveValue('10');
  });
  it('reorders, removes and clears rules without resetting key state', async () => {
    const data = fixture();
    const view = await open();
    await view.user.click(await screen.findByRole('button', { name: 'Edit rules' }));
    await view.user.click(await screen.findByRole('button', { name: 'Add rule' }));
    fireEvent.change(screen.getByLabelText('Rule 2 match'), { target: { value: 'message' } });
    fireEvent.change(screen.getByLabelText('Rule 2 value'), { target: { value: 'quota message' } });
    fireEvent.change(screen.getByLabelText('Rule 2 period'), { target: { value: 'week' } });
    await view.user.click(screen.getByRole('button', { name: 'Move rule 2 up' }));
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(data.writes).toHaveLength(1));
    expect(JSON.parse(String(data.writes[0]!.body))).toEqual({
      ...identity,
      expected_revision: '2',
      rules: [{ kind: 'message', value: 'quota message', period: 'week' }, initial.rules[0]],
    });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument(),
    );
    await view.user.click(screen.getByRole('button', { name: 'Remove rule 2' }));
    await view.user.click(screen.getByRole('button', { name: 'Remove rule 1' }));
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(data.writes).toHaveLength(2));
    expect(JSON.parse(String(data.writes[1]!.body))).toEqual({
      ...identity,
      expected_revision: '3',
      rules: [],
    });
  });
  it('preserves a conflicting draft while updating its expected revision', async () => {
    let attempts = 0;
    const data = fixture(async (body) =>
      attempts++ === 0
        ? json({ error: { code: 'revision_conflict', message: 'Changed elsewhere' } }, 409)
        : json({ ...body, revision: '6' }),
    );
    const view = await open();
    await view.user.click(await screen.findByRole('button', { name: 'Edit rules' }));
    fireEvent.change(await screen.findByLabelText('Rule 1 value'), {
      target: { value: 'my-rule' },
    });
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    data.update({
      ...initial,
      revision: '5',
      rules: [{ kind: 'code', value: 'other-rule', period: 'day' }],
    });
    await view.user.click(await screen.findByRole('button', { name: 'Load latest' }));
    await waitFor(() => expect(screen.getByLabelText('Rule 1 value')).not.toBeDisabled());
    expect(screen.getByLabelText('Rule 1 value')).toHaveValue('my-rule');
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(data.writes).toHaveLength(2));
    expect(JSON.parse(String(data.writes[1]!.body))).toMatchObject({
      expected_revision: '5',
      rules: [{ value: 'my-rule' }],
    });
  });
  it('cancels a conflict reread when returning to the list and ignores its late response', async () => {
    let reads = 0;
    let signal: AbortSignal | null | undefined;
    let finish: ((response: Response) => void) | undefined;
    fixture(
      async () => json({ error: { code: 'revision_conflict', message: 'Changed' } }, 409),
      async (_url, init) => {
        if (++reads === 1) return json(initial);
        signal = init?.signal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      },
    );
    const view = await open();
    await view.user.click(await screen.findByRole('button', { name: 'Edit rules' }));
    fireEvent.change(await screen.findByLabelText('Rule 1 value'), {
      target: { value: 'preserved-on-return' },
    });
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await view.user.click(await screen.findByRole('button', { name: 'Load latest' }));
    await waitFor(() => expect(reads).toBe(2));
    await view.user.click(screen.getByRole('button', { name: 'Back to endpoints' }));
    expect(signal?.aborted).toBe(true);
    finish!(json({ ...initial, revision: '9', rules: [] }));
    await view.user.click(screen.getByRole('button', { name: 'Edit rules' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Load latest' })).toBeEnabled());
    expect(screen.getByLabelText('Rule 1 value')).toHaveValue('preserved-on-return');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });
  it('retries an unknown save with the same body and idempotency key', async () => {
    let attempts = 0;
    const data = fixture(async (body) => {
      if (attempts++ === 0) throw new TypeError('Connection lost');
      return json({ ...body, revision: '3' });
    });
    const view = await open();
    await view.user.click(await screen.findByRole('button', { name: 'Edit rules' }));
    fireEvent.change(await screen.findByLabelText('Rule 1 value'), {
      target: { value: 'retry-me' },
    });
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await view.user.click(await screen.findByRole('button', { name: 'Retry the original action' }));
    await waitFor(() => expect(data.writes).toHaveLength(2));
    expect(data.writes[0]!.body).toEqual(data.writes[1]!.body);
    expect(new Headers(data.writes[0]!.headers).get('Idempotency-Key')).toBe(
      new Headers(data.writes[1]!.headers).get('Idempotency-Key'),
    );
  });
  it('refreshes a confirmed save after a list failure without writing twice', async () => {
    const data = fixture(async (body) => {
      data.failList(true);
      return json({ ...body, revision: '3' });
    });
    const view = await open();
    await view.user.click(await screen.findByRole('button', { name: 'Edit rules' }));
    fireEvent.change(await screen.findByLabelText('Rule 1 value'), {
      target: { value: 'saved-rule' },
    });
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    const check = await screen.findByRole('button', { name: 'Check again' });
    data.failList(false);
    await view.user.click(check);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument(),
    );
    expect(data.writes).toHaveLength(1);
    expect(screen.getByLabelText('Rule 1 value')).toHaveValue('saved-rule');
  });
  it('opens a preconfigured endpoint using the actual connector registry without writing', async () => {
    const data = fixture();
    const view = await open();
    await view.user.click(await screen.findByRole('button', { name: 'Configure an endpoint' }));
    fireEvent.change(await screen.findByLabelText('Connector type'), {
      target: { value: 'google-gemini' },
    });
    fireEvent.change(screen.getByLabelText('Complete base URL'), {
      target: { value: 'https://new.example/v1' },
    });
    await view.user.click(screen.getByRole('button', { name: 'Open rule editor' }));
    await screen.findByLabelText('Rule 1 value');
    expect(
      data.requests.some(
        (path) =>
          path.includes('connector_type=google-gemini') &&
          path.includes('base_url=https%3A%2F%2Fnew.example%2Fv1'),
      ),
    ).toBe(true);
    await view.user.click(screen.getByRole('button', { name: 'Back to endpoints' }));
    const configure = await screen.findByRole('button', { name: 'Configure an endpoint' });
    await waitFor(() => expect(configure).toHaveFocus());
    expect(data.writes).toHaveLength(0);
  });
  it('refuses default level 5 and ordinary users before loading privileged content', async () => {
    const data = fixture();
    const view = await open('/endpoint-policies', 'steward');
    expect(screen.getByRole('alert')).toHaveTextContent(
      permissionCopy.management.permissions.denied,
    );
    expect(data.requests).toHaveLength(0);
    function setLevel(level: number) {
      act(() => {
        view.queryClient.setQueryData(['user', 'session'], {
          user: { id: '7', effective_level: level },
        });
      });
    }
    setLevel(5);
    await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
    expect(data.requests).toHaveLength(0);
    setLevel(6);
    await screen.findByRole('button', { name: 'Edit rules' });
    expect(
      data.requests.some((path) => path.startsWith('/api/steward/endpoint-backoff-policies')),
    ).toBe(true);
    setLevel(5);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Edit rules' })).not.toBeInTheDocument(),
    );
  });
  it('hides the entire privileged workspace immediately after a denied save', async () => {
    fixture(async () => json({ error: { code: 'forbidden', message: 'Permission revoked' } }, 403));
    const view = await open();
    await view.user.click(await screen.findByRole('button', { name: 'Edit rules' }));
    fireEvent.change(await screen.findByLabelText('Rule 1 value'), {
      target: { value: 'revoked' },
    });
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('alert');
    await waitFor(() => expect(screen.queryByLabelText('Rule 1 value')).not.toBeInTheDocument());
  });
});
