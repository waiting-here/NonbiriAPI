vi.mock('@shared/components/AsyncLeaveDialog', () => ({ AsyncLeaveDialog: () => null }));
import { charityKeys } from '@shared/operations/charity';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import copy from '../i18n/common/en.json';
import { renderWithProviders } from '../../../test/unit/support';
import { CharityPage } from '../../admin/pages/CharityPage';
import { CharityManagement } from './CharityManagement';

const sourceKey = (index: number) => `dsg_${'A'.repeat(41)}${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[index]}A`;
const safeSource = {
  kind: 'custom',
  connector_type: 'openai-compatible',
  base_url: 'https://source-0.example.test/v1',
};
const handling = {
  state: 'pending',
  revision: '1',
  processed_at: null,
  processed_by_role: null,
  closed_at: null,
  closed_reason: null,
};
const key = (index: number, state = 'available') => ({
  id: String(index + 11),
  endpoint_key_id: String(index + 111),
  display_head: `head${index + 11}`,
  display_tail: 'tail',
  safe_source: safeSource,
  physical_enabled: true,
  charity_state: state,
  limits: { price: null, calls: null, tokens: null },
  usage: {
    price_used: '0',
    price_inflight: '0',
    calls_used: '0',
    calls_inflight: '0',
    tokens_used: '0',
    tokens_inflight: '0',
  },
  token_reserve: 32,
  authorized_expires_at: null,
  expires_at: null,
  failure_disable_threshold: '10',
  smart_backoff: null,
  streak: { generation: '1', count: '0', failure_disabled: false },
  ended_reason: null,
  safe_note: `note${index + 11}`,
  max_concurrency: 0,
  max_rpm: 0,
  binding_count: '0',
  idle: true,
});
function donation(pending = false, keyCount = 21) {
  return {
    id: '7',
    status: pending ? 'pending' : 'approved',
    revision: '1',
    handling,
    description: 'Shared donation',
    review_result: pending ? null : { decision: 'approve', reason: 'Accepted', reviewed_at: 10 },
    keys: Array.from({ length: keyCount }, (_, index) =>
      key(index, pending ? 'pending' : 'available'),
    ),
    owner: { user_id: '7', discord_id: null, display_name: 'Synthetic donor' },
    reviewer: pending ? null : { user_id: '9', role: 'admin' },
    created_at: 1,
    updated_at: 10,
  };
}
function summary(value: ReturnType<typeof donation>) {
  const { keys, ...header } = value;
  return {
    ...header,
    key_count: String(keys.length),
    source_count: '1',
    sources: [safeSource],
    state_counts: {
      rate_limited: '0',
      pending: value.status === 'pending' ? String(keys.length) : '0',
      available: value.status === 'approved' ? String(keys.length) : '0',
      disabled: '0',
      suspended: '0',
      exhausted: '0',
      expired: '0',
      ended: '0',
    },
  };
}
function page<T>(rows: T[], url: URL) {
  const size = Number(url.searchParams.get('page_size') ?? 20);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const number = Math.min(Number(url.searchParams.get('page') ?? 1), pages);
  return {
    data: rows.slice((number - 1) * size, number * size),
    next_cursor: null,
    pagination: {
      page: String(number),
      page_size: size,
      total_items: String(rows.length),
      total_pages: String(pages),
    },
  };
}
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
function Probe() {
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="url">{useLocation().search}</output>
      <button type="button" onClick={() => navigate(-1)}>
        Browser back
      </button>
    </>
  );
}
function install(pending = false, role: 'admin' | 'steward' = 'admin', keyCount = 21) {
  const root = role === 'admin' ? '/admin/api' : '/api/steward';
  let current = donation(pending, keyCount);
  const requests: URL[] = [];
  const reviews: {
    expected_revision: string;
    key_settings: { donation_key_id: string; safe_note: string }[];
  }[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input), 'http://admin.test');
    requests.push(url);
    const method = init?.method ?? 'GET';
    if (url.pathname === '/admin/api/session')
      return json({ admin: { username: 'fixture-admin' } });
    if (url.pathname === '/admin/api/time-zones' || url.pathname === '/api/time-zones')
      return json({ version: 'go1.26.6-zoneinfo', zones: ['America/Indianapolis', 'UTC'] });
    if (url.pathname === `${root}/donation-sources`)
      return json(
        page(
          Array.from({ length: 21 }, (_, index) => ({
            source_key: sourceKey(index),
            safe_source: { ...safeSource, base_url: `https://source-${index}.example.test/v1` },
            donation_count: '1',
            key_count: '21',
            usable_key_count: '21',
            pending_donation_count: '1',
          })),
          url,
        ),
      );
    if (url.pathname === `${root}/donations`) return json(page([summary(current)], url));
    if (url.pathname === `${root}/time-context`) return json({ mode: 'site', offset_minutes: 0 });
    if (url.pathname === `${root}/donations/7/uses` && method === 'GET') return json(page([], url));
    if (url.pathname === `${root}/donations/7`) return json(current);
    if (url.pathname.endsWith('/binding-options') && method === 'GET') return json(page([], url));
    if (
      url.pathname === `${root}/donations/7/keys` ||
      url.pathname === `${root}/donation-sources/${sourceKey(0)}/keys`
    ) {
      return json(
        page(
          current.keys.map((entry) => ({
            ...entry,
            donation_id: '7',
            key_id: entry.id,
            donation_revision: current.revision,
            rule_count: '0',
            rules: [],
            handling,
          })),
          url,
        ),
      );
    }
    if (url.pathname === `${root}/donations/7/review` && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      reviews.push(body);
      current = { ...donation(false, keyCount), revision: '2' };
      return json(current);
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}${url.search}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    requests,
    reviews,
    expireKey: (index: number) => {
      current.keys[index]!.charity_state = 'expired';
    },
    approveKey: (index: number) => {
      Object.assign(current.keys[index]!, { charity_state: 'available', can_manage: true });
    },
    setRevision: (revision: string) => {
      current = { ...current, revision };
    },
  };
}

