import { unboundCandidate } from '../../../../test/fixtures/resourceScopes';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import {
  charityKeys,
  normalizeAdminCharityModel,
  type CharityBindingCandidate,
  type CharityTarget,
} from '@shared/operations/charity';
import * as pages from '@shared/operations/charityPages';
import { ModelsPanel } from './CharityModels';
import { CharityTargets } from './CharityTargets';

vi.mock('../AsyncLeaveDialog', () => ({ AsyncLeaveDialog: () => null }));
vi.mock('./BindingAddForm', () => ({ BindingAddForm: () => null }));

const model = {
  id: '31',
  provider: 'Provider',
  model: 'binding-test',
  full_name: '[公益]Provider/binding-test',
  enabled: true,
  model_types: ['embeddings'],
  route_strategy: 'ordered',
  allowed_levels: [1],
  public_description: '',
  transport_rule: 'passthrough',
  flatten_tool_calls: false,
  cloudflare_proxy_enabled: false,
  cloudflare_proxy_mode: 'legacy',
  pricing: { mode: 'per_request', user_price: '1', donor_reward: '0' },
  discount: { enabled: false, percent: 0, start_at: null, end_at: null },
  recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
  effective_discount: { source: 'none', percent: 100, next_change_at: null },
  server_now: 1800000000,
  revision: '1',
  binding_revision: '1',
  binding_count: '2',
  rolling_success: { sample_count: '0', success_count: '0', percent: null },
  created_at: 1,
  updated_at: 1,
};
const source = {
  connector_type: 'openai-compatible',
  canonical_base_url: 'https://example.test/v1',
  display_head: 'head',
  display_tail: 'tail',
};
const binding = (id: string, ord: number) => ({
  targets: [],
  id,
  ord,
  donation_key_id: '21',
  donation_id: '7',
  upstream_model_id: `upstream-${id}`,
  source,
  source_types: ['automatic'],
});
const candidate = {
  ...unboundCandidate,
  donation_key_id: '21',
  donation_id: '7',
  upstream_model_id: 'new-upstream',
  source,
  source_types: ['automatic'],
  native_services: ['embeddings'],
  model_types: ['embeddings'],
  service_routes: [{ operation: 'embeddings', native_service: 'embeddings', mode: 'native' }],
  capabilities: { can_bind: true, unavailable_reason: null },
} as CharityBindingCandidate;
const json = (body: unknown, status = 200) => Response.json(body, { status });

function fixture(
  options: {
    unknown?: boolean;
    refreshFailure?: boolean;
    conflict?: boolean;
    candidate?: CharityBindingCandidate;
    currentTargets?: CharityTarget[];
    receipt?: 'confirmed' | 'wrong binding' | 'wrong revision';
    laterEdit?: boolean;
  } = {},
) {
  let rows = [{ ...binding('41', 0), targets: options.currentTargets ?? [] }, binding('42', 1)];
  let revision = '1';
  let reads = 0;
  let failedRefresh = false;
  const writes: { method: string; body: Record<string, unknown>; key: string | null }[] = [];
  vi.spyOn(pages, 'getManagedBindingCandidatesPage').mockResolvedValue({
    data: [options.candidate ?? candidate],
    next_cursor: null,
    pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input), window.location.origin);
      const method = init?.method ?? 'GET';
      if (method === 'GET') {
        if (url.pathname.endsWith('/bindings')) {
          reads++;
          if (options.refreshFailure && writes.length && !failedRefresh) {
            failedRefresh = true;
            throw new TypeError('Failed to fetch');
          }
          return json({ bindings: rows, binding_revision: revision });
        }
        if (url.pathname.endsWith('/charity-models/31'))
          return json({ ...model, binding_revision: revision, binding_count: String(rows.length) });
        if (url.pathname.endsWith('/time-context'))
          return json({ mode: 'site', offset_minutes: 0 });
        if (url.pathname.endsWith('/time-zones'))
          return json({ version: 'go1.26.9-zoneinfo', zones: ['UTC'] });
        throw new Error(`Unexpected GET ${url.pathname}`);
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      writes.push({ method, body, key: new Headers(init?.headers).get('Idempotency-Key') });
      if (options.unknown && writes.length <= 2) throw new TypeError('Failed to fetch');
      if (options.conflict && writes.length === 1) {
        revision = '2';
        return json({ error: { code: 'conflict', message: 'Changed.' } }, 409);
      }
      if (url.pathname.endsWith('/targets') && writes.length <= 2) {
        if (options.receipt === 'wrong binding')
          return json({ binding_id: '42', binding_revision: '2' });
        if (options.receipt === 'wrong revision')
          return json({ binding_id: '41', binding_revision: '3' });
      }
      revision = String(Number(revision) + 1);
      if (url.pathname.endsWith('/targets')) {
        const receipt = { binding_id: '41', binding_revision: revision };
        if (options.laterEdit && revision === '2') revision = '3';
        return json(receipt);
      }
      if (url.pathname.endsWith('/order'))
        rows = (body.order as string[]).map((id, ord) => binding(id, ord));
      else if (method === 'DELETE')
        rows = rows
          .filter((row) => !url.pathname.endsWith('/' + row.id))
          .map((row, ord) => ({ ...row, ord }));
      else rows = [...rows, binding('43', rows.length)];
      return json({
        model_id: '31',
        binding_revision: revision,
        added_count: '1',
        binding_count: String(rows.length),
      });
    }),
  );
  return { writes, reads: () => reads };
}

