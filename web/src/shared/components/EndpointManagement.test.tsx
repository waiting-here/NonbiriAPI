import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { defaultStewardPermissions, hasStewardPermission } from '../operations/stewardPermissions';
import { EndpointManagement } from './EndpointManagement';
import copy from '../i18n/common/en.json';

const baseURL = 'https://provider.example/v1?region=eu%2Fwest';
type TagResponses = { patch?: number[]; failRead?: boolean; governed?: boolean };
function fixture(managed = false, state: TagResponses = {}) {
  const requests: {
    path: string;
    method: string;
    params: Record<string, string>;
    body?: unknown;
    key?: string | null;
  }[] = [];
  const page = (data: unknown[]) => ({
    data,
    next_cursor: null,
    pagination: { page: '1', page_size: 20, total_items: String(data.length), total_pages: '1' },
  });
  const user = { user_id: '12', endpoint_count: '1', key_count: '1', enabled_count: '1' };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), location.origin);
      requests.push({
        path: url.pathname,
        params: Object.fromEntries(url.searchParams),
        method: init?.method ?? 'GET',
        key: new Headers(init?.headers).get('Idempotency-Key'),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      expect(url.pathname).toMatch(/^\/api\/steward\/overview\/endpoints/);
      const status =
        init?.method === 'PATCH' ? (state.patch?.shift() ?? 204) : state.failRead ? 503 : 200;
      if (status === 204) return new Response(null, { status });
      if (status !== 200)
        return Response.json(
          { error: { code: status === 409 ? 'conflict' : 'unavailable', message: 'Failed' } },
          { status },
        );
      if (url.pathname.endsWith('/users')) expect(url.searchParams.get('base_url')).toBe(baseURL);
      const data = url.pathname.endsWith('/users')
        ? [user]
        : [
            {
              base_url: baseURL,
              tags: ['user_gateway'],
              manual_tags: ['user_gateway'],
              tag_rules:
                managed || state.governed
                  ? [{ pattern: '*.example', action: 'add', tags: ['user_gateway'] }]
                  : [],
              user_count: '1',
              endpoint_count: '1',
              key_count: '1',
              users: [user],
            },
          ];
      return new Response(JSON.stringify(page(data)), {
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return requests;
}

function Page({
  level = 5,
  read = false,
  tags = false,
}: {
  level?: number;
  read?: boolean;
  tags?: boolean;
}) {
  const policy = defaultStewardPermissions(5);
  policy.permissions['endpoints.read'] = read;
  policy.permissions['endpoints.tags'] = tags;
  const user = { effective_level: level, steward_permissions: policy };
  return (
    <EndpointManagement
      role="steward"
      account="7"
      scopeReady
      canRead={hasStewardPermission(user, 'endpoints.read')}
      canTag={hasStewardPermission(user, 'endpoints.tags')}
    />
  );
}

describe('shared endpoint management', () => {
  it('explains matched rules and prevents manual selection of managed endpoints', async () => {
    const requests = fixture(true);
    await renderWithProviders(<Page level={6} />, { station: 'user', route: '/steward/endpoints' });
    await screen.findByText(baseURL);
    expect(screen.getByText('Manual editing unavailable · Managed by *.example')).toBeVisible();
    expect(screen.getByRole('checkbox', { name: `Select ${baseURL}` })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Select endpoints on this page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add tag' })).toBeDisabled();
    expect(requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it.each([false, true])(
    'requires read permission even when tag permission is %s',
    async (tags) => {
      const requests = fixture();
      await renderWithProviders(<Page tags={tags} />, {
        station: 'user',
        route: '/steward/endpoints',
      });
      expect(await screen.findByText(copy.management.permissions.denied)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Add tag' })).not.toBeInTheDocument();
      expect(requests).toEqual([]);
    },
  );

  it('takes previous endpoints off screen when searching for another user', async () => {
    fixture();
    const view = await renderWithProviders(<Page read />, {
      station: 'user',
      route: '/steward/endpoints',
    });
    await screen.findByText(baseURL);
    const next = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', next);
    await view.user.type(
      screen.getByRole('textbox', { name: copy.management.endpoints.userLabel }),
      '43{Enter}',
    );
    await waitFor(() => expect(next).toHaveBeenCalled());
    expect(screen.queryByText(baseURL)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show users' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: copy.management.endpoints.userLabel })).toHaveValue(
      '43',
    );
  });

  it('grants overview and exact user expansion without tag controls', async () => {
    const requests = fixture();
    const view = await renderWithProviders(<Page read />, {
      station: 'user',
      route: '/steward/endpoints',
    });
    await screen.findByText(baseURL);
    expect(screen.getByText(copy.management.endpoints.readOnly)).toBeVisible();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: 'Show users' }));
    expect(await screen.findByText('12')).toBeVisible();
    expect(requests.some((request) => request.path.endsWith('/users'))).toBe(true);
    expect(requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it.each([5, 6])('uses the same tag editor for authorized actual level %s', async (level) => {
    const requests = fixture();
    const view = await renderWithProviders(<Page level={level} read tags />, {
      station: 'user',
      route: '/steward/endpoints',
    });
    await screen.findByText(baseURL);
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '7', username: 'steward', effective_level: level },
    });
    const editor = screen.getAllByRole('combobox', { name: 'Tags' })[1];
    for (const tag of ['user_gateway', 'steward_gateway', 'invalid_entry']) {
      await view.user.click(
        screen.getByRole('checkbox', { name: 'Select endpoints on this page' }),
      );
      await view.user.selectOptions(editor, tag);
      await view.user.click(screen.getByRole('button', { name: 'Add tag' }));
      await waitFor(() =>
        expect(
          requests.some(
            (request) =>
              request.method === 'PATCH' && (request.body as { tag: string }).tag === tag,
          ),
        ).toBe(true),
      );
      await waitFor(() => expect(screen.getByRole('button', { name: 'Add tag' })).toBeDisabled());
    }
    expect(
      requests.filter((request) => request.method === 'PATCH').map((request) => request.body),
    ).toEqual(
      ['user_gateway', 'steward_gateway', 'invalid_entry'].map((tag) => ({
        base_urls: [baseURL],
        tag,
        add: true,
      })),
    );
  });
});

describe('the current endpoint filters', () => {
  const search = () => screen.getByRole('button', { name: copy.common.search });
  const byId = () => screen.getByRole('textbox', { name: copy.management.endpoints.userLabel });
  const byText = () =>
    screen.getByRole('searchbox', { name: copy.management.endpoints.searchAria });
  const byTag = () => screen.getAllByRole('combobox', { name: copy.management.endpoints.tags })[0];
  const selectAll = () =>
    screen.getByRole('checkbox', { name: copy.management.endpoints.selectAll });
  const open = async (query = '') => {
    const requests = fixture();
    const view = await renderWithProviders(<Page level={6} />, {
      station: 'user',
      route: '/steward/endpoints' + query,
    });
    return { ...view, requests };
  };

  it('applies all typed filters when picking a tag and takes old controls off the screen', async () => {
    const { user, requests } = await open('?q=old&user_id=42');
    await screen.findByText(baseURL);
    await user.click(selectAll());
    await user.clear(byId());
    await user.type(byId(), ' 43 ');
    await user.clear(byText());
    await user.type(byText(), 'provider');
    expect(screen.getByText(copy.common.searchNotApplied)).toBeVisible();
    expect(screen.queryByText(baseURL)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add tag' })).not.toBeInTheDocument();
    await user.selectOptions(byTag(), 'user_gateway');
    await screen.findByText(baseURL);
    expect(requests.at(-1)?.params).toMatchObject({
      q: 'provider',
      user_id: '43',
      tag: 'user_gateway',
      page: '1',
    });
    expect(selectAll()).not.toBeChecked();
    expect(byId()).toHaveValue('43');
  });

  it.each(['0', '01', '+1', '-2', '9223372036854775808', '12345678901234567890'])(
    'keeps an invalid user ID %s until corrected',
    async (raw) => {
      const { requests, user } = await open(
        '?user_id=' + encodeURIComponent(raw) + '&tag=mainstream',
      );
      expect(byId()).toHaveValue(raw);
      expect(byId()).toHaveAccessibleDescription(copy.management.users.userIdInvalid);
      expect(search()).toBeDisabled();
      await user.selectOptions(byTag(), 'other_third_party');
      expect(requests).toHaveLength(0);
      await user.clear(byId());
      await user.type(byId(), ' 9223372036854775807 {Enter}');
      await screen.findByText(baseURL);
      expect(requests.map((r) => r.params.user_id)).toEqual(['9223372036854775807']);
      expect(requests[0].params.tag).toBe('other_third_party');
    },
  );

  it.each(['?q=foo&q=bar&user_id=42', '?user_id=42&user_id=43&q=foo'])(
    'never guesses a repeated endpoint filter %s',
    async (link) => {
      const { requests, user } = await open(link);
      expect(search()).toBeDisabled();
      expect(requests).toHaveLength(0);
      await user.click(screen.getByRole('button', { name: copy.common.clearSingleFilter }));
      await screen.findByText(baseURL);
      expect(requests).toHaveLength(1);
      const params = requests[0].params;
      expect([params.user_id, params.q]).toEqual(
        link.startsWith('?q') ? ['42', undefined] : [undefined, 'foo'],
      );
    },
  );

  it.each(['?tag=other&user_id=42', '?tag=untagged&tag=mainstream&user_id=42'])(
    'requires an explicit choice for %s',
    async (link) => {
      const { requests, user } = await open(link);
      expect(search()).toBeDisabled();
      expect(requests).toHaveLength(0);
      await user.selectOptions(byTag(), '');
      await screen.findByText(baseURL);
      expect(requests).toHaveLength(1);
      expect(requests[0].params).toEqual({ user_id: '42', page: '1', page_size: '20' });
    },
  );

  it('counts bytes of the whole search and checks the next tag against the corrected draft', async () => {
    const long = '例'.repeat(170) + 'abc';
    const { requests, user } = await open('?q=' + encodeURIComponent(long));
    expect(byText()).toHaveValue(long);
    expect(search()).toBeDisabled();
    expect(requests).toHaveLength(0);
    await user.selectOptions(byTag(), 'untagged');
    expect(requests).toHaveLength(0);
    await user.click(byText());
    await user.keyboard('{End}{Backspace}{Enter}');
    await screen.findByText(baseURL);
    expect(requests[0].params).toMatchObject({ q: long.slice(0, -1), tag: 'untagged' });
  });
});

describe('manual endpoint tag changes', () => {
  const words = copy.management.endpoints;
  const checked = () => screen.getByRole('checkbox', { name: 'Select ' + baseURL });
  const add = () => screen.getByRole('button', { name: words.addTag });
  const open = async (state: TagResponses = {}) => {
    const requests = fixture(false, state);
    const view = await renderWithProviders(<Page level={6} />, {
      station: 'user',
      route: '/steward/endpoints',
    });
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '7', username: 'steward', effective_level: 6 },
    });
    await screen.findByText(baseURL);
    const edits = () => requests.filter((entry) => entry.method === 'PATCH');
    return { ...view, requests, edits };
  };

  it('keeps the batch selection after an independent row edit', async () => {
    const { user, edits } = await open();
    await user.click(checked());
    const row = within(screen.getByRole('row', { name: /provider.example/ }));
    await user.click(row.getByText(words.tags, { selector: 'summary strong' }));
    await user.click(row.getByRole('button', { name: words.tag.user_gateway }));
    await row.findByText(words.tagsSaved);
    expect(edits().map((entry) => entry.body)).toEqual([
      { base_urls: [baseURL], tag: 'user_gateway', add: false },
    ]);
    expect(checked()).toBeChecked();
    expect(add()).toBeEnabled();
    await user.click(add());
    await waitFor(() => expect(checked()).not.toBeChecked());
    expect(row.queryByText(words.tagsSaved)).toBeNull();
    expect(edits()[1]?.key).not.toBe(edits()[0]?.key);
  });

  it('does not silently restore a selection after changing the applied filter twice', async () => {
    const { user } = await open();
    await user.click(checked());
    const filter = screen.getAllByRole('combobox', { name: words.tags })[0];
    await user.selectOptions(filter, 'user_gateway');
    await screen.findByText(baseURL);
    expect(checked()).not.toBeChecked();
    await user.selectOptions(filter, '');
    await screen.findByText(baseURL);
    expect(checked()).not.toBeChecked();
  });

  it('retries the original batch even after the search or list changes', async () => {
    const { user, edits } = await open({ patch: [503, 204] });
    await user.click(checked());
    await user.selectOptions(
      screen.getAllByRole('combobox', { name: words.tags })[1],
      'user_gateway',
    );
    await user.click(screen.getByRole('button', { name: words.removeTag }));
    await screen.findByText(words.tagUnknown);
    expect(checked()).toBeDisabled();
    expect(add()).toBeDisabled();
    expect(edits()).toHaveLength(1);
    await user.type(
      screen.getByRole('textbox', { name: copy.management.endpoints.userLabel }),
      '43',
    );
    expect(screen.getByText(baseURL)).toBeVisible();
    await user.click(screen.getByRole('button', { name: words.retryTag }));
    await screen.findByText(words.tagsSaved);
    expect(edits()[0].key).toBeTruthy();
    expect(edits()[0].body).toEqual({ base_urls: [baseURL], tag: 'user_gateway', add: false });
    expect(edits()).toEqual([edits()[0], edits()[0]]);
    expect(screen.queryByText(words.tagUnknown)).toBeNull();
  });

  it('only retries the list after the tag change succeeded', async () => {
    const state: TagResponses = {};
    const { user, edits, requests } = await open(state);
    await user.click(checked());
    state.failRead = true;
    await user.click(add());
    await screen.findByText(words.tagsSaved);
    const refresh = await screen.findByRole('button', { name: words.reloadList });
    expect(screen.queryByRole('checkbox', { name: 'Select ' + baseURL })).toBeNull();
    expect(add()).toBeDisabled();
    state.failRead = false;
    await user.click(refresh);
    await waitFor(() => expect(checked()).toBeEnabled());
    expect(checked()).not.toBeChecked();
    expect(edits()).toHaveLength(1);
    expect(requests.filter((entry) => entry.method === 'GET')).toHaveLength(3);
  });

  it('rechecks rule coverage and forgets ineligible addresses after a rejected edit', async () => {
    const state: TagResponses = { patch: [409] };
    const { user, edits, queryClient } = await open(state);
    await user.click(checked());
    state.governed = true;
    await user.click(add());
    await screen.findByText('Manual editing unavailable · Managed by *.example');
    expect(checked()).toBeDisabled();
    expect(checked()).not.toBeChecked();
    expect(screen.queryByRole('button', { name: words.retryTag })).toBeNull();
    state.governed = false;
    await queryClient.invalidateQueries({ queryKey: ['user', 'operations', 'endpoints'] });
    await waitFor(() => expect(checked()).toBeEnabled());
    expect(checked()).not.toBeChecked();
    expect(edits()).toHaveLength(1);
  });
});