it.each(['admin', 'steward'] as const)(
  'does not load an unfiltered %s donation queue for an unusable search link',
  async (role) => {
    const fixture = install(true, role);
    const invalid = 'a'.repeat(129);
    const view = await renderWithProviders(
      <CharityManagement frame={role} accountId="donor-filter-link" />,
      {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'level5',
        locale: 'en',
        route: '/charity?charity_section=donations&donor_user_id=7&q=' + invalid,
      },
    );
    const input = await screen.findByRole('searchbox');
    expect(input).toHaveValue(invalid);
    expect(input).toHaveAccessibleDescription(/128/);
    const lists = () => fixture.requests.filter((url) => url.pathname.endsWith('/donations'));
    expect(lists()).toHaveLength(0);
    expect(screen.queryByText('Shared donation')).toBeNull();
    await view.user.clear(input);
    await view.user.type(input, 'Shared{Enter}');
    await screen.findAllByText('Shared donation');
    expect(lists()).toHaveLength(1);
    expect(lists()[0]!.searchParams.get('q')).toBe('Shared');
    expect(lists()[0]!.searchParams.get('user_id')).toBe('7');
  },
);

it.each(['admin', 'steward'] as const)(
  'keeps unresolved %s donation links out of lists and batch selection',
  async (role) => {
    const fixture = install(true, role);
    const view = await renderWithProviders(
      <>
        <CharityManagement frame={role} accountId="queue-filter-errors" />
        <Probe />
      </>,
      {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'level5',
        locale: 'en',
        route:
          '/charity?charity_section=donations&q=Shared&donations_page=2&donations_page_size=10&keep=x' +
          '&donor_user_id=9223372036854775808&donor_discord_id=100000000000000000000&handling=archived&donation_status=approved&donation_status=closed',
      },
    );
    const lists = () => fixture.requests.filter((url) => url.pathname.endsWith('/donations'));
    const params = () => new URLSearchParams(screen.getByTestId('url').textContent ?? '');
    const site = await screen.findByRole('textbox', { name: 'Site user ID' });
    const discord = screen.getByRole('textbox', { name: 'Discord ID' });
    expect(site).toBeVisible();
    expect(site).toHaveValue('9223372036854775808');
    expect(site).toHaveAccessibleDescription(/too large/);
    expect(discord).toHaveValue('100000000000000000000');
    expect(discord).toHaveAccessibleDescription(/20 digits/);
    expect(lists()).toHaveLength(0);
    expect(screen.queryByText('Shared donation')).toBeNull();
    await view.user.click(screen.getByRole('button', { name: 'Batch actions' }));
    const reset = screen.getByRole('menuitem', { name: 'Reset failure counts' });
    expect(reset).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(reset);
    expect(view.container.querySelector('.failure-reset-control')).toBeNull();
    await view.user.keyboard('{Escape}');
    await view.user.clear(site);
    await view.user.type(site, '9223372036854775807');
    await view.user.clear(discord);
    await view.user.type(discord, '99999999999999999999');
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
    await view.user.selectOptions(
      screen.getByRole('combobox', { name: 'Handling status' }),
      'pending',
    );
    expect(params().getAll('donation_status')).toEqual(['approved', 'closed']);
    expect(params().get('donor_user_id')).toBe('9223372036854775808');
    const status = screen
      .getAllByRole('combobox')
      .find((field) => field.getAttribute('aria-invalid') === 'true')!;
    await view.user.selectOptions(status, 'approved');
    expect(site).toHaveValue('9223372036854775807');
    expect(discord).toHaveValue('99999999999999999999');
    expect(lists()).toHaveLength(0);
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findAllByText('Shared donation');
    expect(lists()).toHaveLength(1);
    expect(Object.fromEntries(lists()[0]!.searchParams)).toEqual({
      handling: 'pending',
      review_status: 'approved',
      q: 'Shared',
      page: '1',
      page_size: '10',
      user_id: '9223372036854775807',
      discord_id: '99999999999999999999',
    });
    expect(params().get('keep')).toBe('x');
    await view.user.click(screen.getByRole('button', { name: 'Browser back' }));
    await waitFor(() => expect(site).toHaveValue('9223372036854775808'));
    expect(screen.queryByText('Shared donation')).toBeNull();
    expect(lists()).toHaveLength(1);
  },
);

it('can clear just one repeated filter and keeps a pending donor out of batch selection', async () => {
  const fixture = install(true);
  const view = await renderWithProviders(
    <>
      <CharityManagement frame="admin" accountId="queue-duplicates" />
      <Probe />
    </>,
    {
      station: 'admin',
      role: 'admin',
      locale: 'en',
      route:
        '/charity?charity_section=donations&q=First&q=Second&donor_user_id=7&donor_user_id=8&donor_discord_id=840000000000000001&handling=processed',
    },
  );
  const lists = () => fixture.requests.filter((url) => url.pathname.endsWith('/donations'));
  const search = await screen.findByRole('searchbox');
  expect(search).toHaveAttribute('aria-invalid', 'true');
  const site = screen.getByRole('textbox', { name: 'Site user ID' });
  expect(site).toHaveAttribute('aria-invalid', 'true');
  await view.user.click(
    within(search.closest('.nb-field')! as HTMLElement).getByRole('button', {
      name: 'Clear this filter',
    }),
  );
  expect(screen.getByTestId('url')).toHaveTextContent('donor_user_id=7&donor_user_id=8');
  expect(lists()).toHaveLength(0);
  await view.user.type(site, '7{Enter}');
  await screen.findAllByText('Shared donation');
  expect(lists()).toHaveLength(1);
  expect(Object.fromEntries(lists()[0]!.searchParams)).toMatchObject({
    handling: 'processed',
    user_id: '7',
    discord_id: '840000000000000001',
  });
  expect(lists()[0]!.searchParams.has('q')).toBe(false);
  await view.user.click(screen.getByRole('button', { name: 'Batch actions' }));
  await view.user.click(screen.getByRole('menuitem', { name: 'Reset failure counts' }));
  const reset = screen.getByRole('button', { name: 'Reset all matching keys' });
  expect(reset).toBeEnabled();
  await view.user.type(site, '0');
  const hint = screen.getByText(copy.common.searchNotApplied);
  expect(hint).toBeVisible();
  expect(hint).toHaveAttribute('role', 'status');
  expect(reset).toBeDisabled();
  await view.user.selectOptions(screen.getByRole('combobox', { name: 'Queue order' }), 'newest');
  await waitFor(() => expect(lists().at(-1)?.searchParams.get('sort')).toBe('newest'));
  expect(lists().at(-1)?.searchParams.get('user_id')).toBe('7');
  expect(site).toHaveValue('70');
  expect(screen.getByText(copy.common.searchNotApplied)).toBeVisible();
  expect(reset).toBeDisabled();
  await view.user.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(lists().at(-1)?.searchParams.get('user_id')).toBe('70'));
  expect(screen.queryByText(copy.common.searchNotApplied)).toBeNull();
  expect(fixture.requests.some((url) => url.pathname.includes('failure-streak-reset'))).toBe(false);
});