async function setup(targetOnly = false) {
  const view = await renderWithProviders(
    targetOnly ? (
      <CharityTargets
        role="admin"
        accountId="test-admin"
        model={normalizeAdminCharityModel(model)}
      />
    ) : (
      <ModelsPanel
        role="admin"
        accountId="test-admin"
        renderKeyManager={() => null}
        renderScopedKeys={() => null}
      />
    ),
    {
      station: 'admin',
      role: 'admin',
      locale: 'en',
      route: '/charity?charity_section=models&charity_model=31',
    },
  );
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'synthetic-admin' } });
  return view;
}

async function selectTarget(view: Awaited<ReturnType<typeof setup>>) {
  const summary = await screen.findByText('Add target group', { selector: 'summary strong' });
  const group = summary.closest('details')!;
  await view.user.click(summary);
  await view.user.click(await within(group).findByRole('button', { name: 'Add target' }));
  const service = within(group).getByRole('checkbox', { name: 'Embeddings' });
  expect(service).not.toBeChecked();
  await view.user.click(service);
  expect(service).toBeChecked();
  return group;
}

afterEach(() => vi.unstubAllGlobals());

it.each(['order', 'delete'] as const)(
  'reads bindings once after a confirmed %s receipt',
  async (action) => {
    const f = fixture();
    const view = await setup();
    await screen.findByText('upstream-41');
    const before = f.reads();
    if (action === 'order') {
      await view.user.click(screen.getAllByRole('button', { name: 'Down' })[0]!);
      await view.user.click(screen.getByRole('button', { name: 'Save connection order' }));
    } else {
      await view.user.click(screen.getAllByRole('button', { name: 'Remove' })[0]!);
      const dialog = await screen.findByRole('alertdialog');
      expect(f.writes).toHaveLength(0);
      await view.user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    }
    await waitFor(() => expect(f.writes).toHaveLength(1));
    await waitFor(() => expect(f.reads()).toBe(before + 1));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Remove' })[0]).toBeEnabled());
    expect(f.reads()).toBe(before + 1);
    const saved = view.queryClient.getQueryData<{ binding_revision: string }>([
      ...charityKeys.bindings('admin', '31'),
      'test-admin',
    ]);
    expect(saved?.binding_revision).toBe('2');
  },
);

const savedTarget: CharityTarget = {
  id: '51',
  revision: '1',
  donation_id: '7',
  donation_key_id: '21',
  endpoint_id: '11',
  connector_type: 'openai-compatible',
  configuration_type: 'openai-compatible',
  base_url: 'https://example.test/v1',
  upstream_model_id: 'saved-upstream',
  native_services: ['responses'],
  model_types: ['responses'],
  service_routes: [{ operation: 'responses', native_service: 'responses', mode: 'native' }],
  capabilities: { can_bind: true, unavailable_reason: null },
  uses: [],
};
const twoTargets = [savedTarget, { ...savedTarget, id: '52', donation_key_id: '22' }];

async function openSavedTargets() {
  const view = await renderWithProviders(
    <CharityTargets
      role="admin"
      accountId="test-admin"
      model={normalizeAdminCharityModel({
        ...model,
        model_types: ['chat_completions', 'responses'],
      })}
      bindingId="41"
      inline
    />,
    { station: 'admin', role: 'admin' },
  );
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'synthetic-admin' } });
  return view;
}

async function removeFirstSource() {
  const view = await openSavedTargets();
  const first = await screen.findByRole('group', { name: /Donated key 21/ });
  await view.user.click(within(first).getByRole('button', { name: 'Remove target' }));
  const save = screen.getByRole('button', { name: 'Save targets' });
  await view.user.click(save);
  return { ...view, save };
}

it.each(['confirmed', 'wrong binding', 'wrong revision'] as const)(
  'reviews a newer order without adopting it on the next save (%s)',
  async (receipt) => {
    const f = fixture({ currentTargets: twoTargets, laterEdit: true, receipt });
    const { user, save } = await removeFirstSource();
    const replay = receipt !== 'confirmed';
    if (replay) {
      const check = await screen.findByRole('button', { name: 'Check saved result' });
      await waitFor(() => expect(f.writes).toHaveLength(2));
      expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
      expect(save).toBeDisabled();
      expect(f.reads()).toBe(1);
      await user.click(check);
    }
    const adopt = await screen.findByRole('button', { name: 'Continue with current revision' });
    await waitFor(() => expect(adopt).toBeEnabled());
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    expect(save).toBeDisabled();
    const comparison = within(screen.getByRole('alert'));
    expect(comparison.getByText('Saved order and APIs (revision 3)')).toBeVisible();
    expect(comparison.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Donated key 21 · saved-upstream · Responses',
      'Donated key 22 · saved-upstream · Responses',
    ]);
    expect(screen.queryByRole('group', { name: /Donated key 21/ })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: /Donated key 22/ })).toBeVisible();
    expect(f.writes).toHaveLength(replay ? 3 : 1);
    expect(new Set(f.writes.map((write) => write.key)).size).toBe(1);
    expect(
      f.writes.every((write) => JSON.stringify(write.body) === JSON.stringify(f.writes[0]!.body)),
    ).toBe(true);
    await user.click(adopt);
    expect(f.writes).toHaveLength(replay ? 3 : 1);
    await user.click(save);
    await screen.findByText('Saved');
    expect(f.writes.at(-1)!.key).not.toEqual(f.writes[0]!.key);
    expect(f.writes.at(-1)!.body).toMatchObject({
      expected_binding_revision: '3',
      targets: [{ donation_key_id: '22', upstream_model_id: 'saved-upstream' }],
    });
  },
);

it('keeps a one-source draft when the read after a revision conflict fails', async () => {
  const f = fixture({ currentTargets: twoTargets, conflict: true, refreshFailure: true });
  const { user, save } = await removeFirstSource();
  const retry = await screen.findByRole('button', { name: 'Retry' });
  const adopt = screen.getByRole('button', { name: 'Continue with current revision' });
  expect(adopt).toBeDisabled();
  expect(save).toBeDisabled();
  expect(screen.queryByRole('group', { name: /Donated key 21/ })).not.toBeInTheDocument();
  await user.click(retry);
  await waitFor(() => expect(adopt).toBeEnabled());
  expect(screen.queryByRole('group', { name: /Donated key 21/ })).not.toBeInTheDocument();
  expect(screen.getByRole('group', { name: /Donated key 22/ })).toBeVisible();
  expect(save).toBeDisabled();
  await user.click(adopt);
  expect(f.writes).toHaveLength(1);
  await user.click(save);
  await screen.findByText('Saved');
  expect(f.writes[1]!.body).toMatchObject({
    expected_binding_revision: '2',
    targets: [{ donation_key_id: '22', upstream_model_id: 'saved-upstream' }],
  });
});