it('keeps a valid donation review available when the queue link needs a correction', async () => {
  const fixture = install(true);
  await renderWithProviders(<CharityManagement frame="admin" accountId="queue-independent" />, {
    station: 'admin',
    role: 'admin',
    locale: 'en',
    route: '/charity?charity_section=donations&donor_user_id=0007&donation_id=7',
  });
  expect(await screen.findByRole('heading', { name: 'Donation review' })).toBeVisible();
  expect(fixture.requests.some((url) => url.pathname.endsWith('/donations/7'))).toBe(true);
  expect(fixture.requests.some((url) => url.pathname.endsWith('/donations'))).toBe(false);
});

it.each(['zh', 'en'] as const)(
  'distinguishes the three %s pending review scopes in the list and its active filters',
  async (locale) => {
    const fixture = install(true);
    const view = await renderWithProviders(
      <CharityManagement frame="admin" accountId="queue-pending-scopes" />,
      {
        station: 'admin',
        role: 'admin',
        locale,
        route: '/charity?charity_section=donations',
      },
    );
    await screen.findAllByText('Shared donation');
    await view.user.click(
      screen.getByText(locale === 'zh' ? '更多筛选' : 'More filters', { exact: true }),
    );
    const statuses = screen.getByRole('combobox', {
      name: locale === 'zh' ? '捐赠状态' : 'Donation status',
    }) as HTMLSelectElement;
    const options = Array.from(statuses.options).map((option) => option.label);
    expect(new Set(options).size).toBe(options.length);
    for (const code of ['any_pending', 'pending', 'approved_pending']) {
      const option = Array.from(statuses.options).find((item) => item.value === code)!;
      await view.user.selectOptions(statuses, option);
      await waitFor(() =>
        expect(
          fixture.requests
            .filter((u) => u.pathname.endsWith('/donations'))
            .at(-1)
            ?.searchParams.get('review_status'),
        ).toBe(code),
      );
      expect(view.container.querySelector('.nb-chips')).toHaveTextContent(option.label);
    }
  },
);

it.each(['admin', 'steward'] as const)(
  'applies exact donor IDs and clears both in the %s review queue',
  async (role) => {
    const fixture = install(true, role);
    const view = await renderWithProviders(
      <CharityManagement frame={role} accountId="donor-filter-account" />,
      {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'level5',
        locale: 'en',
        route: '/charity?charity_section=donations',
      },
    );
    await screen.findAllByText('Shared donation');
    await view.user.click(screen.getByText('More filters', { exact: true }));
    await view.user.type(screen.getByRole('textbox', { name: 'Site user ID' }), '7');
    await view.user.type(screen.getByRole('textbox', { name: 'Discord ID' }), '840000000000000001');
    expect(screen.getAllByRole('button', { name: 'Search' })).toHaveLength(1);
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(
        fixture.requests
          .filter((url) => url.pathname.endsWith('/donations'))
          .at(-1)
          ?.searchParams.get('discord_id'),
      ).toBe('840000000000000001'),
    );
    expect(
      fixture.requests
        .filter((url) => url.pathname.endsWith('/donations'))
        .at(-1)
        ?.searchParams.get('user_id'),
    ).toBe('7');
    await view.user.click(screen.getAllByRole('button', { name: 'Reset' }).at(-1)!);
    await waitFor(() =>
      expect(
        fixture.requests
          .filter((url) => url.pathname.endsWith('/donations'))
          .at(-1)
          ?.searchParams.has('user_id'),
      ).toBe(false),
    );
    expect(
      fixture.requests
        .filter((url) => url.pathname.endsWith('/donations'))
        .at(-1)
        ?.searchParams.has('discord_id'),
    ).toBe(false);
  },
);
function installBindingNavigation(
  role: 'admin' | 'steward',
  forbidden = false,
  sourceTypes: ('automatic' | 'manual')[] = ['manual'],
) {
  const fixture = install(false, role);
  const root = role === 'admin' ? '/admin/api' : '/api/steward';
  const previousFetch = globalThis.fetch;
  const models = Array.from({ length: 21 }, (_, index) => ({
    recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
    effective_discount: { source: 'none', percent: 100, next_change_at: null },
    server_now: 1800000000,

    model_types: ['chat_completions', 'embeddings'],
    route_strategy: 'expiry_weighted',
    id: String(index + 1),
    provider: 'Provider',
    model: `Model${index + 1}`,
    full_name: `[公益]Provider/Model${index + 1}`,
    enabled: true,
    allowed_levels: [1, 2, 3, 4, 5],
    public_description: '',
    pricing: { mode: 'per_request', user_price: '1', donor_reward: '0' },
    discount: { enabled: false, percent: 0, start_at: null, end_at: null },
    transport_rule: 'passthrough',
    cloudflare_proxy_enabled: false,
    cloudflare_proxy_mode: 'direct',
    flatten_tool_calls: false,
    revision: '1',
    binding_revision: '1',
    binding_count: '1',
    rolling_success: { sample_count: '0', success_count: '0', percent: null },
    created_at: 1,
    updated_at: 1,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input), 'http://admin.test');
      expect(init?.method ?? 'GET').toBe('GET');
      if (url.pathname === `${root}/charity-models`) return json(page(models, url));
      if (url.pathname === `${root}/charity-models/1`) return json(models[0]);
      if (url.pathname === `${root}/charity-models/1/bindings`)
        return json({
          binding_revision: '1',
          bindings: [
            {
              targets: [],
              id: '3',
              ord: 0,
              donation_id: '7',
              donation_key_id: '31',
              source: {
                connector_type: 'openai-compatible',
                canonical_base_url: safeSource.base_url,
                display_head: 'head31',
                display_tail: 'tail',
              },
              upstream_model_id: 'embedding-model',
              source_types: sourceTypes,
            },
          ],
        });
      if (forbidden && url.pathname === `${root}/donations/7/keys`)
        return json({ error: { code: 'forbidden', message: 'Permission lost' } }, 403);
      return previousFetch(input, init);
    }),
  );
  return { ...fixture, root };
}
afterEach(() => vi.unstubAllGlobals());