it('keeps saved services and adds only selected services to an existing target group', async () => {
  const f = fixture({
    candidate: {
      ...candidate,
      source: { ...candidate.source, connector_type: 'openai-chat-completions' },
      native_services: ['chat_completions', 'responses'],
      model_types: ['chat_completions', 'responses'],
      service_routes: [
        { operation: 'chat_completions', native_service: 'chat_completions', mode: 'native' },
        { operation: 'responses', native_service: 'responses', mode: 'native' },
      ],
    },
    currentTargets: [savedTarget],
  });
  const view = await openSavedTargets();
  const saved = await screen.findByRole('group', { name: /saved-upstream/ });
  expect(saved).toHaveAccessibleName(/Donated key 21/);
  const candidateRow = await screen.findByRole('row', { name: /new-upstream/ });
  expect(candidateRow).toHaveTextContent('Donated key 21');
  expect(within(saved).getByRole('checkbox', { name: 'Responses' })).toBeChecked();
  await view.user.click(await screen.findByRole('button', { name: 'Add target' }));
  const added = screen.getByRole('group', { name: /new-upstream/ });
  expect(added).toHaveAccessibleName(/Donated key 21/);
  expect(within(added).getByRole('checkbox', { name: 'Chat completions' })).toBeChecked();
  const responses = within(added).getByRole('checkbox', { name: 'Responses' });
  expect(responses).not.toBeChecked();
  await view.user.click(responses);
  await view.user.click(screen.getByRole('button', { name: 'Save targets' }));
  await screen.findByText('Saved');
  expect(f.writes[0]).toMatchObject({
    method: 'PUT',
    body: {
      expected_binding_revision: '1',
      targets: [
        {
          donation_key_id: '21',
          upstream_model_id: 'saved-upstream',
          native_services: ['responses'],
        },
        {
          donation_key_id: '21',
          upstream_model_id: 'new-upstream',
          native_services: ['chat_completions', 'responses'],
        },
      ],
    },
  });
});

it('reads once and advances the retained target revision after a confirmed edit', async () => {
  const f = fixture();
  const view = await setup(true);
  const group = await selectTarget(view);
  const before = f.reads();
  await view.user.click(within(group).getByRole('button', { name: 'Add target group' }));
  await within(group).findByText('Saved');
  expect(f.reads()).toBe(before + 1);
  expect(f.writes[0]?.body).toMatchObject({
    selections: [
      {
        targets: [
          {
            donation_key_id: '21',
            upstream_model_id: 'new-upstream',
            native_services: ['embeddings'],
          },
        ],
      },
    ],
  });
  expect(
    view.queryClient.getQueryData<{ binding_revision: string }>([
      ...charityKeys.bindings('admin', '31'),
      'test-admin',
    ])?.binding_revision,
  ).toBe('2');
});

it('retries an uncertain target write with the same body and key before one authoritative read', async () => {
  const f = fixture({ unknown: true });
  const view = await setup(true);
  const group = await selectTarget(view);
  const before = f.reads();
  await view.user.click(within(group).getByRole('button', { name: 'Add target group' }));
  const retry = await within(group).findByRole('button', { name: 'Check saved result' });
  expect(f.writes).toHaveLength(2);
  expect(f.reads()).toBe(before);
  expect(within(group).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  await view.user.click(retry);
  await within(group).findByText('Saved');
  expect(f.writes).toHaveLength(3);
  expect(f.writes.map((write) => write.body)).toEqual(Array(3).fill(f.writes[0]!.body));
  expect(new Set(f.writes.map((write) => write.key)).size).toBe(1);
  expect(f.reads()).toBe(before + 1);
});

it('retries a failed target refresh without repeating the confirmed write', async () => {
  const f = fixture({ refreshFailure: true });
  const view = await setup(true);
  const group = await selectTarget(view);
  await view.user.click(within(group).getByRole('button', { name: 'Add target group' }));
  await view.user.click(await within(group).findByRole('button', { name: 'Retry' }));
  await within(group).findByText('Saved');
  expect(f.writes).toHaveLength(1);
  expect(f.reads()).toBe(3);
});

it('keeps a conflicting target draft and adopts the refreshed revision before a new write', async () => {
  const f = fixture({ conflict: true });
  const view = await setup(true);
  const group = await selectTarget(view);
  await view.user.click(within(group).getByRole('button', { name: 'Add target group' }));
  await view.user.click(
    await within(group).findByRole('button', { name: 'Continue with current revision' }),
  );
  expect(within(group).getByRole('checkbox')).toBeChecked();
  await view.user.click(within(group).getByRole('button', { name: 'Add target group' }));
  await within(group).findByText('Saved');
  expect(f.writes.map((write) => write.body.expected_binding_revision)).toEqual(['1', '2']);
  expect(f.reads()).toBe(3);
});