describe('managed donation page integration', () => {
  it('returns a direct binding link to its key even without a separate key selection', async () => {
    install(false, 'steward', 2);
    const view = await renderWithProviders(
      <CharityManagement frame="steward" accountId="review-account" />,
      {
        station: 'user',
        role: 'level6',
        route: '/charity?charity_section=donations&donation_id=7&binding_key=12',
      },
    );
    const title = await screen.findByRole('heading', { name: 'Add service connections' });
    await waitFor(() => expect(title.closest('.nb-detail-target')).toHaveFocus());
    await view.user.click(screen.getByRole('button', { name: 'Return to donation settings' }));
    const buttons = await screen.findAllByRole('button', {
      name: 'Bind this key to a charity model',
    });
    expect(buttons).toHaveLength(2);
    await waitFor(() => expect(buttons[1]).toHaveFocus());
  });

  it.each([
    ['admin', '31', '3', ''],
    ['steward', '22', '2', '&donation_keys_page=1'],
    ['steward', '31', '3', '&donation_key=12'],
  ] as const)(
    'reads the binding page before returning to the %s key list for key %s',
    async (role, id, pageNumber, selection) => {
      const { requests } = install(false, role, 21);
      const view = await renderWithProviders(
        <>
          <CharityManagement frame={role} accountId="review-account" />
          <Probe />
        </>,
        {
          station: role === 'admin' ? 'admin' : 'user',
          role: role === 'admin' ? 'admin' : 'level6',
          route:
            '/charity?charity_section=donations&donation_id=7&donation_keys_page_size=10' +
            `&binding_key=${id}&keep=list${selection}`,
        },
      );
      const title = await screen.findByRole('heading', { name: 'Add service connections' });
      await waitFor(() => expect(title.closest('.nb-detail-target')).toHaveFocus());
      const reads = requests.filter((url) => url.pathname.endsWith('/donations/7/keys'));
      expect(reads.map((url) => url.searchParams.get('page'))).toEqual([pageNumber]);
      const options = requests.filter((url) => url.pathname.endsWith('/binding-options'));
      expect(options).toHaveLength(1);
      expect(options[0]!.pathname).toContain(`/donations/7/keys/${id}/`);

      await view.user.click(screen.getByRole('button', { name: 'Return to donation settings' }));
      const url = screen.getByTestId('url');
      expect(url).toHaveTextContent('keep=list');
      expect(url).not.toHaveTextContent('binding_key');
      if (selection.includes('donation_key=')) {
        expect(url).toHaveTextContent('donation_key=12');
        expect(url).toHaveTextContent('donation_keys_page=1');
        const heading = await screen.findByRole('heading', { name: /head12/ });
        await waitFor(() => expect(heading).toHaveFocus());
      } else {
        expect(url).toHaveTextContent(`donation_keys_page=${pageNumber}`);
        const heading = await screen.findByRole('heading', { name: new RegExp('head' + id) });
        const trigger = within(heading.closest('section')!).getByRole('button', {
          name: 'Bind this key to a charity model',
        });
        await waitFor(() => expect(trigger).toHaveFocus());
      }
    },
  );

  it.each([
    ['admin', '99', 'The selected key isn’t in this view.'],
    ['steward', '98', 'The selected key isn’t in this view.'],
    ['steward', '12', 'Charity sharing has ended for this key.'],
  ] as const)(
    'keeps the %s review and queue available for a stale binding link to key %s',
    async (role, id, reason) => {
      const { requests, expireKey } = install(false, role, 2);
      expireKey(1);
      const view = await renderWithProviders(
        <>
          <CharityManagement frame={role} accountId="review-account" />
          <Probe />
        </>,
        {
          station: role === 'admin' ? 'admin' : 'user',
          role: role === 'admin' ? 'admin' : 'level6',
          route:
            '/charity?charity_section=donations&donation_id=7&donation_status=approved' +
            `&binding_donation=7&binding_key=${id}&binding_target=3&binding_use=5` +
            '&binding_service=chat_completions&keep=other' +
            (id === '98' ? '&donation_key=98' : id === '99' ? '&donation_key=11' : ''),
        },
      );
      const back = await screen.findByRole('button', { name: 'Return to list' });
      await waitFor(() => expect(back.closest('.nb-detail-target')).toHaveFocus());
      expect(await screen.findByText(reason)).toBeVisible();
      expect(screen.getByRole('heading', { name: 'Donation review' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Return to donation settings' })).toBeNull();
      expect(requests.some((url) => url.pathname.endsWith('/binding-options'))).toBe(false);

      await view.user.click(back);
      const url = screen.getByTestId('url');
      expect(url).not.toHaveTextContent('binding_');
      expect(url).toHaveTextContent('donation_status=approved');
      expect(url).toHaveTextContent('keep=other');
      expect(screen.queryByText(reason)).toBeNull();
    },
  );

  it('drops a stale binding when the reviewer chooses another key in the finder', async () => {
    const { requests } = install(false, 'admin', 21);
    const view = await renderWithProviders(
      <>
        <CharityManagement frame="admin" accountId="review-account" />
        <Probe />
      </>,
      {
        station: 'admin',
        role: 'admin',
        route:
          '/charity?charity_section=donations&donation_id=7&donation_keys_page_size=10' +
          '&binding_key=99&binding_service=chat_completions&keep=active',
      },
    );
    const notice = await screen.findByText('The selected key isn’t in this view.');
    const finder = screen.getByRole('searchbox', { name: 'Find a key' });
    await view.user.type(finder, '#31{Enter}');
    const target = await screen.findByRole('heading', { name: /head31/ });
    await waitFor(() => expect(target).toHaveFocus());
    expect(notice).not.toBeInTheDocument();
    const url = screen.getByTestId('url');
    expect(url).toHaveTextContent('donation_key=31');
    expect(url).toHaveTextContent('donation_keys_page=3');
    expect(url).toHaveTextContent('keep=active');
    expect(url).not.toHaveTextContent('binding_');
    expect(requests.some((entry) => entry.pathname.endsWith('/binding-options'))).toBe(false);
    await view.user.click(screen.getByText('Browser back', { exact: true }));
    expect(await screen.findByText('The selected key isn’t in this view.')).toBeVisible();
  });

  it('focuses the review instead of a binding form for a key awaiting approval', async () => {
    const { requests } = install(true, 'admin', 1);
    await renderWithProviders(<CharityManagement frame="admin" accountId="review-account" />, {
      station: 'admin',
      role: 'admin',
      route: '/charity?charity_section=donations&donation_id=7&binding_key=11',
    });
    const back = await screen.findByRole('button', { name: 'Return to list' });
    await waitFor(() => expect(back.closest('.nb-detail-target')).toHaveFocus());
    expect(screen.queryByRole('heading', { name: 'Add service connections' })).toBeNull();
    expect(requests.some((url) => url.pathname.endsWith('/binding-options'))).toBe(false);
  });

  it.each([
    ['admin', '11', false],
    ['admin', '12', true],
    ['steward', '11', false],
    ['steward', '12', true],
  ] as const)(
    'checks the requested key for a mixed %s donation before opening binding %s',
    async (role, id, approved) => {
      const { requests, approveKey } = install(true, role, 2);
      approveKey(1);
      await renderWithProviders(<CharityManagement frame={role} accountId="review-account" />, {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'level6',
        route: `/charity?charity_section=donations&donation_id=7&binding_key=${id}`,
      });
      const destination = approved
        ? await screen.findByRole('heading', { name: 'Add service connections' })
        : await screen.findByRole('button', { name: 'Return to list' });
      await waitFor(() => expect(destination.closest('.nb-detail-target')).toHaveFocus());
      if (!approved) {
        expect(await screen.findByText('This donation key is awaiting approval.')).toBeVisible();
        expect(screen.queryByRole('heading', { name: 'Add service connections' })).toBeNull();
      }
      const options = requests.filter((url) => url.pathname.endsWith('/binding-options'));
      expect(options).toHaveLength(approved ? 1 : 0);
      if (approved) expect(options[0]!.pathname).toContain('/donations/7/keys/12/');
    },
  );

  it.each([
    ['admin', 1, '11'],
    ['steward', 12, '22'],
  ] as const)('returns from binding to the exact %s donation key', async (role, size, id) => {
    install(false, role, size);
    const view = await renderWithProviders(
      <>
        <CharityManagement frame={role} accountId="review-account" />
        <Probe />
      </>,
      {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'level6',
        route:
          '/charity?charity_section=donations&donation_id=7&donation_keys_page_size=10' +
          (size > 1 ? '&donation_keys_page=2&donation_key=21' : ''),
      },
    );
    const bind = async () => {
      const buttons = await screen.findAllByRole('button', {
        name: 'Bind this key to a charity model',
      });
      return buttons[buttons.length - 1];
    };
    const trigger = await bind();
    trigger.focus();
    await view.user.keyboard('{Enter}');
    const title = await screen.findByRole('heading', { name: 'Add service connections' });
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toContainElement(title);
    expect(screen.getByTestId('url')).toHaveTextContent('binding_key=' + id);
    await view.user.click(
      screen.getByRole('button', { name: 'Create a model and continue binding' }),
    );
    const form = await screen.findByRole('heading', { name: 'Create charity model' });
    await waitFor(() => expect(form.closest('.nb-detail-target')).toHaveFocus());
    await view.user.click(screen.getByRole('button', { name: 'Return to donation settings' }));
    expect(await screen.findByRole('heading', { name: 'Add service connections' })).toBe(title);
    await waitFor(() => expect(title.closest('.nb-detail-target')).toHaveFocus());
    await view.user.click(screen.getByRole('button', { name: 'Return to donation settings' }));
    const restored = await bind();
    await waitFor(() => expect(restored).toHaveFocus());
    expect(screen.getByTestId('url')).toHaveTextContent('donation_key=' + id);
    expect(screen.getByTestId('url')).not.toHaveTextContent('binding_key=');
    if (size > 1) expect(screen.getByTestId('url')).toHaveTextContent('donation_keys_page=2');
  });

  it.each(['admin', 'steward'] as const)(
    'returns from a key binding to a fresh %s review while retaining the donation queue',
    async (role) => {
      install(false, role, 11);
      const root = role === 'admin' ? '/admin/api' : '/api/steward';
      const previousFetch = globalThis.fetch;
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(async (input, init) => {
          const url = new URL(String(input), 'http://admin.test');
          if (url.pathname === `${root}/donations`) {
            const current = summary(donation(false, 11));
            return json(
              page(
                [
                  ...Array.from({ length: 10 }, (_, index) => ({
                    ...current,
                    id: String(index + 100),
                    description: `Other donation ${index + 1}`,
                  })),
                  current,
                ],
                url,
              ),
            );
          }
          if (url.pathname.endsWith('/binding-options')) return json(page([], url));
          return previousFetch(input, init);
        }),
      );
      const view = await renderWithProviders(
        <>
          <CharityManagement frame={role} accountId="review-account" />
          <Probe />
        </>,
        {
          station: role === 'admin' ? 'admin' : 'user',
          role: role === 'admin' ? 'admin' : 'level6',
          route:
            '/charity?charity_section=donations&handling=pending&q=Shared&donation_status=approved' +
            '&donations_page=2&donations_page_size=10&donation_id=7&donation_key=21' +
            '&donation_keys_page=2&donation_keys_page_size=10&binding_donation=7&binding_key=21&keep=other',
        },
      );
      await screen.findByRole('heading', { name: 'Add service connections' });
      await view.user.click(screen.getByRole('button', { name: 'Return to list' }));
      const params = new URLSearchParams(screen.getByTestId('url').textContent ?? '');
      for (const name of [
        'donation_id',
        'donation_key',
        'donation_keys_page',
        'donation_keys_page_size',
        'binding_donation',
        'binding_key',
        'binding_target',
      ])
        expect(params.has(name), name).toBe(false);
      expect(Object.fromEntries(params)).toMatchObject({
        handling: 'pending',
        q: 'Shared',
        donation_status: 'approved',
        donations_page: '2',
        donations_page_size: '10',
        keep: 'other',
      });
      await view.user.click(await screen.findByRole('button', { name: 'Review' }));
      expect(await screen.findByRole('heading', { name: 'Donation review' })).toBeVisible();
      expect(
        screen.queryByRole('heading', { name: 'Add service connections' }),
      ).not.toBeInTheDocument();
      await view.user.click(screen.getByText('Browser back', { exact: true }));
      await view.user.click(screen.getByText('Browser back', { exact: true }));
      expect(await screen.findByRole('heading', { name: 'Add service connections' })).toBeVisible();
    },
  );

  it('clears only workflow parameters on account and role changes even when only new parameters remain', async () => {
    const newParameters =
      'source_key_state=disabled&donation_id=7&donation_key=21&donation_from=sources&donation_keys_page=3&donation_keys_page_size=50&model_workspace=new&binding_donation=7&binding_key=21&binding_target=1&keep=other';
    function IdentityHarness() {
      const [step, setStep] = useState(0);
      const navigate = useNavigate();
      const frame = step < 2 ? 'admin' : 'steward';
      const account = step === 0 ? 'first-account' : 'second-account';
      return (
        <>
          <button type="button" onClick={() => setStep((current) => current + 1)}>
            Change management identity
          </button>
          <button type="button" onClick={() => navigate(`?${newParameters}`)}>
            Restore workflow query
          </button>
          <CharityManagement
            key={`${frame}:${account}`}
            frame={frame}
            accountId={account}
            trainee={step === 2}
          />
          <Probe />
        </>
      );
    }
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), 'http://admin.test');
        if (url.pathname.endsWith('/time-context'))
          return json({ mode: 'site', offset_minutes: 0 });
        return json(page([], url));
      }),
    );
    const view = await renderWithProviders(<IdentityHarness />, {
      station: 'admin',
      route: `/charity?${newParameters}`,
    });
    expect(screen.getByTestId('url')).toHaveTextContent('source_key_state=disabled');
    await view.user.click(screen.getByRole('button', { name: 'Change management identity' }));
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent(/^\?keep=other$/));
    await view.user.click(screen.getByRole('button', { name: 'Restore workflow query' }));
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('binding_target=1'));
    await view.user.click(screen.getByRole('button', { name: 'Change management identity' }));
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent(/^\?keep=other$/));
  });

  it.each([
    { role: 'admin', locale: 'zh', unavailable: '来源已不可用' },
    { role: 'admin', locale: 'en', unavailable: 'Source no longer available' },
    { role: 'steward', locale: 'zh', unavailable: '来源已不可用' },
    { role: 'steward', locale: 'en', unavailable: 'Source no longer available' },
  ] as const)(
    '$role shows an empty-source binding as unavailable in $locale',
    async ({ role, locale, unavailable }) => {
      installBindingNavigation(role, false, []);
      await renderWithProviders(<CharityManagement frame={role} accountId="1" />, {
        station: role === 'admin' ? 'admin' : 'user',
        locale,
        route: '/charity?charity_section=models&charity_model=1',
      });

      expect(await screen.findByText(unavailable)).toBeVisible();
      const bindingRow = screen.getByRole('row', { name: /embedding-model/ });
      expect(bindingRow).toHaveTextContent(unavailable);
    },
  );

  it.each(['admin', 'steward'] as const)(
    '%s opens a bound key on its own page and returns to the selected model and filters',
    async (role) => {
      const { requests, root } = installBindingNavigation(role);
      const view = await renderWithProviders(
        <>
          <CharityManagement frame={role} accountId="1" />
          <Probe />
        </>,
        {
          station: role === 'admin' ? 'admin' : 'user',
          route:
            '/charity?tab=charity&charity_section=models&models_page=2&model_q=Model&charity_model=1&donation_keys_page=9',
        },
      );
      await view.user.click(await screen.findByRole('button', { name: 'Manage donated key #31' }));
      const heading = /^#31 ·\s*Service key head31…tail$/;
      const selected = await screen.findByRole('heading', { name: heading });
      expect(selected.closest('section.is-selected')).toBeVisible();
      expect(
        screen.queryByRole('heading', { name: /Service key head11…tail$/ }),
      ).not.toBeInTheDocument();
      expect(
        requests.some(
          (url) =>
            url.pathname === `${root}/donations/7/keys` && url.searchParams.get('page') === '2',
        ),
      ).toBe(true);
      await view.user.click(screen.getByRole('button', { name: 'Return to model configuration' }));
      expect(await screen.findByRole('heading', { name: '[公益]Provider/Model1' })).toBeVisible();
      expect(screen.queryByText('[公益]Provider/Model21')).not.toBeInTheDocument();
      const params = new URLSearchParams(screen.getByTestId('url').textContent ?? '');
      expect(params.get('charity_model')).toBe('1');
      expect(params.get('models_page')).toBe('2');
      expect(params.get('model_q')).toBe('Model');
      expect(params.get('tab')).toBe('charity');
      expect(params.has('donation_id')).toBe(false);
      expect(params.has('donation_key')).toBe(false);
      await view.user.click(screen.getByRole('button', { name: 'Browser back' }));
      expect(await screen.findByRole('heading', { name: heading })).toBeVisible();
    },
  );
  it.each(['admin', 'steward'] as const)(
    '%s clears the management view when opening a bound key loses permission',
    async (role) => {
      installBindingNavigation(role, true);
      const lost = vi.fn();
      const view = await renderWithProviders(
        <CharityManagement frame={role} accountId="1" onCapabilityLoss={lost} />,
        {
          station: role === 'admin' ? 'admin' : 'user',
          route: '/charity?charity_section=models&charity_model=1',
        },
      );
      await view.user.click(await screen.findByRole('button', { name: 'Manage donated key #31' }));
      await waitFor(() => expect(lost).toHaveBeenCalled());
      expect(
        screen.queryByRole('heading', { name: /Service key head31…tail$/ }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Manage donated key #31' }),
      ).not.toBeInTheDocument();
      expect(screen.queryByText('Synthetic donor')).not.toBeInTheDocument();
    },
  );
  it('retains an open recurring draft across skewed header and key-page revision refreshes', async () => {
    // Revision skew needs one editor; pagination cases retain the full fixture.
    const fixture = install(false, 'admin', 1);
    const initialFetch = globalThis.fetch;
    let holdKeys = false;
    let releaseKeys!: () => void;
    const keysGate = new Promise<void>((resolve) => {
      releaseKeys = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input), 'http://admin.test');
        if (url.pathname === '/admin/api/donations/7/keys/11/recurring-limits') {
          return json({
            donation_id: '7',
            key_id: '11',
            donation_revision: '1',
            server_now: 1_800_000_000,
            rules: [],
          });
        }
        if (holdKeys && url.pathname === '/admin/api/donations/7/keys') await keysGate;
        return initialFetch(input, init);
      }),
    );
    const view = await renderWithProviders(<CharityPage />, {
      station: 'admin',
      route: '/charity?donation_id=7',
    });
    await screen.findByRole('heading', { name: 'Service key head11…tail' });
    const disclosure = view.container.querySelector(
      'details.recurring-limits-disclosure',
    ) as HTMLDetailsElement;
    await view.user.click(disclosure.querySelector('summary')!);
    await waitFor(() => expect(disclosure.textContent).toContain('Add recurring rule'));
    await view.user.click(within(disclosure).getByRole('button', { name: 'Add recurring rule' }));
    fireEvent.change(within(disclosure).getByRole('textbox', { name: 'Limit' }), {
      target: { value: '77' },
    });
    await waitFor(() =>
      expect(
        within(disclosure).getByRole('button', { name: 'Save recurring limits' }),
      ).toBeEnabled(),
    );
    holdKeys = true;
    fixture.setRevision('2');
    let refresh!: Promise<void>;
    act(() => {
      refresh = view.queryClient.invalidateQueries({ queryKey: charityKeys.root('admin') });
    });
    await waitFor(() =>
      expect(
        view.queryClient
          .getQueriesData({ queryKey: charityKeys.root('admin') })
          .some(
            ([, data]) =>
              data && typeof data === 'object' && 'revision' in data && data.revision === '2',
          ),
      ).toBe(true),
    );
    expect(disclosure).toBeInTheDocument();
    expect(disclosure.open).toBe(true);
    expect(within(disclosure).getByRole('textbox', { name: 'Limit' })).toHaveValue('77');
    expect(
      within(disclosure).getByRole('button', { name: 'Save recurring limits' }),
    ).toBeDisabled();
    await act(async () => {
      releaseKeys();
      await refresh;
    });
    expect(disclosure).toBeInTheDocument();
    expect(disclosure.open).toBe(true);
    expect(within(disclosure).getByRole('textbox', { name: 'Limit' })).toHaveValue('77');
    await waitFor(() =>
      expect(
        within(disclosure).getByRole('button', { name: 'Save recurring limits' }),
      ).toBeEnabled(),
    );
  });

  it('keeps a selected model outside the current page and search, including browser return', async () => {
    const models = Array.from({ length: 21 }, (_, index) => ({
      recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
      effective_discount: { source: 'none', percent: 100, next_change_at: null },
      server_now: 1800000000,

      model_types: ['chat_completions', 'embeddings'],
      route_strategy: 'expiry_weighted',
      id: String(index + 1),
      provider: 'Provider',
      model: `Model${index + 1}`,
      full_name: `[公益]Provider/Model${index + 1}`,
      enabled: true,
      allowed_levels: [1, 2, 3, 4, 5],
      public_description: '',
      pricing: { mode: 'per_request', user_price: '1', donor_reward: '0' },
      discount: { enabled: false, percent: 0, start_at: null, end_at: null },
      transport_rule: 'passthrough',
      cloudflare_proxy_enabled: false,
      cloudflare_proxy_mode: 'direct',
      flatten_tool_calls: false,
      revision: '1',
      binding_revision: '0',
      binding_count: '0',
      rolling_success: { sample_count: '0', success_count: '0', percent: null },
      created_at: 1,
      updated_at: 1,
    }));
    let detailReads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), 'http://admin.test');
        if (url.pathname === '/admin/api/session')
          return json({ admin: { username: 'fixture-admin' } });
        if (url.pathname === '/admin/api/time-zones')
          return json({ version: 'go1.26.6-zoneinfo', zones: ['America/Indianapolis', 'UTC'] });
        if (url.pathname === '/admin/api/charity-models')
          return json(
            page(
              models.filter((model) => model.full_name.includes(url.searchParams.get('q') ?? '')),
              url,
            ),
          );
        if (url.pathname === '/admin/api/charity-models/1') {
          detailReads++;
          return json(models[0]);
        }
        if (url.pathname === '/admin/api/charity-models/1/bindings')
          return json({ bindings: [], binding_revision: '0' });
        if (url.pathname === '/admin/api/charity-models/1/binding-donations')
          return json({ data: [], next_cursor: null });
        if (url.pathname === '/admin/api/donation-sources') return json(page([], url));
        throw new Error(`Unexpected model request: ${url.pathname}${url.search}`);
      }),
    );
    const view = await renderWithProviders(
      <>
        <CharityPage />
        <Probe />
      </>,
      { station: 'admin', route: '/charity?charity_section=models&models_page=2&charity_model=1' },
    );
    expect(await screen.findByRole('heading', { name: '[公益]Provider/Model1' })).toBeVisible();
    expect(screen.queryByText('[公益]Provider/Model21')).not.toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: 'Return to list' }));
    expect(await screen.findByText('[公益]Provider/Model21')).toBeVisible();
    const filter = screen.getByRole('button', { name: 'Search' }).closest('form')!;
    const search = within(filter).getByRole('searchbox', { name: 'Search models' });
    await view.user.type(search, 'absent');
    await view.user.click(within(filter).getByRole('button', { name: 'Search' }));
    expect(
      await screen.findByRole('heading', { name: 'No matching charity models' }),
    ).toBeVisible();
    expect(screen.getByText(copy.common.workflow.trySearch)).toBeVisible();
    expect(
      screen.queryByRole('heading', { name: '[公益]Provider/Model1' }),
    ).not.toBeInTheDocument();
    expect(detailReads).toBe(1);
    expect(screen.getByTestId('url')).toHaveTextContent('model_q=absent');
    await view.user.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(await screen.findByText('[公益]Provider/Model21')).toBeVisible();
    expect(screen.getByRole('searchbox', { name: 'Search models' })).toHaveValue('');
    await view.user.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(await screen.findByRole('heading', { name: '[公益]Provider/Model1' })).toBeVisible();
    expect(screen.getByTestId('url')).toHaveTextContent('charity_model=1');
    expect(screen.getByTestId('url')).toHaveTextContent('models_page=2');
  });
  it('opens an off-page source key and returns to both original page contexts', async () => {
    const { requests } = install();
    const view = await renderWithProviders(
      <>
        <CharityPage />
        <Probe />
      </>,
      {
        station: 'admin',
        route: `/charity?charity_section=sources&sources_page=2&source_key=${sourceKey(0)}&source_keys_page=2&source_scope=all`,
      },
    );
    await view.user.click(await screen.findByRole('button', { name: 'Manage donated key #31' }));
    await waitFor(() =>
      expect(
        requests.some(
          (url) =>
            url.pathname === '/admin/api/donations/7/keys' && url.searchParams.get('page') === '2',
        ),
      ).toBe(true),
    );
    expect(await screen.findByRole('heading', { name: 'Donation keys' })).toBeVisible();
    expect(screen.getByTestId('url')).toHaveTextContent('donation_id=7');
    expect(screen.getByTestId('url')).toHaveTextContent('donation_key=31');
    await view.user.click(screen.getByRole('button', { name: 'Return to list' }));
    expect(await screen.findByRole('button', { name: 'Manage donated key #31' })).toBeVisible();
    const params = new URLSearchParams(screen.getByTestId('url').textContent ?? '');
    expect(params.get('sources_page')).toBe('2');
    expect(params.get('source_keys_page')).toBe('2');
    expect(params.get('source_key')).toBe(sourceKey(0));
    expect(params.has('donation_id')).toBe(false);
  });

  it(
    'retains review drafts on separate pages and submits every key in one revision',
    { timeout: 20_000 },
    async () => {
      const { reviews } = install(true);
      await renderWithProviders(<CharityPage />, {
        station: 'admin',
        route: '/charity?donation_id=7',
      });
      const heading = await screen.findByRole('heading', { name: 'Review pending submission' });
      const card = heading.closest('section')!;
      const firstReviewNote = () =>
        within(card.querySelector('h4')!.closest('section')!).getByRole('textbox', {
          name: 'Review note',
        });
      const firstNote = firstReviewNote();
      fireEvent.change(firstNote, { target: { value: 'first page note' } });
      fireEvent.click(
        within(card.querySelector('nav.page-pagination')!).getByRole('button', { name: 'Next' }),
      );
      const lastNote = within(card).getByLabelText('Review note');
      fireEvent.change(lastNote, { target: { value: 'second page note' } });
      fireEvent.click(
        within(card.querySelector('nav.page-pagination')!).getByRole('button', {
          name: 'Previous',
        }),
      );
      expect(firstReviewNote()).toHaveValue('first page note');
      const reason = within(card).getByRole('textbox', { name: 'Reason' });
      act(() => {
        fireEvent.change(reason, { target: { value: 'Reviewed all pages' } });
      });
      fireEvent.click(
        within(card).getByText('Approve donation', { selector: 'button', exact: true }),
      );
      await waitFor(() => expect(reviews).toHaveLength(1));
      expect(reviews[0].expected_revision).toBe('1');
      expect(reviews[0].key_settings).toHaveLength(21);
      expect(reviews[0].key_settings.map((row) => row.donation_key_id)).toEqual([
        '11',
        '12',
        '13',
        '14',
        '15',
        '16',
        '17',
        '18',
        '19',
        '20',
        '21',
        '22',
        '23',
        '24',
        '25',
        '26',
        '27',
        '28',
        '29',
        '30',
        '31',
      ]);
      expect(reviews[0].key_settings.find((row) => row.donation_key_id === '11')?.safe_note).toBe(
        'first page note',
      );
      expect(reviews[0].key_settings.find((row) => row.donation_key_id === '31')?.safe_note).toBe(
        'second page note',
      );
    },
  );
});
