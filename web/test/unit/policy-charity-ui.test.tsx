import { QUERY_DEFAULTS } from '@shared/query/client';
import { credentialGrant, endpointScope } from '../fixtures/resourceScopes';
vi.mock('@shared/components/AsyncLeaveDialog', () => ({ AsyncLeaveDialog: () => null }));
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';
import { Route, Routes } from 'react-router';
import { describe, expect, test, vi } from 'vitest';
import { useAdminSession } from '../../src/admin/data';
import {
  beginManagementSessionRequest,
  charityManagementKeys,
  clearManagementSession,
  failManagementSessionRequest,
  isStationSessionChanged,
  noteManagementSessionSuccess,
  stationSessionWrite,
  useCreateManagedModel,
  useManagementBindings,
  useManagementCapability,
} from '../../src/shared/charityManagement';
import { CharityManagement } from '../../src/shared/components/CharityManagement';
import { roleLogKeys } from '../../src/shared/components/log/data';
import { charityKeys, type AdminDonation } from '../../src/shared/operations/charity';
import { ApiError } from '../../src/shared/query/http';
import {
  charityCatalogKeys,
  DEFAULT_CHARITY_CATALOG_FILTERS,
} from '../../src/user/features/economy/catalog';
import { economyKeys } from '../../src/user/features/economy/queryKeys';
import { userKeys, useUserSession } from '../../src/user/data';
import { coreKeys } from '../../src/user/features/core/queries';
import { operationsKeys, useUserAuthority } from '../../src/user/features/operations/data';
import { UserLayout } from '../../src/user/layouts/UserLayout';
import { CharityPage } from '../../src/user/pages/CharityPage';
import { EndpointsPage } from '../../src/user/pages/EndpointsPage';
import { ModelsPage } from '../../src/user/pages/ModelsPage';
import { StewardPage } from '../../src/user/pages/StewardPage';
import {
  assertNoSensitiveQueryCache,
  installJsonFetchFixtures,
  renderWithProviders,
} from './support';

const donationProtocolServices = [
  'chat_completions',
  'responses',
  'responses_compact',
  'responses_input_tokens',
  'embeddings',
  'images_generations',
  'images_edits',
  'images_variations',
  'audio_speech',
  'audio_transcriptions',
  'audio_translations',
  'completions',
  'moderations',
  'decisions',
  'rerank',
];

const coreSession = {
  user: {
    id: '1',
    username: 'fixture-user',
    avatar: null,
    avatar_url: null,
    guild_nick: null,
    guild_avatar_url: null,
    lang: 'en',
    is_banned: false,
    banned_until: null,
    charity_suspended_until: null,
    endpoint_limit: null,
    effective_endpoint_limit: '10',
    rpm_limit: null,
    effective_rpm_limit: '60',
    concurrency_limit: null,
    effective_concurrency_limit: '5',
    global_rpm_limit: null,
    effective_global_rpm_limit: '60',
    light_rpm_limit: null,
    effective_light_rpm_limit: '30',
    light_concurrency_limit: null,
    effective_light_concurrency_limit: '15',
    balance: '0',
    game_balance: '0',
    donation_credit: '0',
    effective_level: 2,
    level_display_name: 'Lv2',
    game_profile_public: false,
    charity_profile_public: false,
    automatic_restrictions: [],
    created_at: 1_700_000_000,
    updated_at: 1_700_000_001,
    usage: {
      total_requests: '0',
      total_uncached_input_tokens: '0',
      total_cache_write_input_tokens: '0',
      total_cache_read_input_tokens: '0',
      total_output_tokens: '0',
      total_prompt_tokens: '0',
      total_completion_tokens: '0',
      total_unknown_usage_requests: '0',
    },
  },
};

const session = coreSession;

const endpoint = {
  id: 1,
  connector_type: 'openai-compatible',
  base_url: 'https://upstream.test/v1',
  note: 'primary',
  enabled: true,
  created_at: 1,
  updated_at: 2,
};

const model = {
  model_types: ['chat_completions', 'embeddings'],
  id: 3,
  provider: 'provider',
  model: 'model',
  full_name: 'provider/model',
  route_strategy: 'ordered',
  silent_retry: false,
  transport_rule: 'passthrough',
  cloudflare_proxy_enabled: false,
  cloudflare_proxy_mode: 'direct',
  flatten_tool_calls: false,
  binding_count: 2,
  created_at: 1,
  updated_at: 2,
};

const coreEndpoint = {
  ...endpointScope,
  id: '1',
  connector_type: 'openai-compatible',
  base_url: 'https://upstream.test/v1',
  origin: { kind: 'custom' },
  note: 'primary',
  enabled: true,
  revision: '1',
  key_count: '1',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_001,
};

const coreEndpointReview = {
  endpoint_id: '1',
  revision: '1',
  key_count: '1',
  manual_count: '1',
  model_count: '0',
  donation_count: '0',
  scope: 'a'.repeat(64),
};

const coreEndpointKey = {
  ...credentialGrant,
  id: '2',
  endpoint_id: '1',
  display_head: 'sk-a',
  display_tail: 'tail',
  note: 'key note',
  enabled: true,
  force_store_false: false,
  suspension_state: 'none',
  revision: '1',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_001,
};

const coreModel = {
  model_types: ['chat_completions', 'embeddings'],
  id: '3',
  provider: 'provider',
  model: 'model',
  full_name: 'provider/model',
  route_strategy: 'ordered',
  silent_retry: false,
  transport_rule: 'passthrough',
  cloudflare_proxy_enabled: false,
  cloudflare_proxy_mode: 'direct',
  flatten_tool_calls: false,
  revision: '1',
  binding_revision: '2',
  binding_count: '2',
  created_at: 1_700_000_000,
  updated_at: 1_700_000_001,
};

const coreCatalogUnknown = {
  evidence: {
    state: 'unknown',
    revision: '1',
    result: null,
    safe_class: 'none',
    observed_at: null,
    count: null,
  },
  automatic_entries: [],
  manual_entries: [],
  next_cursor: null,
};

const coreManualCatalog = {
  ...coreCatalogUnknown,
  manual_entries: [
    {
      id: '31',
      source_type: 'manual',
      upstream_model_id: 'Vendor/Exact',
      provider: 'Vendor',
      source_revision: '1',
      pair_revision: '2',
      created_at: 1_700_000_003,
      updated_at: 1_700_000_004,
    },
  ],
};

function corePage<T>(data: T[]) {
  return { data, next_cursor: null };
}

function coreNumberedPage<T>(data: T[]) {
  return {
    data,
    next_cursor: null,
    pagination: { page: '1', page_size: 20, total_items: String(data.length), total_pages: '1' },
  };
}

function coreNumberedCatalog<T extends { automatic_entries: unknown[]; manual_entries: unknown[] }>(
  catalog: T,
) {
  return {
    ...catalog,
    next_cursor: null,
    pagination: {
      page: '1',
      page_size: 20,
      total_items: String(catalog.automatic_entries.length + catalog.manual_entries.length),
      total_pages: '1',
    },
  };
}

function coreBinding(id: string, upstreamModelId: string, ord: number) {
  return {
    targets: [],
    id,
    endpoint_key_id: '2',
    upstream_model_id: upstreamModelId,
    endpoint_base_url: coreEndpoint.base_url,
    connector_type: 'openai-compatible',
    endpoint_note: coreEndpoint.note,
    endpoint_key_display_head: coreEndpointKey.display_head,
    endpoint_key_display_tail: coreEndpointKey.display_tail,
    endpoint_key_note: coreEndpointKey.note,
    ord,
  };
}

function endpointRouteTree() {
  return (
    <Routes>
      <Route path="/endpoints" element={<EndpointsPage />} />
      <Route path="/endpoints/:endpointId" element={<EndpointsPage />} />
    </Routes>
  );
}

function requestPath(input: string | URL | Request): string {
  const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
  return `${url.pathname}${url.search}`;
}

const managedModel = {
  id: 7,
  provider: 'provider',
  model: 'charity-model',
  full_name: 'provider/charity-model',
  enabled: true,
  transport_rule: 'passthrough',
  cloudflare_proxy_enabled: false,
  cloudflare_proxy_mode: 'direct',
  flatten_tool_calls: false,
  pricing_mode: 'per_request',
  prices: {
    request_user_price_milli: '0',
    request_donor_reward_milli: '0',
    uncached_user_price_milli: '0',
    cache_write_user_price_milli: '0',
    cache_read_user_price_milli: '0',
    output_user_price_milli: '0',
    uncached_donor_reward_milli: '0',
    cache_write_donor_reward_milli: '0',
    cache_read_donor_reward_milli: '0',
    output_donor_reward_milli: '0',
    current_request_user_price_milli: '0',
    current_uncached_user_price_milli: '0',
    current_cache_write_user_price_milli: '0',
    current_cache_read_user_price_milli: '0',
    current_output_user_price_milli: '0',
  },
  discount: { percent: 100, enabled: false, start_at: null, end_at: null },
  success_samples: 0,
  success_count: 0,
};

const managedModelFixture = {
  recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
  effective_discount: { source: 'none', percent: 100, next_change_at: null },
  server_now: 1800000000,

  model_types: ['chat_completions', 'embeddings'],
  id: '7',
  provider: 'provider',
  model: 'charity-model',
  full_name: '[公益]provider/charity-model',
  enabled: true,
  allowed_levels: [1, 2, 3, 4, 5],
  public_description: '',
  pricing: { mode: 'per_request', user_price: '0', donor_reward: '0' },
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
  updated_at: 2,
};

const managedKeyFixture = {
  id: '6',
  binding_count: '0',
  idle: true,
  endpoint_key_id: '2',
  display_head: 'sk-a',
  display_tail: 'tail',
  safe_source: {
    kind: 'custom',
    base_url: endpoint.base_url,
    connector_type: 'openai-compatible',
  },
  physical_enabled: true,
  charity_state: 'pending',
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
  safe_note: 'reviewer-safe',
};

function pendingDonationFixture(id: string, description: string) {
  return {
    id,
    status: 'pending',
    revision: '1',
    handling: {
      state: 'pending',
      revision: '1',
      processed_at: null,
      processed_by_role: null,
      closed_at: null,
      closed_reason: null,
    },
    description,
    review_result: null,
    keys: [managedKeyFixture],
    owner: { user_id: '1', discord_id: null, display_name: 'fixture-user' },
    reviewer: null,
    created_at: 1,
    updated_at: 2,
  };
}

type ManagedKeyFixture = Omit<typeof managedKeyFixture, 'ended_reason'> & {
  ended_reason: string | null;
};
type ManagedDonationFixture = Omit<
  ReturnType<typeof pendingDonationFixture>,
  'keys' | 'review_result'
> & {
  keys: ManagedKeyFixture[];
  review_result: AdminDonation['review_result'];
};

function managementNumberedPage<T>(data: T[]) {
  return {
    data,
    next_cursor: null,
    pagination: { page: '1', page_size: 20, total_items: String(data.length), total_pages: '1' },
  };
}

function managedDonationPageSummary(donation: ManagedDonationFixture) {
  const stateCounts: Record<string, string> = {
    available: '0',
    rate_limited: '0',
    pending: '0',
    disabled: '0',
    suspended: '0',
    exhausted: '0',
    expired: '0',
    ended: '0',
  };
  for (const key of donation.keys) {
    stateCounts[key.charity_state] = String(Number(stateCounts[key.charity_state]) + 1);
  }
  const source = donation.keys[0]?.safe_source;
  return {
    id: donation.id,
    status: donation.status,
    revision: donation.revision,
    description: donation.description,
    review_result: donation.review_result,
    created_at: donation.created_at,
    updated_at: donation.updated_at,
    key_count: String(donation.keys.length),
    state_counts: stateCounts,
    source_count: source ? '1' : '0',
    sources: source ? [source] : [],
    handling: donation.handling,
    reviewer: donation.reviewer,
    owner: donation.owner,
  };
}

function managedDonationKeyPageSummary(donation: ManagedDonationFixture, key: ManagedKeyFixture) {
  return {
    ...key,
    donation_id: donation.id,
    key_id: key.id,
    donation_revision: donation.revision,
    rule_count: '0',
    rules: [],
    handling: donation.handling,
    max_concurrency: null,
    max_rpm: null,
  };
}

async function charityModelSettingsPanel() {
  expect(
    await screen.findByRole('heading', { name: '[公益]provider/charity-model' }),
  ).toBeVisible();
  return screen.getByRole('tabpanel', { name: 'Model settings & pricing' });
}

function RealManagement({
  frame,
  keepMounted = false,
}: {
  frame: 'admin' | 'steward';
  keepMounted?: boolean;
}) {
  const admin = useAdminSession(frame === 'admin');
  const user = useUserSession(frame === 'steward');
  const accountId =
    frame === 'admin'
      ? admin.data
        ? `admin:${admin.data.admin.username}`
        : undefined
      : user.data?.user.id;
  const fallbackAccountId = frame === 'admin' ? 'admin:fixture-admin' : '1';
  return accountId || keepMounted ? (
    <CharityManagement frame={frame} accountId={accountId ?? fallbackAccountId} />
  ) : null;
}

const bindingFixture = {
  targets: [],
  id: '10',
  ord: 0,
  donation_key_id: '6',
  donation_id: '9',
  source: {
    connector_type: 'openai-compatible',
    canonical_base_url: endpoint.base_url,
    display_head: 'sk-a',
    display_tail: 'tail',
  },
  upstream_model_id: 'gpt-a',
  source_types: ['manual'],
};

function lastBody(
  fetchMock: { mock: { calls: unknown[][] } },
  method: string,
  path: string,
): Record<string, unknown> {
  const call = [...fetchMock.mock.calls].reverse().find((entry) => {
    const request = entry[0] as string;
    const init = entry[1] as RequestInit | undefined;
    return (
      new URL(request, window.location.origin).pathname === path &&
      (init?.method ?? 'GET') === method
    );
  });
  if (!call) throw new Error(`Missing ${method} ${path}`);
  return JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function ManagementBindingsProbe() {
  const query = useManagementBindings('admin', '7');
  return (
    <output data-testid="management-bindings-state">
      {query.isPending
        ? 'pending'
        : query.error instanceof Error
          ? query.error.message
          : JSON.stringify(query.data)}
    </output>
  );
}

function ManagedModelMutationProbe() {
  const mutation = useCreateManagedModel('admin');
  return (
    <>
      <button
        type="button"
        onClick={() =>
          mutation.mutate({
            provider: 'provider',
            model: 'charity-model',
            pricing_mode: 'per_request',
            transport_rule: 'passthrough',
            flatten_tool_calls: false,
            prices: managedModel.prices,
            discount: { percent: 100, enabled: false, start_at: null, end_at: null },
          })
        }
      >
        run mutation
      </button>
      <output data-testid="management-mutation-state">
        {mutation.isPending
          ? 'pending'
          : mutation.data
            ? mutation.data.full_name
            : mutation.error instanceof Error
              ? mutation.error.message
              : 'idle'}
      </output>
    </>
  );
}

function ManagementCapabilityProbe({ frame }: { frame: 'admin' | 'steward' }) {
  const capability = useManagementCapability(frame);
  return (
    <output data-testid={`${frame}-capability-state`}>
      {capability.authorityReady && capability.data !== true ? 'ready' : 'closed'}
    </output>
  );
}

function UserSessionProbe() {
  const query = useUserSession();
  return (
    <output data-testid="user-session-state">
      {query.isPending
        ? 'pending'
        : query.error
          ? 'error'
          : (query.data?.user?.username ?? 'anonymous')}
    </output>
  );
}

function AdminSessionProbe() {
  const query = useAdminSession();
  return (
    <output data-testid="admin-session-state">
      {query.isPending
        ? 'pending'
        : query.error
          ? 'error'
          : (query.data?.admin?.username ?? 'anonymous')}
    </output>
  );
}

function StationMutationProbe() {
  const mutation = useMutation({
    mutationFn: async () => ({ marker: 'account-a-mutation-result' }),
  });
  return (
    <>
      <button type="button" onClick={() => mutation.mutate()}>
        run station mutation
      </button>
      <output data-testid="station-mutation-state">{mutation.data?.marker ?? 'idle'}</output>
    </>
  );
}

function ManagementSessionGate({
  frame,
  children,
}: {
  frame: 'admin' | 'steward';
  children: ReactNode;
}) {
  const client = useQueryClient();
  const capability = useQuery({
    queryKey: charityManagementKeys.capability(frame),
    queryFn: () => true,
    enabled: false,
  });
  useEffect(() => {
    const generation = beginManagementSessionRequest(client, frame);
    const value =
      frame === 'admin'
        ? { admin: { username: 'fixture-admin' } }
        : { user: { id: '1', username: 'fixture-user', effective_level: 6 } };
    if (!noteManagementSessionSuccess(client, frame, value, generation)) return;
    client.setQueryData([frame === 'admin' ? 'admin' : 'user', 'session'], value);
  }, [client, frame]);
  return capability.data === false ? <>{children}</> : null;
}

describe('experimental policy and charity controls', () => {
  test('edits the owner-only endpoint key policy and keeps a new secret out of query state', async () => {
    const marker = 'synthetic-secret-123456';
    let currentKey = { ...coreEndpointKey, max_concurrency: 0, max_rpm: 0 };
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/endpoints/1') return jsonResponse(coreEndpoint);
      if (method === 'GET' && path === '/api/endpoints/1/keys?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([currentKey]));
      if (method === 'GET' && path === '/api/models?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([]));
      if (
        method === 'GET' &&
        path === '/api/endpoints/1/keys/2/models?page=1&page_size=20&source=manual'
      )
        return jsonResponse(coreNumberedCatalog(coreCatalogUnknown));
      if (method === 'PATCH' && path === '/api/endpoints/1/keys/2') {
        const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
        currentKey = {
          ...currentKey,
          ...patch,
          force_store_false:
            typeof patch.force_store_false === 'boolean'
              ? patch.force_store_false
              : currentKey.force_store_false,
          max_concurrency:
            typeof patch.max_concurrency === 'number'
              ? patch.max_concurrency
              : currentKey.max_concurrency,
          max_rpm: typeof patch.max_rpm === 'number' ? patch.max_rpm : currentKey.max_rpm,
          revision: String(Number(currentKey.revision) + 1),
          updated_at: 1_700_000_002,
        };
        return jsonResponse(currentKey);
      }
      if (method === 'POST' && path === '/api/endpoints/1/keys') {
        return jsonResponse(
          {
            ...coreEndpointKey,
            id: '4',
            display_head: 'sk-new',
            display_tail: 'tail2',
            note: 'created key',
            force_store_false: true,
          },
          201,
        );
      }
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(endpointRouteTree(), {
      station: 'user',
      role: 'user',
      route: '/endpoints/1',
    });
    await screen.findByRole('heading', { name: 'primary' });
    const keyCard = (await screen.findByText('sk-a…tail')).closest('tr');
    if (!keyCard) throw new Error('EndpointKey card not found');
    await rendered.user.click(
      within(keyCard).getByRole('button', { name: 'More actions · key note' }),
    );
    await rendered.user.click(
      await screen.findByRole('menuitem', { name: 'Ask the provider not to store chats' }),
    );
    await waitFor(() =>
      expect(lastBody(fetchMock, 'PATCH', '/api/endpoints/1/keys/2')).toEqual({
        force_store_false: true,
        expected_revision: '1',
      }),
    );
    await rendered.user.click(
      within(keyCard).getByRole('button', { name: 'More actions · key note' }),
    );
    await screen.findByRole('menuitem', { name: 'Stop asking the provider not to store chats' });

    await rendered.user.click(screen.getByRole('menuitem', { name: 'Edit note and limits' }));
    await rendered.user.clear(
      within(screen.getByRole('region', { name: 'Edit note and limits' })).getByLabelText(
        'Maximum concurrency',
      ),
    );
    await rendered.user.type(
      within(screen.getByRole('region', { name: 'Edit note and limits' })).getByLabelText(
        'Maximum concurrency',
      ),
      '3',
    );
    await rendered.user.clear(
      within(screen.getByRole('region', { name: 'Edit note and limits' })).getByLabelText(
        'Maximum RPM',
      ),
    );
    await rendered.user.type(
      within(screen.getByRole('region', { name: 'Edit note and limits' })).getByLabelText(
        'Maximum RPM',
      ),
      '50',
    );
    const limitsForm = within(screen.getByRole('region', { name: 'Edit note and limits' }))
      .getByLabelText('Maximum concurrency')
      .closest('form');
    if (!limitsForm) throw new Error('Endpoint key limits form not found');
    await rendered.user.selectOptions(
      within(limitsForm).getByLabelText('When concurrency is full'),
      'queue',
    );
    await rendered.user.clear(within(limitsForm).getByLabelText('Concurrency queue limit'));
    await rendered.user.type(within(limitsForm).getByLabelText('Concurrency queue limit'), '7');
    await rendered.user.click(within(limitsForm).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(lastBody(fetchMock, 'PATCH', '/api/endpoints/1/keys/2')).toEqual({
        max_concurrency: 3,
        max_rpm: 50,
        concurrency_overflow: 'queue',
        concurrency_queue_limit: 7,
        expected_revision: '2',
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit note and limits' })).toBeNull(),
    );
    await within(keyCard).findByText(/RPM: 50/);
    await within(keyCard).findByText('Wait in queue · Queue limit: 7');

    await rendered.user.click(screen.getByRole('button', { name: '＋ Add key' }));
    await rendered.user.type(screen.getByLabelText('Key'), marker);
    await rendered.user.type(
      within(screen.getByLabelText('Key').closest('form')!).getByLabelText('Key note'),
      'created key',
    );
    await rendered.user.clear(
      within(screen.getByLabelText('Key').closest('form')!).getByLabelText('Maximum concurrency'),
    );
    await rendered.user.type(
      within(screen.getByLabelText('Key').closest('form')!).getByLabelText('Maximum concurrency'),
      '2',
    );
    await rendered.user.clear(
      within(screen.getByLabelText('Key').closest('form')!).getByLabelText('Maximum RPM'),
    );
    await rendered.user.type(
      within(screen.getByLabelText('Key').closest('form')!).getByLabelText('Maximum RPM'),
      '30',
    );
    await rendered.user.click(screen.getByLabelText(/I own this credential/));
    await rendered.user.click(screen.getByLabelText('Ask the provider not to store chats'));
    await rendered.user.click(screen.getByRole('button', { name: 'Add key' }));
    await waitFor(() =>
      expect(lastBody(fetchMock, 'POST', '/api/endpoints/1/keys')).toEqual({
        secret: marker,
        note: 'created key',
        enabled: true,
        force_store_false: true,
        ownership_confirmed: true,
        max_concurrency: 2,
        max_rpm: 30,
      }),
    );
    await waitFor(() => expect(screen.queryByDisplayValue(marker)).toBeNull());
    expect(assertNoSensitiveQueryCache(rendered.queryClient, [marker]).hitSurfaces).toEqual([]);
  });

  test('does not expose the OpenAI-only store policy action on an Anthropic key', async () => {
    const anthropicEndpoint = { ...coreEndpoint, id: '4', connector_type: 'anthropic-compatible' };
    const anthropicKey = { ...coreEndpointKey, id: '5', endpoint_id: '4' };
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/api/session', body: coreSession },
      { method: 'GET', path: '/api/endpoints/4', body: anthropicEndpoint },
      {
        method: 'GET',
        path: '/api/endpoints/4/keys?page=1&page_size=20',
        body: coreNumberedPage([anthropicKey]),
      },
      { method: 'GET', path: '/api/models?page=1&page_size=20', body: coreNumberedPage([]) },
      {
        method: 'GET',
        path: '/api/endpoints/4/keys/5/models?page=1&page_size=20&source=manual',
        body: coreNumberedCatalog(coreCatalogUnknown),
      },
    ]);
    const rendered = await renderWithProviders(endpointRouteTree(), {
      station: 'user',
      role: 'user',
      route: '/endpoints/4',
    });
    await screen.findByRole('heading', { name: 'primary' });
    await rendered.user.click(
      await screen.findByRole('button', { name: 'More actions · key note' }),
    );
    expect(
      screen.queryByRole('menuitem', { name: 'Ask the provider not to store chats' }),
    ).toBeNull();
    await rendered.user.click(screen.getByRole('button', { name: '＋ Add key' }));
    expect(screen.queryByLabelText('Ask the provider not to store chats')).toBeNull();
    expect(fetchMock).toHaveBeenCalled();
  });

  test('disables destructive manual catalog actions while routing authority cannot be read', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/endpoints/1') return jsonResponse(coreEndpoint);
      if (method === 'GET' && path === '/api/endpoints/1/keys?page=1&page_size=20') {
        return jsonResponse(coreNumberedPage([coreEndpointKey]));
      }
      if (method === 'GET' && path.startsWith('/api/endpoints/1/keys/2/bindings?')) {
        return jsonResponse(
          { error: { code: 'temporarily_unavailable', message: 'try later' } },
          503,
        );
      }
      if (
        method === 'GET' &&
        path === '/api/endpoints/1/keys/2/models?page=1&page_size=20&source=automatic'
      ) {
        return jsonResponse(coreNumberedCatalog(coreCatalogUnknown));
      }
      if (
        method === 'GET' &&
        path === '/api/endpoints/1/keys/2/models?page=1&page_size=20&source=manual'
      ) {
        return jsonResponse(coreNumberedCatalog(coreManualCatalog));
      }
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(endpointRouteTree(), {
      station: 'user',
      role: 'user',
      route: '/endpoints/1',
    });

    await rendered.user.click(await screen.findByRole('button', { name: 'View models' }));
    await rendered.user.click(await screen.findByRole('tab', { name: 'Manual models' }));
    const entryRow = (await screen.findByText('Vendor/Exact')).closest('li');
    if (!entryRow) throw new Error('Manual catalog row not found');
    await rendered.user.click(within(entryRow).getByRole('button', { name: 'Edit' }));

    expect(await within(entryRow).findByRole('alert')).toHaveTextContent(
      /couldn't check which sources use this model/i,
    );
    const deleteButton = within(entryRow).getByRole('button', {
      name: 'Delete entry',
    });
    const updateButton = within(entryRow).getByRole('button', {
      name: 'Update entry',
    });
    expect(deleteButton).toBeDisabled();
    expect(updateButton).toBeDisabled();
    await rendered.user.type(within(entryRow).getByLabelText('Note (optional)'), ' updated');
    expect(updateButton).toBeEnabled();

    await rendered.user.clear(within(entryRow).getByLabelText('Provider model name'));
    await rendered.user.type(
      within(entryRow).getByLabelText('Provider model name'),
      'Vendor/Changed',
    );
    expect(updateButton).toBeDisabled();
    expect(
      fetchMock.mock.calls.filter((call) => {
        const method = ((call[1] as RequestInit | undefined)?.method ?? 'GET').toUpperCase();
        return method === 'PATCH' || method === 'DELETE';
      }),
    ).toHaveLength(0);
  });

  test('refreshes model authority after a conflict without automatically retrying the mutation', async () => {
    let modelReads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/models?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([coreModel]));
      if (method === 'GET' && path === '/api/models/3') {
        modelReads += 1;
        return jsonResponse(coreModel);
      }
      if (method === 'GET' && path === '/api/models/3/bindings') {
        return jsonResponse({
          bindings: [coreBinding('10', 'gpt-a', 0), coreBinding('11', 'gpt-b', 1)],
          binding_revision: '2',
        });
      }
      if (method === 'GET' && path === '/api/endpoints?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([]));
      if (method === 'PATCH' && path === '/api/models/3') {
        return jsonResponse({ error: { code: 'conflict', message: 'conflict' } }, 409);
      }
      if (method === 'GET' && path.startsWith('/api/models/3/binding-candidates?'))
        return jsonResponse({
          ...coreNumberedPage([]),
          pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
        });
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<ModelsPage />, { station: 'user', role: 'user' });
    await screen.findByRole('heading', { name: 'My models' });
    await rendered.user.click(await screen.findByRole('button', { name: 'provider/model' }));
    await rendered.user.click(await screen.findByRole('button', { name: 'Edit model' }));
    await rendered.user.click(screen.getByText('Advanced behavior'));
    await rendered.user.click(
      screen.getByRole('switch', { name: 'Turn tool calls into plain text (chat only)' }),
    );
    await rendered.user.click(screen.getByRole('button', { name: 'Save' }));
    await expect(screen.findByText(/This was changed elsewhere/)).resolves.toBeVisible();
    await waitFor(() => expect(modelReads).toBeGreaterThan(1));
    expect(
      fetchMock.mock.calls.filter(
        (call) =>
          requestPath(call[0] as string) === '/api/models/3' &&
          (call[1] as RequestInit | undefined)?.method === 'PATCH',
      ),
    ).toHaveLength(1);
  });

  test('adopts a committed model policy after a conflict response and authoritative refetch', async () => {
    let modelReads = 0;
    const committed = {
      ...coreModel,
      transport_rule: 'passthrough',
      flatten_tool_calls: true,
      revision: '2',
      updated_at: 1_700_000_002,
    };
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/models?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([modelReads > 0 ? committed : coreModel]));
      if (method === 'GET' && path === '/api/models/3') {
        modelReads += 1;
        return jsonResponse(modelReads === 1 ? coreModel : committed);
      }
      if (method === 'GET' && path === '/api/models/3/bindings') {
        return jsonResponse({
          bindings: [coreBinding('10', 'gpt-a', 0), coreBinding('11', 'gpt-b', 1)],
          binding_revision: '2',
        });
      }
      if (method === 'GET' && path === '/api/endpoints?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([]));
      if (method === 'PATCH' && path === '/api/models/3') {
        return jsonResponse(
          { error: { code: 'conflict', message: 'response lost after commit' } },
          409,
        );
      }
      if (method === 'GET' && path.startsWith('/api/models/3/binding-candidates?'))
        return jsonResponse({
          ...coreNumberedPage([]),
          pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
        });
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<ModelsPage />, { station: 'user', role: 'user' });
    await screen.findByRole('heading', { name: 'My models' });
    await rendered.user.click(await screen.findByRole('button', { name: 'provider/model' }));
    await rendered.user.click(await screen.findByRole('button', { name: 'Edit model' }));
    await rendered.user.click(screen.getByText('Advanced behavior'));
    await rendered.user.click(
      screen.getByRole('switch', { name: 'Turn tool calls into plain text (chat only)' }),
    );
    await rendered.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(modelReads).toBeGreaterThan(1));
    expect(
      screen.getByRole('switch', { name: 'Turn tool calls into plain text (chat only)' }),
    ).toBeChecked();
  });

  test('refetches key authority after a lost response and keeps the committed store policy', async () => {
    let keyReads = 0;
    let authorityReads = 0;
    let stored = coreEndpointKey;
    const committed = {
      ...coreEndpointKey,
      force_store_false: true,
      revision: '2',
      updated_at: 1_700_000_002,
    };
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/endpoints/1') return jsonResponse(coreEndpoint);

      if (method === 'GET' && path === '/api/endpoints/1/keys?page=1&page_size=20') {
        keyReads += 1;
        return jsonResponse(coreNumberedPage([stored]));
      }
      if (method === 'GET' && path === '/api/endpoints/1/keys/2') {
        authorityReads += 1;
        return jsonResponse(stored);
      }
      if (method === 'GET' && path === '/api/models?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([]));
      if (
        method === 'GET' &&
        path === '/api/endpoints/1/keys/2/models?page=1&page_size=20&source=manual'
      )
        return jsonResponse(coreNumberedCatalog(coreCatalogUnknown));
      if (method === 'PATCH' && path === '/api/endpoints/1/keys/2') {
        expect(JSON.parse(String(init?.body))).toEqual({
          expected_revision: '1',
          force_store_false: true,
        });
        stored = committed;
        throw new TypeError('connection reset');
      }
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(endpointRouteTree(), {
      station: 'user',
      role: 'user',
      route: '/endpoints/1',
    });
    await rendered.user.click(
      await screen.findByRole('button', { name: 'More actions · key note' }),
    );
    const action = await screen.findByRole('menuitem', {
      name: 'Ask the provider not to store chats',
    });
    await rendered.user.click(action);
    await waitFor(() => expect(keyReads).toBeGreaterThan(1));
    expect(authorityReads).toBe(1);
    await rendered.user.click(screen.getByRole('button', { name: 'More actions · key note' }));
    expect(
      await screen.findByRole('menuitem', { name: 'Stop asking the provider not to store chats' }),
    ).toBeVisible();
    expect(
      fetchMock.mock.calls.filter(
        (call) =>
          requestPath(call[0] as string) === '/api/endpoints/1/keys/2' &&
          (call[1] as RequestInit | undefined)?.method === 'PATCH',
      ),
    ).toHaveLength(1);
  });

  test('fails closed on an invalid model mutation response without polluting authority', async () => {
    let modelReads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/models?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([coreModel]));
      if (method === 'GET' && path === '/api/models/3') {
        modelReads += 1;
        return jsonResponse(coreModel);
      }
      if (method === 'GET' && path === '/api/models/3/bindings') {
        return jsonResponse({
          bindings: [coreBinding('10', 'gpt-a', 0), coreBinding('11', 'gpt-b', 1)],
          binding_revision: '2',
        });
      }
      if (method === 'GET' && path === '/api/endpoints?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([]));
      if (method === 'PATCH' && path === '/api/models/3') return jsonResponse({ committed: true });
      if (method === 'GET' && path.startsWith('/api/models/3/binding-candidates?'))
        return jsonResponse({
          ...coreNumberedPage([]),
          pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
        });
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<ModelsPage />, { station: 'user', role: 'user' });
    await screen.findByRole('heading', { name: 'My models' });
    await rendered.user.click(await screen.findByRole('button', { name: 'provider/model' }));
    await rendered.user.click(await screen.findByRole('button', { name: 'Edit model' }));
    await rendered.user.click(screen.getByText('Advanced behavior'));
    await rendered.user.click(
      screen.getByRole('switch', { name: 'Turn tool calls into plain text (chat only)' }),
    );
    await rendered.user.click(screen.getByRole('button', { name: 'Save' }));
    await expect(screen.findByText(/Could not confirm the result/)).resolves.toBeVisible();
    expect(modelReads).toBeGreaterThan(1);
    const check = screen.getByRole('button', { name: 'Retry the original action' });
    expect(check).toBeVisible();
    expect(rendered.queryClient.getQueryData(coreKeys.model('1', '3'))).toMatchObject({
      transport_rule: 'passthrough',
      flatten_tool_calls: false,
      revision: '1',
    });
    const attempts = () =>
      fetchMock.mock.calls.filter(
        (call) => requestPath(call[0]) === '/api/models/3' && call[1]?.method === 'PATCH',
      );
    expect(attempts()).toHaveLength(1);
    const originalHeaders = new Headers(attempts()[0][1]?.headers);
    await rendered.user.click(check);
    await waitFor(() => expect(attempts()).toHaveLength(2));
    const retryHeaders = new Headers(attempts()[1][1]?.headers);
    expect(retryHeaders.get('Idempotency-Key')).toBe(originalHeaders.get('Idempotency-Key'));
    expect(attempts()[1][1]?.body).toBe(attempts()[0][1]?.body);
  });

  test('reconciles a lost endpoint-key create response from its recorded operation identity', async () => {
    let keyReads = 0;
    let keyPosts = 0;
    let authorityReads = 0;
    const createdKey = {
      ...coreEndpointKey,
      id: '4',
      display_head: 'sk-new',
      display_tail: 'tail2',
      note: 'created key',
    };
    const marker = 'synthetic-key-create-secret-123456';
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/endpoints/1') return jsonResponse(coreEndpoint);
      if (method === 'GET' && path === '/api/endpoints/1/keys?page=1&page_size=20') {
        keyReads += 1;
        return jsonResponse(
          coreNumberedPage(keyPosts === 0 ? [coreEndpointKey] : [coreEndpointKey, createdKey]),
        );
      }
      if (method === 'POST' && path === '/api/resource-operation-status')
        return jsonResponse({
          status: 'recorded',
          stage: 'key',
          result: { endpoint_id: '1', endpoint_key_id: '4' },
        });
      if (method === 'GET' && path === '/api/endpoints/1/keys/4') {
        authorityReads += 1;
        expect(keyPosts).toBe(1);
        return jsonResponse(createdKey);
      }
      if (method === 'GET' && path === '/api/models?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([]));
      if (
        method === 'GET' &&
        /^\/api\/endpoints\/1\/keys\/(2|4)\/models\?page=1&page_size=20&source=(automatic|manual)$/.test(
          path,
        )
      )
        return jsonResponse(coreNumberedCatalog(coreCatalogUnknown));
      if (method === 'POST' && path === '/api/endpoints/1/keys') {
        keyPosts += 1;
        return jsonResponse(
          { error: { code: 'internal', message: 'safe uncertain response' } },
          503,
        );
      }
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(endpointRouteTree(), {
      station: 'user',
      role: 'user',
      route: '/endpoints/1',
    });
    // A freshly reconciled key is still current when the new focused panel mounts.
    rendered.queryClient.setQueryDefaults(['user', 'core'], {
      staleTime: QUERY_DEFAULTS.staleTime,
    });
    await screen.findByText('sk-a…tail');
    await rendered.user.click(screen.getByRole('button', { name: '＋ Add key' }));
    await rendered.user.type(screen.getByLabelText('Key'), marker);
    await rendered.user.type(
      within(screen.getByLabelText('Key').closest('form')!).getByLabelText('Key note'),
      'created key',
    );
    await rendered.user.click(screen.getByLabelText(/I own this credential/));
    await rendered.user.click(screen.getByRole('button', { name: 'Add key' }));
    await waitFor(() => expect(keyReads).toBeGreaterThan(1));
    await screen.findByText('sk-new…tail2');
    await waitFor(() => expect(screen.queryByLabelText('Key')).toBeNull());
    const original = fetchMock.mock.calls.find(
      (call) => requestPath(call[0]) === '/api/endpoints/1/keys' && call[1]?.method === 'POST',
    )!;
    expect(lastBody(fetchMock, 'POST', '/api/resource-operation-status')).toEqual({
      operation_key: new Headers(original[1]?.headers).get('Idempotency-Key'),
    });
    expect(keyPosts).toBe(1);
    expect(authorityReads).toBe(1);
    expect(assertNoSensitiveQueryCache(rendered.queryClient, [marker]).hitSurfaces).toEqual([]);
  });

  test('reconciles a lost personal-model create response for valid astral names from its recorded identity', async () => {
    let modelReads = 0;
    let modelPosts = 0;
    const provider = '😀'.repeat(64);
    const name = '🧭'.repeat(64);
    const createdModel = {
      ...coreModel,
      id: '4',
      provider,
      model: name,
      full_name: `${provider}/${name}`,
      revision: '1',
      binding_revision: '0',
      binding_count: '0',
    };
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/models?page=1&page_size=20') {
        modelReads += 1;
        return jsonResponse(
          coreNumberedPage(modelReads === 1 ? [coreModel] : [coreModel, createdModel]),
        );
      }
      if (method === 'POST' && path === '/api/resource-operation-status')
        return jsonResponse({ status: 'recorded', stage: 'model', result: { model_id: '4' } });
      if (method === 'GET' && path === '/api/models/4') return jsonResponse(createdModel);
      if (method === 'POST' && path === '/api/models') {
        modelPosts += 1;
        return jsonResponse(
          { error: { code: 'internal', message: 'safe uncertain response' } },
          503,
        );
      }
      if (method === 'GET' && path.startsWith('/api/models/3/binding-candidates?'))
        return jsonResponse({
          ...coreNumberedPage([]),
          pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
        });
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<ModelsPage />, { station: 'user', role: 'user' });
    await screen.findByRole('heading', { name: 'My models' });
    await rendered.user.click(screen.getByRole('button', { name: 'Create model' }));
    await rendered.user.click(screen.getByRole('radio', { name: 'Custom name and sources' }));
    const createForm = within(screen.getByLabelText('Model name').closest('form')!);
    const providerInput = createForm.getByLabelText('Prefix') as HTMLInputElement;
    const nameInput = createForm.getByLabelText('Model name') as HTMLInputElement;
    const save = screen.getByRole('button', { name: 'Save' });
    for (const [input, value] of [
      [providerInput, provider],
      [nameInput, name],
    ] as const) {
      await rendered.user.click(input);
      await rendered.user.paste(value + 'Z');
      expect(input).toHaveValue(value + 'Z');
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(save).toBeDisabled();
      await rendered.user.keyboard('{Backspace}');
      expect(input).toHaveValue(value);
      expect(input).not.toHaveAttribute('aria-invalid', 'true');
    }
    expect(modelPosts).toBe(0);
    expect(save).toBeEnabled();
    await rendered.user.click(save);
    await screen.findAllByText(`${provider}/${name}`);
    await waitFor(() => expect(modelReads).toBeGreaterThan(1));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Create model' })).not.toBeInTheDocument(),
    );
    const original = fetchMock.mock.calls.find(
      (call) => requestPath(call[0]) === '/api/models' && call[1]?.method === 'POST',
    )!;
    expect(lastBody(fetchMock, 'POST', '/api/models')).toMatchObject({ provider, model: name });
    expect(lastBody(fetchMock, 'POST', '/api/resource-operation-status')).toEqual({
      operation_key: new Headers(original[1]?.headers).get('Idempotency-Key'),
    });
    expect(modelPosts).toBe(1);
  });

  test('handles an Anthropic binding conflict as a frozen 409 with authoritative reconciliation', async () => {
    const anthropicEndpoint = { ...coreEndpoint, id: '4', connector_type: 'anthropic-compatible' };
    const anthropicKey = { ...coreEndpointKey, id: '5', endpoint_id: '4' };
    const anthropicModel = {
      ...coreModel,
      transport_rule: 'passthrough',
      flatten_tool_calls: true,
      binding_revision: '0',
      binding_count: '0',
    };
    const candidate = {
      native_services: ['anthropic_messages'],
      model_types: ['chat_completions'],
      service_routes: [
        { operation: 'chat_completions', native_service: 'anthropic_messages', mode: 'converted' },
      ],
      capabilities: { can_bind: true, unavailable_reason: null },
      endpoint_key_id: '5',
      endpoint_base_url: anthropicEndpoint.base_url,
      connector_type: 'anthropic-compatible',
      endpoint_note: anthropicEndpoint.note,
      endpoint_key_display_head: anthropicKey.display_head,
      endpoint_key_display_tail: anthropicKey.display_tail,
      endpoint_key_note: anthropicKey.note,
      upstream_model_id: 'claude-3',
      source_types: ['automatic'],
    };
    let bindingReads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/models?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([anthropicModel]));
      if (method === 'GET' && path === '/api/models/3') return jsonResponse(anthropicModel);
      if (method === 'GET' && path === '/api/models/3/bindings') {
        bindingReads += 1;
        return jsonResponse({ bindings: [], binding_revision: '0' });
      }
      if (method === 'GET' && path === '/api/connections?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([]));
      if (method === 'GET' && path === '/api/endpoints?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([anthropicEndpoint]));
      if (method === 'GET' && path === '/api/endpoints/4/keys?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([anthropicKey]));
      if (method === 'GET' && path.startsWith('/api/models/3/binding-candidates?')) {
        const params = new URLSearchParams(path.split('?')[1]);
        expect(params.get('endpoint_id')).toBe('4');
        expect(params.get('key_id')).toBe('5');
        return jsonResponse(coreNumberedPage([candidate]));
      }
      if (method === 'POST' && path === '/api/models/3/bindings/batch-receipt') {
        return jsonResponse(
          { error: { code: 'conflict', message: 'binding policy conflict' } },
          409,
        );
      }
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<ModelsPage />, { station: 'user', role: 'user' });
    await screen.findByRole('heading', { name: 'My models' });
    await rendered.user.click(await screen.findByRole('button', { name: 'provider/model' }));
    await rendered.user.click(await screen.findByRole('checkbox', { name: 'claude-3' }));
    await rendered.user.click(screen.getByRole('button', { name: 'Add selected sources (1)' }));
    await waitFor(() =>
      expect(lastBody(fetchMock, 'POST', '/api/models/3/bindings/batch-receipt')).toEqual({
        expected_binding_revision: '0',
        selections: [
          {
            targets: [
              {
                endpoint_key_id: '5',
                upstream_model_id: 'claude-3',
                native_services: ['anthropic_messages'],
              },
            ],
          },
        ],
      }),
    );
    await waitFor(() => expect(bindingReads).toBeGreaterThan(1));
    expect(screen.getByRole('button', { name: 'Add selected sources (1)' })).toBeEnabled();
    expect(
      fetchMock.mock.calls.filter(
        (call) =>
          requestPath(call[0] as string) === '/api/models/3/bindings/batch-receipt' &&
          (call[1] as RequestInit | undefined)?.method === 'POST',
      ),
    ).toHaveLength(1);
  });

  test('sends the complete binding order and the revision-bound logical-model policy', async () => {
    let currentModel = { ...coreModel };
    let bindings = [coreBinding('10', 'gpt-a', 0), coreBinding('11', 'gpt-b', 1)];
    let bindingRevision = '2';
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/models?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([currentModel]));
      if (method === 'GET' && path === '/api/models/3') return jsonResponse(currentModel);
      if (method === 'GET' && path === '/api/models/3/bindings')
        return jsonResponse({ bindings, binding_revision: bindingRevision });
      if (method === 'GET' && path === '/api/endpoints?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([]));
      if (method === 'PUT' && path === '/api/models/3/bindings/order') {
        bindings = [coreBinding('11', 'gpt-b', 0), coreBinding('10', 'gpt-a', 1)];
        bindingRevision = '3';
        return jsonResponse({ binding_revision: bindingRevision });
      }
      if (method === 'PATCH' && path === '/api/models/3') {
        currentModel = {
          ...currentModel,
          transport_rule: 'passthrough',
          flatten_tool_calls: true,
          revision: '2',
          updated_at: 1_700_000_002,
        };
        return jsonResponse(currentModel);
      }
      if (method === 'GET' && path.startsWith('/api/models/3/binding-candidates?'))
        return jsonResponse({
          ...coreNumberedPage([]),
          pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
        });
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<ModelsPage />, { station: 'user', role: 'user' });
    await screen.findByRole('heading', { name: 'My models' });
    await rendered.user.click(await screen.findByRole('button', { name: 'provider/model' }));
    const sources = (await screen.findByRole('heading', { name: 'Sources and order' })).closest(
      'section',
    )!;
    const row = (await within(sources).findByText('gpt-a')).closest('li')!;
    await rendered.user.click(within(row).getByRole('button', { name: 'Move down' }));
    await rendered.user.click(screen.getByRole('button', { name: 'Save complete order' }));
    await waitFor(() =>
      expect(lastBody(fetchMock, 'PUT', '/api/models/3/bindings/order')).toEqual({
        expected_binding_revision: '2',
        order: ['11', '10'],
        response: 'receipt',
      }),
    );
    await rendered.user.click(screen.getByRole('button', { name: 'Edit model' }));
    await rendered.user.click(screen.getByText('Advanced behavior'));
    await rendered.user.click(
      screen.getByRole('switch', { name: 'Turn tool calls into plain text (chat only)' }),
    );
    await rendered.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(lastBody(fetchMock, 'PATCH', '/api/models/3')).toEqual({
        cloudflare_proxy_enabled: false,
        model_types: ['chat_completions', 'embeddings'],
        provider: 'provider',
        model: 'model',
        silent_retry: false,
        flatten_tool_calls: true,
        role_policy: { default_action: 'native', rules: {} },
        expected_revision: '1',
      }),
    );
    await waitFor(() =>
      expect(rendered.queryClient.getQueryData(coreKeys.model('1', '3'))).toMatchObject({
        revision: '2',
        route_strategy: coreModel.route_strategy,
        transport_rule: coreModel.transport_rule,
        session_headers: [],
        flatten_tool_calls: true,
      }),
    );
  });

  test.each([false, true])(
    'checks the displayed binding before removal with no endpoint candidates (updated: %s)',
    async (updated) => {
      const binding = coreBinding('10', 'gpt-a', 0);
      const oneBindingModel = { ...coreModel, binding_count: '1' };
      let deleted = false;
      const fallback = installJsonFetchFixtures([
        { method: 'GET', path: '/api/session', body: coreSession },
        {
          method: 'GET',
          path: '/api/models?page=1&page_size=20',
          body: coreNumberedPage([oneBindingModel]),
        },
        { method: 'GET', path: '/api/models/3', body: oneBindingModel },
        {
          method: 'GET',
          path: '/api/models/3/bindings',
          body: { bindings: [binding], binding_revision: '2' },
        },
        {
          method: 'GET',
          path: '/api/endpoints?page=1&page_size=20',
          body: coreNumberedPage([]),
        },
        {
          method: 'DELETE',
          path: '/api/models/3/bindings/10',
          body: { binding_revision: '3' },
        },
      ]);
      const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const path = requestPath(input);
        const method = (
          init?.method ?? (input instanceof Request ? input.method : 'GET')
        ).toUpperCase();
        if (method === 'DELETE' && path === '/api/models/3/bindings/10') {
          deleted = true;
          return jsonResponse({ binding_revision: '3' });
        }
        if (method === 'GET' && path === '/api/models/3/bindings')
          return jsonResponse(
            deleted
              ? { bindings: [], binding_revision: '3' }
              : { bindings: [binding], binding_revision: '2' },
          );
        return fallback(input, init);
      });
      vi.stubGlobal('fetch', fetchMock);
      const rendered = await renderWithProviders(<ModelsPage />, { station: 'user', role: 'user' });
      await screen.findByRole('heading', { name: 'My models' });
      await rendered.user.click(await screen.findByRole('button', { name: 'provider/model' }));
      await rendered.user.click(
        await screen.findByRole('button', { name: 'Source actions for gpt-a' }),
      );
      const remove = await screen.findByRole('menuitem', { name: 'Remove source' });
      expect(remove).toBeEnabled();
      await rendered.user.click(remove);
      const dialog = screen.getByRole('alertdialog');
      expect(within(dialog).getByText('gpt-a')).toBeVisible();
      expect(within(dialog).getByText(/provider\/model/)).toBeVisible();
      const confirm = within(dialog).getByRole('button', { name: 'Remove source' });
      if (updated) {
        const key = coreKeys.bindings('1', '3');
        const previous = rendered.queryClient.getQueryData<{ binding_revision: string }>(key);
        expect(previous?.binding_revision).toBe('2');
        act(() => {
          rendered.queryClient.setQueryData(key, { ...previous, binding_revision: '3' });
        });
        await waitFor(() => expect(confirm).toBeDisabled());
        expect(within(dialog).getByRole('alert')).toHaveTextContent('This item changed');
        await rendered.user.click(confirm);
        expect(deleted).toBe(false);
        await rendered.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('alertdialog')).toBeNull();
        return;
      }
      await rendered.user.click(confirm);
      await waitFor(() =>
        expect(lastBody(fetchMock, 'DELETE', '/api/models/3/bindings/10')).toEqual({
          expected_binding_revision: '2',
          response: 'receipt',
        }),
      );
      await waitFor(() => expect(screen.queryByText('gpt-a')).toBeNull());
    },
  );

  test('submits an existing owned key with all protocol services and exact credential authorization', async () => {
    const capability = {
      state: 'available',
      donation_intake: 'open',
      server_now: 1_788_100_000,
      models: [
        {
          recurring_discount: {
            enabled: false,
            time_zone: 'UTC',
            default_percent: 100,
            periods: [],
          },
          effective_discount: { source: 'fixed', percent: 80, next_change_at: null },

          model_types: ['chat_completions', 'embeddings'],
          id: '7',
          provider: 'provider',
          model: 'charity-model',
          full_name: '[公益]provider/charity-model',
          pricing: {
            current_user_price_milli: '2400',
            current_user_prices_milli: null,

            mode: 'per_request',
            user_price_milli: '3000',
            discounted_user_price_milli: '2400',
            user_prices_milli: null,
            discounted_user_prices_milli: null,
          },
          discount: {
            enabled: true,
            percent: 80,
            start_at: 1_788_099_000,
            end_at: 1_788_101_000,
          },
        },
      ],
    };
    const donation = {
      id: '9',
      status: 'pending',
      revision: '1',
      description: 'fixture donation',
      review_result: null,
      keys: [
        {
          id: '6',
          endpoint_key_id: '2',
          display_head: 'sk-a',
          display_tail: 'tail',
          safe_source: {
            kind: 'custom',
            base_url: coreEndpoint.base_url,
            connector_type: coreEndpoint.connector_type,
          },
          physical_enabled: false,
          charity_state: 'pending',
          limits: { price: null, calls: null, tokens: null },
          usage: {
            price_used: '0',
            price_inflight: '0',
            calls_used: '0',
            calls_inflight: '0',
            tokens_used: '0',
            tokens_inflight: '0',
          },
          token_reserve: 0,
          expires_at: null,
          failure_disable_threshold: '10',
          smart_backoff: null,
          streak: { generation: '1', count: '0', failure_disabled: false },
          ended_reason: null,
        },
      ],
      created_at: 1_700_000_000,
      updated_at: 1_700_000_000,
    };
    const catalog = {
      models: capability.models.map((model) => ({
        ...model,
        public_description: 'Fixture charity model',
        enabled: true,
        allowed_levels: [1, 2, 3, 4, 5],
        level_allowed: true,
        availability: 'available',
        currently_available: true,
      })),
      pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
      donation_intake: 'open',
      server_now: capability.server_now,
    };
    let submitted = false;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(session);
      if (
        method === 'GET' &&
        path ===
          '/api/charity/models?view=catalog&page=1&page_size=20&allowed_for_me=true&currently_available=true'
      ) {
        return jsonResponse(catalog);
      }
      if (method === 'GET' && path === '/api/charity/models?view=donation_intake')
        return jsonResponse(capability);
      if (method === 'GET' && path === '/api/endpoint-create-options')
        return jsonResponse({
          base_connector_types: ['openai-compatible'],
          mainstream_channels: [],
          native_service_options: [
            {
              connector_type: 'openai-compatible',
              configuration_type: 'openai-compatible',
              native_services: donationProtocolServices,
              default_native_services: ['chat_completions', 'embeddings', 'images_generations'],
              rerank_formats: ['generic', 'cohere', 'jina', 'voyage', 'siliconflow'],
            },
          ],
        });
      if (method === 'GET' && path === '/api/time-zones') {
        return jsonResponse({
          version: 'go1.26.6-zoneinfo',
          zones: [...new Set(['UTC', Intl.DateTimeFormat().resolvedOptions().timeZone])].sort(),
        });
      }
      if (method === 'GET' && path === '/api/donations?view=current&page=1&page_size=20') {
        const summary = Object.fromEntries(
          Object.entries(donation).filter(([name]) => name !== 'keys'),
        );
        return jsonResponse(
          coreNumberedPage(
            submitted
              ? [
                  {
                    ...summary,
                    key_count: '1',
                    state_counts: {
                      available: '0',
                      rate_limited: '0',
                      pending: '1',
                      disabled: '0',
                      suspended: '0',
                      exhausted: '0',
                      expired: '0',
                      ended: '0',
                    },
                    source_count: '1',
                    sources: [donation.keys[0].safe_source],
                  },
                ]
              : [],
          ),
        );
      }
      if (method === 'GET' && path === '/api/endpoints?page=1&page_size=20') {
        return jsonResponse(coreNumberedPage([coreEndpoint]));
      }
      if (
        method === 'GET' &&
        path === '/api/endpoints/1/keys?page=1&page_size=20&credential_available=true'
      ) {
        return jsonResponse(
          coreNumberedPage([
            {
              ...coreEndpointKey,
              native_services: ['chat_completions', 'embeddings'],
              credential_id: '12',
              credential_version: '3',
              grant_revision: '4',
              browse: {
                donation_eligibility: submitted ? 'already_donated' : 'eligible',
                model_count: '0',
                binding_count: '0',
                available_binding_count: '0',
                discovery: coreCatalogUnknown.evidence,
                preview: [],
              },
            },
          ]),
        );
      }
      if (method === 'POST' && path === '/api/donations') {
        submitted = true;
        return jsonResponse(donation);
      }
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderWithProviders(<CharityPage />, {
      station: 'user',
      role: 'user',
    });
    await screen.findByText('[公益]provider/charity-model');
    await rendered.user.click(screen.getByRole('tab', { name: 'Donate my keys' }));
    await rendered.user.click(await screen.findByRole('button', { name: 'Choose keys…' }));
    await rendered.user.click(await screen.findByRole('button', { name: /^primary/ }));
    await rendered.user.click(await screen.findByRole('checkbox', { name: /sk-a…tail/ }));
    expect(screen.queryByRole('checkbox', { name: 'Chat completions' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Embeddings' })).not.toBeInTheDocument();
    await rendered.user.click(screen.getByRole('button', { name: 'Done' }));
    await rendered.user.type(screen.getByLabelText('Donation description'), 'fixture donation');
    await rendered.user.click(
      screen.getByRole('checkbox', {
        name: 'I own every selected resource or have authorization to contribute its capacity.',
      }),
    );
    expect(screen.queryByPlaceholderText(/new key/i)).toBeNull();
    expect(screen.queryByPlaceholderText(/base url/i)).toBeNull();
    await rendered.user.click(
      within(
        screen.getByRole('radiogroup', { name: 'Accept a public Discord thank-you' }),
      ).getByRole('radio', { name: 'No' }),
    );
    await rendered.user.click(screen.getByRole('button', { name: 'Submit for review' }));

    await waitFor(() =>
      expect(lastBody(fetchMock, 'POST', '/api/donations')).toEqual({
        description: 'fixture donation',
        keys: [
          {
            endpoint_key_id: '2',
            native_services: donationProtocolServices,
            credential_id: '12',
            credential_version: '3',
            grant_revision: '4',
            expires_at: null,
            failure_disable_threshold: '10',
          },
        ],
        ownership_authorized: true,
        discord_public_thanks: false,
      }),
    );
    expect(JSON.stringify(lastBody(fetchMock, 'POST', '/api/donations'))).not.toMatch(
      /secret|base_url|max_concurrency|rpm_limit|discovery_source/i,
    );
    await screen.findByText('Donation submitted for review.');
    await rendered.user.click(screen.getByRole('tab', { name: 'My donations' }));
    await expect(screen.findByText('fixture donation')).resolves.toBeVisible();
    expect(fetchMock.mock.calls.some(([input]) => requestPath(input).includes('limit=100'))).toBe(
      false,
    );
  });

  test('fails closed when the charity capability omits donation intake', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(session);
      if (
        method === 'GET' &&
        path ===
          '/api/charity/models?view=catalog&page=1&page_size=20&allowed_for_me=true&currently_available=true'
      ) {
        return jsonResponse({
          models: [],
          pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
          donation_intake: 'closed',
          server_now: 1_788_100_000,
        });
      }
      if (method === 'GET' && path === '/api/charity/models?view=donation_intake') {
        return jsonResponse({ state: 'no_models', models: [] });
      }
      if (method === 'GET' && path === '/api/donations?limit=100') {
        return jsonResponse(corePage([]));
      }
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderWithProviders(<CharityPage />, { station: 'user', role: 'user' });
    await rendered.user.click(await screen.findByRole('tab', { name: 'Donate my keys' }));
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((alert) => /invalid response/i.test(alert.textContent ?? ''))).toBe(true);
    expect(alerts[0]).toBeVisible();
    expect(screen.queryByText('Submit a charity donation')).toBeNull();
    expect(
      fetchMock.mock.calls.some((call) =>
        requestPath(call[0] as string).startsWith('/api/endpoints'),
      ),
    ).toBe(false);
  });

  test('fails closed when an OpenAI key response omits its required store policy', async () => {
    const malformedKey = { ...coreEndpointKey } as Record<string, unknown>;
    delete malformedKey.force_store_false;
    installJsonFetchFixtures([
      { method: 'GET', path: '/api/session', body: coreSession },
      { method: 'GET', path: '/api/endpoints/1', body: coreEndpoint },
      {
        method: 'GET',
        path: '/api/endpoints/1/keys?page=1&page_size=20',
        body: coreNumberedPage([malformedKey]),
      },
    ]);
    await renderWithProviders(endpointRouteTree(), {
      station: 'user',
      role: 'user',
      route: '/endpoints/1',
    });
    const errors = await screen.findAllByRole('alert');
    expect(
      errors.some((alert) => /Could not load this section/.test(alert.textContent ?? '')),
    ).toBe(true);
  });

  test('fails closed when a binding order exceeds the frozen range', async () => {
    installJsonFetchFixtures([
      { method: 'GET', path: '/api/session', body: coreSession },
      {
        method: 'GET',
        path: '/api/models?page=1&page_size=20',
        body: coreNumberedPage([coreModel]),
      },
      { method: 'GET', path: '/api/models/3', body: coreModel },
      {
        method: 'GET',
        path: '/api/models/3/binding-candidates?page=1&page_size=10',
        body: {
          ...coreNumberedPage([]),
          pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
        },
      },
      {
        method: 'GET',
        path: '/api/models/3/bindings',
        body: {
          bindings: [{ ...coreBinding('10', 'gpt-a', 0), ord: 1_000_001 }],
          binding_revision: '2',
        },
      },
      {
        method: 'GET',
        path: '/api/endpoints?page=1&page_size=20',
        body: coreNumberedPage([]),
      },
    ]);
    const rendered = await renderWithProviders(<ModelsPage />, { station: 'user', role: 'user' });
    await screen.findByRole('heading', { name: 'My models' });
    await rendered.user.click(await screen.findByRole('button', { name: 'provider/model' }));
    const errors = await screen.findAllByRole('alert');
    expect(rendered.queryClient.getQueryData(coreKeys.bindings('1', '3'))).toBeUndefined();
    expect(
      errors.some((alert) => /Could not load this section/.test(alert.textContent ?? '')),
    ).toBe(true);
  });

  test('rejects a non-empty invalid reviewer expiry and sends no PATCH', async () => {
    const detailDonation = pendingDonationFixture('20', 'review expiry fixture');
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: { admin: { username: 'fixture-admin' } } },
      {
        method: 'GET',
        path: '/admin/api/time-context',
        body: { mode: 'site', offset_minutes: 330 },
      },
      {
        method: 'GET',
        path: '/admin/api/time-zones',
        body: {
          version: 'go1.26.6-zoneinfo',
          zones: ['America/Indianapolis', 'UTC'],
        },
      },
      {
        method: 'GET',
        path: '/admin/api/donations?page=1&page_size=20',
        body: managementNumberedPage([managedDonationPageSummary(detailDonation)]),
      },
      { method: 'GET', path: '/admin/api/donations/20', body: detailDonation },
      {
        method: 'GET',
        path: '/admin/api/donations/20/keys?page=1&page_size=20',
        body: managementNumberedPage(
          detailDonation.keys.map((key) => managedDonationKeyPageSummary(detailDonation, key)),
        ),
      },
      { method: 'POST', path: '/admin/api/donations/20/review', body: detailDonation },
    ]);
    const rendered = await renderWithProviders(<RealManagement frame="admin" />, {
      station: 'admin',
      role: 'admin',
    });
    await screen.findByRole('cell', { name: /^review expiry fixture/ });
    await rendered.user.click(screen.getByRole('button', { name: 'Review' }));
    await screen.findByRole('heading', { name: 'Review pending submission' });
    await rendered.user.type(screen.getByLabelText('Reason'), 'expiry validation');
    await rendered.user.click(screen.getByRole('checkbox', { name: 'No expiry' }));
    const expiry = document.querySelector<HTMLInputElement>('input[type="datetime-local"]');
    if (!expiry) throw new Error('review expiry control not found');
    Object.defineProperty(expiry, 'value', {
      configurable: true,
      writable: true,
      value: 'not-a-date',
    });
    fireEvent.change(expiry);
    await expect(
      screen.findByText(
        'Each effective expiry must be a valid supported date or permanent where authorized.',
      ),
    ).resolves.toBeVisible();
    expect(
      fetchMock.mock.calls.filter((call) => {
        const requestURL = new URL(String(call[0]), window.location.origin);
        const requestInit = call[1] as RequestInit | undefined;
        return (
          requestURL.pathname === '/admin/api/donations/20/review' && requestInit?.method === 'POST'
        );
      }),
    ).toHaveLength(0);
    await rendered.user.click(screen.getByRole('checkbox', { name: 'No expiry' }));
    await rendered.user.click(screen.getByRole('button', { name: 'Approve donation' }));
    await waitFor(() =>
      expect(lastBody(fetchMock, 'POST', '/admin/api/donations/20/review')).toMatchObject({
        decision: 'approve',
        key_settings: [{ expires_at: null }],
      }),
    );
  });

  test('keeps management actions disabled on detail failure and enables them after retry', async () => {
    const detailDonation = pendingDonationFixture('21', 'detail retry fixture');
    let detailReads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const requestURL = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && requestURL.pathname === '/admin/api/session')
        return jsonResponse({ admin: { username: 'fixture-admin' } });
      if (method === 'GET' && requestURL.pathname === '/admin/api/time-context')
        return jsonResponse({ mode: 'site', offset_minutes: 330 });
      if (method === 'GET' && requestURL.pathname === '/admin/api/time-zones')
        return jsonResponse({
          version: 'go1.26.6-zoneinfo',
          zones: ['America/Indianapolis', 'UTC'],
        });
      if (method === 'GET' && requestURL.pathname === '/admin/api/donations')
        return jsonResponse(managementNumberedPage([managedDonationPageSummary(detailDonation)]));
      if (method === 'GET' && requestURL.pathname === '/admin/api/donations/21') {
        detailReads += 1;
        return detailReads === 1
          ? jsonResponse(
              { error: { code: 'service_unavailable', message: 'detail temporarily unavailable' } },
              503,
            )
          : jsonResponse(detailDonation);
      }
      if (method === 'GET' && requestURL.pathname === '/admin/api/donations/21/keys')
        return jsonResponse(
          managementNumberedPage(
            detailDonation.keys.map((key) => managedDonationKeyPageSummary(detailDonation, key)),
          ),
        );
      if (method === 'POST' && requestURL.pathname === '/admin/api/donations/21/review')
        return jsonResponse(detailDonation);
      throw new Error(
        `Unexpected fixture request: ${method} ${requestURL.pathname}${requestURL.search}`,
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<RealManagement frame="admin" />, {
      station: 'admin',
      role: 'admin',
    });
    await screen.findByRole('cell', { name: /^detail retry fixture/ });
    await rendered.user.click(screen.getByRole('button', { name: 'Review' }));
    await waitFor(() => expect(detailReads).toBeGreaterThan(0));
    await rendered.user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(detailReads).toBe(2));
    await rendered.user.type(screen.getByLabelText('Reason'), 'detail recovered');
    await rendered.user.click(screen.getByRole('button', { name: 'Approve donation' }));
    await waitFor(() =>
      expect(lastBody(fetchMock, 'POST', '/admin/api/donations/21/review')).toMatchObject({
        decision: 'approve',
      }),
    );
  });

  test('reviews the whole pending set and returns from approved-key bindings without reopening terminal keys', async () => {
    let approved = false;
    let donation: Omit<ManagedDonationFixture, 'keys'> & {
      keys: (ManagedKeyFixture & { can_manage: boolean })[];
      use_summary: { total: string; pending: string; approved: string; rejected: string };
    } = {
      ...pendingDonationFixture('9', 'Pending review with an ended key'),
      keys: [
        { ...managedKeyFixture, can_manage: false },
        {
          ...managedKeyFixture,
          id: '7',
          endpoint_key_id: '3',
          display_head: 'sk-b',
          charity_state: 'ended',
          ended_reason: 'terminated',
          can_manage: false,
        },
      ],
      use_summary: { total: '2', pending: '1', approved: '0', rejected: '1' },
    };
    const useVersion = (status: 'pending' | 'approved' | 'rejected') => ({
      credential_id: '8',
      credential_version: '1',
      grant_revision: '1',
      status,
      review_note: '',
      reviewed_at: null,
      expected_review_revision: null,
      discovery_source_id: null,
      discovery_source_revision: null,
      display_head: 'sk-a',
      display_tail: 'tail',
      review: { required: false, revision: null, material_available: true },
      discovery: null,
    });
    const uses = () =>
      [0, 1].map((index) => ({
        id: String(20 + index),
        donation_id: '9',
        donation_key_id: index ? '7' : '6',
        endpoint_key_id: index ? '3' : '2',
        native_service: index ? 'responses' : 'chat_completions',
        enabled: true,
        discovery_enabled: false,
        revision: approved && !index ? '2' : '1',
        approved: approved && !index ? useVersion('approved') : null,
        pending: !index && !approved ? useVersion('pending') : null,
        latest: useVersion(index ? 'rejected' : approved ? 'approved' : 'pending'),
        health: null,
        capabilities: {
          can_review: !approved && !index,
          can_manage: approved && !index,
          can_reset_failures: false,
          can_discover: false,
          can_bind: approved && !index,
          unavailable_reason: null,
        },
      }));
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input), 'https://app.example');
      const method = init?.method ?? 'GET';
      const path = url.pathname;
      if (path === '/admin/api/session')
        return jsonResponse({ admin: { username: 'fixture-admin' } });
      if (path === '/admin/api/time-context')
        return jsonResponse({ mode: 'site', offset_minutes: 330 });
      if (path === '/admin/api/time-zones')
        return jsonResponse({
          version: 'go1.26.6-zoneinfo',
          zones: ['America/Indianapolis', 'UTC'],
        });
      if (path === '/admin/api/donations/9/pending-review' && method === 'POST') {
        expect(JSON.parse(String(init?.body))).toEqual({
          expected_revision: '1',
          decision: 'approve',
          reason: '',
          uses: [{ use_id: '20', expected_revision: '1', expected_review_revision: null }],
        });
        expect(new Headers(init?.headers).get('Idempotency-Key')).toBeTruthy();
        approved = true;
        donation = {
          ...donation,
          revision: '2',
          status: 'approved',
          review_result: { decision: 'approve', reason: '', reviewed_at: 1_800_000_000 },
          keys: donation.keys.map((key) => ({
            ...key,
            ...(key.id === '6' ? { charity_state: 'available' } : {}),
            can_manage: key.id === '6',
          })),
          use_summary: { total: '2', pending: '0', approved: '1', rejected: '1' },
        };
        return jsonResponse(donation);
      }
      if (path === '/admin/api/donations/9/keys/6' && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        donation = {
          ...donation,
          revision: '3',
          keys: donation.keys.map((key) =>
            key.id === '6' ? { ...key, safe_note: body.safe_note } : key,
          ),
        };
        return jsonResponse(donation);
      }
      if (path === '/admin/api/donations/9/uses') {
        const page = managementNumberedPage(
          uses().filter((row) => url.searchParams.get('state') !== 'pending' || row.pending),
        );
        return jsonResponse({
          ...page,
          pagination: {
            ...page.pagination,
            page_size: Number(url.searchParams.get('page_size') ?? 20),
          },
        });
      }
      if (path === '/admin/api/donations/9/keys/6/binding-options')
        return jsonResponse(
          managementNumberedPage([
            {
              charity_model_id: '11',
              full_name: 'Shared chat',
              enabled: true,
              binding_revision: '1',
            },
          ]),
        );
      if (path === '/admin/api/donations/9/keys')
        return jsonResponse(
          managementNumberedPage(
            donation.keys.map((key) => managedDonationKeyPageSummary(donation, key)),
          ),
        );
      if (path === '/admin/api/donations/9') return jsonResponse(donation);
      if (path === '/admin/api/donations')
        return jsonResponse(
          managementNumberedPage([
            { ...managedDonationPageSummary(donation), use_summary: donation.use_summary },
          ]),
        );
      throw Error('Unexpected ' + method + ' ' + url.pathname);
    });
    vi.stubGlobal('fetch', fetchMock);
    const view = await renderWithProviders(<RealManagement frame="admin" />, {
      station: 'admin',
      role: 'admin',
    });
    await screen.findByRole('cell', { name: /Pending review with an ended key/ });
    await view.user.click(screen.getByRole('button', { name: 'Review' }));
    await screen.findByRole('button', { name: 'Approve pending content' });
    expect(screen.queryByRole('button', { name: 'Models and bindings' })).toBeNull();
    await view.user.click(screen.getByRole('button', { name: 'Approve pending content' }));
    await view.user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Approve pending content',
      }),
    );
    const manage = await screen.findByRole('button', { name: 'Models and bindings' });
    expect(screen.getAllByRole('button', { name: 'Models and bindings' })).toHaveLength(1);
    expect(donation.status).toBe('approved');
    expect(donation.use_summary).toEqual({
      total: '2',
      pending: '0',
      approved: '1',
      rejected: '1',
    });
    const keyCard = manage.closest('section')!;
    const note = within(keyCard).getByLabelText('Review note');
    await view.user.clear(note);
    await view.user.type(note, 'Reviewed use');
    await view.user.click(within(keyCard).getByRole('button', { name: 'Save key limits' }));
    await waitFor(() =>
      expect(lastBody(fetchMock, 'PATCH', '/admin/api/donations/9/keys/6')).toMatchObject({
        expected_revision: '2',
        safe_note: 'Reviewed use',
      }),
    );
    await waitFor(() => expect(donation.revision).toBe('3'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Models and bindings' })).toBeEnabled(),
    );
    await view.user.click(screen.getByRole('button', { name: 'Models and bindings' }));
    await screen.findByText('Shared chat', { exact: true });
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('/keys/6/binding-options')),
    ).toBe(true);
    await view.user.click(screen.getByRole('button', { name: 'Return to donation settings' }));
    await screen.findByRole('button', { name: 'Models and bindings' });
    expect(
      within(
        screen.getByRole('button', { name: 'Models and bindings' }).closest('section')!,
      ).getByDisplayValue('Reviewed use'),
    ).toBeEnabled();
    donation = {
      ...donation,
      status: 'deleted',
      keys: donation.keys.map((key) => ({
        ...key,
        charity_state: 'ended',
        ended_reason: 'terminated',
        can_manage: true,
      })),
    };
    await act(async () => {
      await view.queryClient.invalidateQueries({ queryKey: charityKeys.root('admin') });
    });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Models and bindings' })).toBeNull(),
    );
    expect(screen.queryByRole('button', { name: 'Save key limits' })).toBeNull();
  });

  test.each([
    {
      frame: 'admin' as const,
      basePath: '/admin/api',
      station: 'admin' as const,
      role: 'admin' as const,
    },
    {
      frame: 'steward' as const,
      basePath: '/api/steward',
      station: 'user' as const,
      role: 'level5' as const,
    },
  ])(
    'allows the $frame management role to create and update charity flatten policy',
    async ({ frame, basePath, station, role }) => {
      const fetchMock = installJsonFetchFixtures([
        {
          method: 'GET',
          path: frame === 'admin' ? '/admin/api/session' : '/api/session',
          body:
            frame === 'admin'
              ? { admin: { username: 'fixture-admin' } }
              : { ...session, user: { ...session.user, effective_level: 6 } },
        },
        {
          method: 'GET',
          path: `${basePath}/time-context`,
          body: { mode: 'site', offset_minutes: 330 },
        },
        {
          method: 'GET',
          path: `${basePath === '/admin/api' ? '/admin/api' : '/api'}/time-zones`,
          body: {
            version: 'go1.26.6-zoneinfo',
            zones: ['America/Indianapolis', 'UTC'],
          },
        },
        {
          method: 'GET',
          path: `${basePath}/donations?page=1&page_size=20`,
          body: managementNumberedPage([]),
        },
        {
          method: 'GET',
          path: `${basePath}/charity-models?page=1&page_size=20`,
          body: managementNumberedPage([managedModelFixture]),
        },
        {
          method: 'GET',
          path: `${basePath}/charity-models/7`,
          body: managedModelFixture,
        },
        {
          method: 'GET',
          path: `${basePath}/charity-models/7/bindings`,
          body: { bindings: [bindingFixture], binding_revision: '1' },
        },
        {
          method: 'GET',
          path: `${basePath}/charity-models/7/binding-candidates?page=1&page_size=20`,
          body: managementNumberedPage([]),
        },
        {
          method: 'PATCH',
          path: `${basePath}/charity-models/7`,
          body: { ...managedModelFixture, flatten_tool_calls: true, revision: '2' },
        },
        {
          method: 'POST',
          path: `${basePath}/charity-models`,
          body: {
            ...managedModelFixture,
            id: '8',
            provider: 'new-provider',
            model: 'new-model',
            full_name: '[公益]new-provider/new-model',
            transport_rule: 'passthrough',
            flatten_tool_calls: true,
          },
        },
      ]);
      const rendered = await renderWithProviders(<RealManagement frame={frame} />, {
        station,
        role,
      });
      const flattenLabel = 'Convert tool calls to plain text (experimental, chat only)';
      await rendered.user.click(
        await screen.findByRole('tab', {
          name: frame === 'admin' ? 'Charity models and bindings' : 'Charity models and sources',
        }),
      );
      await screen.findByText('[公益]provider/charity-model');
      await rendered.user.click(screen.getByRole('button', { name: 'Manage' }));
      await rendered.user.click(
        await screen.findByRole('tab', { name: 'Model settings & pricing' }),
      );
      const editForm = await charityModelSettingsPanel();
      await rendered.user.click(
        within(editForm).getByRole('switch', {
          name: flattenLabel,
        }),
      );
      await rendered.user.click(within(editForm).getByRole('button', { name: /^Save model / }));
      await waitFor(() =>
        expect(lastBody(fetchMock, 'PATCH', `${basePath}/charity-models/7`)).toMatchObject({
          flatten_tool_calls: true,
        }),
      );

      await rendered.user.click(screen.getByRole('button', { name: 'Return to list' }));
      await rendered.user.click(screen.getByRole('button', { name: 'Create charity model' }));
      const createSummary = screen.getByRole('button', { name: 'Add charity model' });
      const createForm = createSummary.closest('.card');
      if (!(createForm instanceof HTMLElement))
        throw new Error('Missing charity model creation form');
      await rendered.user.type(within(createForm).getByLabelText('Provider'), 'new-provider');
      await rendered.user.type(within(createForm).getByLabelText('Model'), 'new-model');
      await rendered.user.click(
        within(createForm).getByRole('switch', {
          name: flattenLabel,
        }),
      );
      await rendered.user.click(
        within(createForm).getByRole('button', { name: 'Add charity model' }),
      );
      await waitFor(() =>
        expect(lastBody(fetchMock, 'POST', `${basePath}/charity-models`)).toMatchObject({
          transport_rule: 'passthrough',
          flatten_tool_calls: true,
        }),
      );
    },
  );

  test('keeps management controls hidden after a mutation 403 even if the sensitive root is evicted', async () => {
    // A sparse response must not borrow identity fields from the stale cache
    // and accidentally reopen the capability latch.
    let sessionReads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const requestURL = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && requestURL.pathname === '/api/session') {
        sessionReads += 1;
        return sessionReads === 1
          ? jsonResponse({ ...session, user: { ...session.user, effective_level: 6 } })
          : jsonResponse({ user: { effective_level: 6 } });
      }
      if (method === 'GET' && requestURL.pathname === '/api/steward/time-context')
        return jsonResponse({ mode: 'site', offset_minutes: 330 });
      if (method === 'GET' && requestURL.pathname === '/api/time-zones') {
        return jsonResponse({
          version: 'go1.26.6-zoneinfo',
          zones: ['America/Indianapolis', 'UTC'],
        });
      }
      if (method === 'GET' && requestURL.pathname === '/api/steward/donations') {
        expect(requestURL.search).toBe('?page=1&page_size=20');
        return jsonResponse(managementNumberedPage([]));
      }
      if (method === 'GET' && requestURL.pathname === '/api/steward/charity-models') {
        expect(requestURL.search).toBe('?page=1&page_size=20');
        return jsonResponse(managementNumberedPage([managedModelFixture]));
      }
      if (method === 'GET' && requestURL.pathname === '/api/steward/charity-models/7') {
        expect(requestURL.search).toBe('');
        return jsonResponse(managedModelFixture);
      }
      if (method === 'GET' && requestURL.pathname === '/api/steward/charity-models/7/bindings') {
        expect(requestURL.search).toBe('');
        return jsonResponse({ bindings: [bindingFixture], binding_revision: '1' });
      }
      if (
        method === 'GET' &&
        requestURL.pathname === '/api/steward/charity-models/7/binding-candidates'
      ) {
        expect(requestURL.search).toBe('?page=1&page_size=20');
        return jsonResponse(managementNumberedPage([]));
      }
      if (method === 'PATCH' && requestURL.pathname === '/api/steward/charity-models/7') {
        return jsonResponse({ error: { code: 'forbidden', message: 'capability revoked' } }, 403);
      }
      throw new Error(
        `Unexpected fixture request: ${method} ${requestURL.pathname}${requestURL.search}`,
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<RealManagement frame="steward" keepMounted />, {
      station: 'user',
      role: 'level5',
    });
    await rendered.user.click(
      await screen.findByRole('tab', { name: 'Charity models and sources' }),
    );
    await screen.findByText('[公益]provider/charity-model');
    await rendered.user.click(screen.getByRole('button', { name: 'Manage' }));
    await rendered.user.click(await screen.findByRole('tab', { name: 'Model settings & pricing' }));
    const editForm = await charityModelSettingsPanel();
    await rendered.user.click(
      within(editForm).getByRole('switch', {
        name: 'Convert tool calls to plain text (experimental, chat only)',
      }),
    );
    await rendered.user.click(within(editForm).getByRole('button', { name: /^Save model / }));

    await waitFor(() => {
      expect(screen.getByText(/Charity management access is no longer available/i)).toBeVisible();
      expect(
        screen.queryByRole('switch', {
          name: 'Convert tool calls to plain text (experimental, chat only)',
        }),
      ).toBeNull();
      expect(screen.queryByRole('button', { name: 'Add charity model' })).toBeNull();
    });
    // Exercise the mounted station's next authoritative session refresh after
    // the rejected write instead of leaving the sparse response unused.
    await rendered.queryClient.invalidateQueries({ queryKey: userKeys.session });
    await waitFor(() => expect(sessionReads).toBeGreaterThanOrEqual(2));
    expect(rendered.queryClient.getQueryData(userKeys.session)).toBeNull();
    expect(rendered.queryClient.getQueryData(charityManagementKeys.capability('steward'))).toBe(
      true,
    );

    // Evicting the remote query cache must not reopen the component-local
    // fail-closed latch after an authoritative rejection.
    rendered.queryClient.removeQueries({ queryKey: charityKeys.root('steward') });
    expect(screen.queryByRole('button', { name: 'Add charity model' })).toBeNull();

    await rendered.queryClient.invalidateQueries({
      queryKey: charityKeys.root('steward'),
    });
    expect(screen.queryByRole('button', { name: 'Add charity model' })).toBeNull();
    expect(fetchMock).toHaveBeenCalled();
  });

  test.each([
    {
      frame: 'admin' as const,
      basePath: '/admin/api',
      station: 'admin' as const,
      role: 'admin' as const,
    },
    {
      frame: 'steward' as const,
      basePath: '/api/steward',
      station: 'user' as const,
      role: 'level5' as const,
    },
  ])(
    'keeps the physical source read-only for the $frame review role and preserves donation-key ids',
    async ({ frame, basePath, station, role }) => {
      const detailDonation = pendingDonationFixture('9', 'review fixture');
      const reviewedDonation = {
        ...detailDonation,
        status: 'approved',
        revision: '2',
        review_result: { decision: 'approve', reason: 'approved', reviewed_at: 3 },
        reviewer: { user_id: '9', role: frame },
        keys: [{ ...managedKeyFixture, charity_state: 'available' }],
        updated_at: 3,
      };
      const fetchMock = installJsonFetchFixtures([
        {
          method: 'GET',
          path: frame === 'admin' ? '/admin/api/session' : '/api/session',
          body:
            frame === 'admin'
              ? { admin: { username: 'fixture-admin' } }
              : { ...session, user: { ...session.user, effective_level: 6 } },
        },
        {
          method: 'GET',
          path: `${basePath}/time-context`,
          body: { mode: 'site', offset_minutes: 330 },
        },
        {
          method: 'GET',
          path: `${basePath === '/admin/api' ? '/admin/api' : '/api'}/time-zones`,
          body: {
            version: 'go1.26.6-zoneinfo',
            zones: ['America/Indianapolis', 'UTC'],
          },
        },
        {
          method: 'GET',
          path: `${basePath}/donations?page=1&page_size=20`,
          body: managementNumberedPage([managedDonationPageSummary(detailDonation)]),
        },
        { method: 'GET', path: `${basePath}/donations/9`, body: detailDonation },
        {
          method: 'GET',
          path: `${basePath}/donations/9/keys?page=1&page_size=20`,
          body: managementNumberedPage(
            detailDonation.keys.map((key) => managedDonationKeyPageSummary(detailDonation, key)),
          ),
        },
        {
          method: 'POST',
          path: `${basePath}/donations/9/review`,
          body: reviewedDonation,
        },
      ]);
      const rendered = await renderWithProviders(<RealManagement frame={frame} />, {
        station,
        role,
      });
      await screen.findByRole('cell', { name: /^review fixture/ });
      await rendered.user.click(screen.getByRole('button', { name: 'Review' }));
      await screen.findByRole('heading', { name: /sk-a…tail.*upstream\.test\/v1/i });
      expect(screen.getByText(/Original key status: enabled/i)).toBeVisible();
      await rendered.user.type(screen.getByLabelText('Reason'), 'approved');
      await rendered.user.click(screen.getByRole('button', { name: 'Approve donation' }));
      await waitFor(() =>
        expect(lastBody(fetchMock, 'POST', `${basePath}/donations/9/review`)).toBeDefined(),
      );
      const body = lastBody(fetchMock, 'POST', `${basePath}/donations/9/review`);
      expect(body).toHaveProperty('key_settings.0.donation_key_id', '6');
      expect(body).not.toHaveProperty('key_settings.0.endpoint_key_id');
      expect(body).not.toHaveProperty('key_settings.0.physical_enabled');
      expect(body).not.toHaveProperty('key_settings.0.safe_source');
    },
  );

  test('changes steward log scope on exact role changes and discards late unredacted details', async () => {
    let level = 6;
    let detailReads = 0;
    let finishOld!: (response: Response) => void;
    const privateText = 'upstream peer 192.0.2.77';
    const metadata = {
      id: '3',
      kind: 'model_discovery',
      subject_id: `req_${'A'.repeat(22)}`,
      user_id: '17',
      attempt_seq: 1,
      event_seq: 1,
      http_status: 400,
      content_type: 'text/plain',
      bytes_saved: privateText.length,
      truncated: false,
      save_state: 'saved',
      created_at: 1800000000,
      expires_at: 1802592000,
      synthetic: false,
    };
    const detail = (redacted: boolean) => ({
      item: metadata,
      source: null,
      body: {
        ...metadata,
        encoding: 'utf-8',
        body: redacted ? 'upstream peer [redacted]' : privateText,
        ...(redacted ? { ipv4_redacted: true } : {}),
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const path = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        ).pathname;
        if (path === '/api/session')
          return jsonResponse({
            ...coreSession,
            user: { ...coreSession.user, effective_level: level },
          });
        if (path === '/api/steward/time-context')
          return jsonResponse({ mode: 'site', offset_minutes: 0 });
        if (path === '/api/time-zones') return jsonResponse({ version: 'test', zones: ['UTC'] });
        if (path === '/api/steward/logs') return jsonResponse(coreNumberedPage([]));
        if (path === '/api/steward/diagnostics')
          return jsonResponse({
            data: [metadata],
            next_before: null,
            from: 1799999999,
            to: 1800000001,
          });
        if (path === '/api/steward/diagnostics/3') {
          detailReads++;
          if (detailReads === 2)
            return new Promise<Response>((resolve) => {
              finishOld = resolve;
            });
          return jsonResponse(detail(level === 5));
        }
        throw new Error(`Unexpected request: ${path}`);
      }),
    );
    const rendered = await renderWithProviders(<StewardPage />, {
      station: 'user',
      route: '/steward?tab=logs',
    });
    const load = async () => {
      await rendered.user.click(
        await screen.findByRole('tab', { name: 'Discovery and activity' }, { timeout: 6000 }),
      );
      const diagnostics = await screen.findByRole('region', {
        name: 'Discovery and activity diagnostics',
      });
      fireEvent.click(within(diagnostics).getByRole('button', { name: 'Search' }));
      fireEvent.click(await screen.findByText(/req_AAAAA.*Attempt 1/));
      fireEvent.click(screen.getByRole('button', { name: 'Load error details and source' }));
    };
    await load();
    expect(await screen.findByText(privateText)).toBeVisible();
    await act(async () => {
      await rendered.queryClient.invalidateQueries({ queryKey: userKeys.session });
    });
    expect(screen.getByText(privateText)).toBeVisible();
    expect(detailReads).toBe(1);
    await load();
    await waitFor(() => expect(detailReads).toBe(2));
    level = 5;
    await act(async () => {
      await rendered.queryClient.invalidateQueries({ queryKey: userKeys.session });
    });
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Abuse audit' })).toBeNull());
    expect(await screen.findByRole('tab', { name: 'Request logs' })).toBeVisible();
    await act(async () => {
      finishOld(jsonResponse(detail(false)));
    });
    expect(screen.queryByText(privateText)).toBeNull();
    await load();
    expect(await screen.findByText('upstream peer [redacted]')).toBeVisible();
    level = 4;
    await act(async () => {
      await rendered.queryClient.invalidateQueries({ queryKey: userKeys.session });
    });
    expect(await screen.findByText(/don't have steward access on this account/i)).toBeVisible();
    expect(screen.queryByText('upstream peer [redacted]')).toBeNull();
    expect(
      JSON.stringify(
        rendered.queryClient
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain(privateText);
  });

  test('shares one session request between the station and capability view', async () => {
    let level = 6;
    const fetchMock = vi.fn(async () =>
      jsonResponse({ ...coreSession, user: { ...coreSession.user, effective_level: level } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    function SessionViews() {
      const station = useUserSession();
      const authority = useUserAuthority();
      return (
        <output data-testid="shared-session">
          {station.data?.user.effective_level}:{authority.data?.effective_level}
        </output>
      );
    }
    const rendered = await renderWithProviders(<SessionViews />, { station: 'user', role: 'user' });
    await waitFor(() => expect(screen.getByTestId('shared-session')).toHaveTextContent('6:6'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    level = 5;
    await act(async () => {
      await rendered.queryClient.invalidateQueries({ queryKey: operationsKeys.session });
    });
    await waitFor(() => expect(screen.getByTestId('shared-session')).toHaveTextContent('5:5'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('clears level-6 steward data after a server-forced demotion', async () => {
    const levelSix = { ...coreSession, user: { ...coreSession.user, effective_level: 6 } };
    const demoted = { ...coreSession, user: { ...coreSession.user, effective_level: 4 } };
    let sessionCalls = 0;
    let revoke = false;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const requestURL = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (method === 'GET' && requestURL.pathname === '/api/session') {
        const body = sessionCalls++ === 0 ? levelSix : demoted;
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (method === 'GET' && requestURL.pathname === '/api/steward/logs') {
        expect(requestURL.searchParams.get('page')).toBe('1');
        expect(requestURL.searchParams.get('page_size')).toBe('20');
        expect(requestURL.searchParams.has('limit')).toBe(false);
        if (!revoke)
          return new Response(JSON.stringify(coreNumberedPage([])), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        return new Response(
          JSON.stringify({ error: { code: 'forbidden', message: 'steward capability revoked' } }),
          {
            status: 403,
            headers: { 'content-type': 'application/json' },
          },
        );
      }
      throw new Error(
        `Unregistered test request: ${method} ${requestURL.pathname}${requestURL.search}`,
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<StewardPage />, {
      station: 'user',
      role: 'level5',
    });
    await screen.findByText('No logs');
    rendered.queryClient.setQueryData(charityKeys.models('steward', '', '', null), {
      data: [managedModelFixture],
      next_cursor: null,
    });
    revoke = true;
    await rendered.queryClient.invalidateQueries({ queryKey: roleLogKeys.root('steward') });
    await expect(
      screen.findByText(/don't have steward access on this account/i),
    ).resolves.toBeVisible();
    expect(sessionCalls).toBeGreaterThanOrEqual(2);
    expect(
      rendered.queryClient.getQueryData(charityKeys.models('steward', '', '', null)),
    ).toBeUndefined();
    expect(
      rendered.queryClient
        .getQueryCache()
        .getAll()
        .filter((query) => query.queryKey.slice(0, 4).join('/') === 'user/operations/steward/logs')
        .every((query) => query.state.data === undefined),
    ).toBe(true);
  });

  test('reopens the same steward user after a newer authoritative session success', async () => {
    const levelSix = { ...coreSession, user: { ...coreSession.user, effective_level: 6 } };
    let sessionCalls = 0;
    let logCalls = 0;
    let revoke = false;
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const requestURL = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (method === 'GET' && requestURL.pathname === '/api/session') {
        sessionCalls += 1;
        if (sessionCalls > 1) await refreshGate;
        return jsonResponse(levelSix);
      }
      if (method === 'GET' && requestURL.pathname === '/api/steward/logs') {
        logCalls += 1;
        if (revoke && logCalls === 2) {
          return jsonResponse(
            { error: { code: 'forbidden', message: 'temporary capability rejection' } },
            403,
          );
        }
        return jsonResponse(coreNumberedPage([]));
      }
      throw new Error(
        `Unregistered test request: ${method} ${requestURL.pathname}${requestURL.search}`,
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<StewardPage />, {
      station: 'user',
      role: 'level5',
    });
    await screen.findByText('No logs');
    revoke = true;
    await rendered.queryClient.invalidateQueries({ queryKey: roleLogKeys.root('steward') });
    await waitFor(() =>
      expect(screen.queryByRole('tab', { name: 'Charity management' })).toBeNull(),
    );
    await waitFor(() => expect(sessionCalls).toBeGreaterThanOrEqual(2));
    releaseRefresh();
    await waitFor(() =>
      expect(screen.queryByText(/don't have steward access on this account/i)).toBeNull(),
    );
    await expect(screen.findByText('No logs')).resolves.toBeVisible();
  });

  test('preserves a steward model draft across session refresh but clears it for another account', async () => {
    let accountID = '1';
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      expect(init?.method ?? 'GET').toBe('GET');
      if (url.pathname === '/api/session') {
        return jsonResponse({
          ...coreSession,
          user: { ...coreSession.user, id: accountID, effective_level: 6 },
        });
      }
      if (url.pathname === '/api/time-zones') {
        return jsonResponse({
          version: 'go1.26.6-zoneinfo',
          zones: ['America/Indianapolis', 'UTC'],
        });
      }
      if (url.pathname === '/api/steward/charity-models') {
        return jsonResponse(managementNumberedPage([managedModelFixture]));
      }
      if (url.pathname === '/api/steward/charity-models/7')
        return jsonResponse(managedModelFixture);
      if (url.pathname === '/api/steward/charity-models/7/bindings') {
        return jsonResponse({ bindings: [], binding_revision: '1' });
      }
      if (url.pathname === '/api/steward/charity-models/7/binding-candidates') {
        return jsonResponse(managementNumberedPage([]));
      }
      if (url.pathname === '/api/steward/logs') return jsonResponse(coreNumberedPage([]));
      if (url.pathname === '/api/steward/donations') {
        return jsonResponse(managementNumberedPage([]));
      }
      if (url.pathname === '/api/steward/donation-sources') {
        return jsonResponse(managementNumberedPage([]));
      }
      throw new Error(`Unexpected fixture request: ${url.pathname}${url.search}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<StewardPage />, {
      station: 'user',
      role: 'level5',
    });
    await rendered.user.click(await screen.findByRole('tab', { name: 'Charity management' }));
    await rendered.user.click(
      await screen.findByRole('tab', { name: 'Charity models and sources' }),
    );
    await screen.findByText('[公益]provider/charity-model');
    await rendered.user.click(screen.getByRole('button', { name: 'Manage' }));
    await rendered.user.click(await screen.findByRole('tab', { name: 'Model settings & pricing' }));
    const description = screen
      .getAllByRole('textbox', { name: 'Public description (plain text, optional)' })
      .at(-1)!;
    await rendered.user.type(description, 'Unsubmitted description');

    await act(async () => {
      await rendered.queryClient.invalidateQueries({ queryKey: operationsKeys.session });
    });
    expect(description).toBeInTheDocument();
    expect(description).toHaveValue('Unsubmitted description');
    expect(screen.getByRole('tab', { name: 'Charity models and sources' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    accountID = '2';
    await act(async () => {
      await rendered.queryClient.invalidateQueries({ queryKey: operationsKeys.session });
    });
    await waitFor(() => expect(description).not.toBeInTheDocument());
    expect(screen.queryByDisplayValue('Unsubmitted description')).toBeNull();
  });

  test('clears charity management data and removes write controls after an L6 downgrade', async () => {
    const levelSix = { ...coreSession, user: { ...coreSession.user, effective_level: 6 } };
    const demoted = { ...coreSession, user: { ...coreSession.user, effective_level: 4 } };
    let sessionCalls = 0;
    let demote = false;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const requestURL = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (method === 'GET' && requestURL.pathname === '/api/session') {
        sessionCalls += 1;
        return new Response(JSON.stringify(demote ? demoted : levelSix), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (method === 'GET' && requestURL.pathname === '/api/steward/logs') {
        return new Response(JSON.stringify(coreNumberedPage([])), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (method === 'GET' && requestURL.pathname === '/api/time-zones') {
        return new Response(
          JSON.stringify({
            version: 'go1.26.6-zoneinfo',
            zones: ['America/Indianapolis', 'UTC'],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        );
      }
      if (method === 'GET' && requestURL.pathname === '/api/steward/donations') {
        return new Response(JSON.stringify(managementNumberedPage([])), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (method === 'GET' && requestURL.pathname === '/api/steward/charity-models') {
        return new Response(JSON.stringify(managementNumberedPage([managedModelFixture])), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (method === 'GET' && requestURL.pathname === '/api/steward/charity-models/7') {
        return new Response(JSON.stringify(managedModelFixture), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (method === 'GET' && requestURL.pathname === '/api/steward/charity-models/7/bindings') {
        return new Response(JSON.stringify({ bindings: [], binding_revision: '1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (
        method === 'GET' &&
        requestURL.pathname === '/api/steward/charity-models/7/binding-candidates'
      ) {
        return new Response(JSON.stringify(managementNumberedPage([])), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (method === 'GET' && requestURL.pathname === '/api/steward/donation-sources') {
        return new Response(JSON.stringify(managementNumberedPage([])), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(
        `Unregistered test request: ${method} ${requestURL.pathname}${requestURL.search}`,
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<StewardPage />, {
      station: 'user',
      role: 'level5',
    });
    await screen.findByText('No logs');
    await rendered.user.click(screen.getByRole('tab', { name: 'Charity management' }));
    await rendered.user.click(
      await screen.findByRole('tab', { name: 'Charity models and sources' }),
    );
    await screen.findByText('[公益]provider/charity-model');
    const modelPageKey = [...charityKeys.root('steward'), 'model-pages'];
    expect(
      rendered.queryClient.getQueriesData({ queryKey: modelPageKey }).some(([, data]) => data),
    ).toBe(true);

    demote = true;
    await rendered.queryClient.invalidateQueries({ queryKey: operationsKeys.session });
    await screen.findByText(/don't have steward access on this account/i);
    expect(rendered.queryClient.getQueriesData({ queryKey: modelPageKey })).toEqual([]);
    expect(
      screen.queryByRole('switch', {
        name: 'Convert tool calls to plain text (experimental, chat only)',
      }),
    ).toBeNull();
    expect(
      fetchMock.mock.calls.some((call) => {
        const requestURL = new URL(String(call[0]), window.location.origin);
        const requestInit = call[1] as RequestInit | undefined;
        return requestInit?.method === 'PATCH' && requestURL.pathname.includes('/charity-models/');
      }),
    ).toBe(false);
    expect(sessionCalls).toBeGreaterThanOrEqual(2);
  });

  test('binds recovery to the exact subject and generation, including same-level switches', async () => {
    const rendered = await renderWithProviders(
      <ManagementSessionGate frame="steward">
        <span data-testid="session-gate-ready">ready</span>
      </ManagementSessionGate>,
      { station: 'user', role: 'level5' },
    );
    await screen.findByTestId('session-gate-ready');
    const client = rendered.queryClient;
    const staleGeneration = 1;
    client.setQueryData(charityManagementKeys.capability('steward'), true);
    const nextGeneration = beginManagementSessionRequest(client, 'steward');
    expect(noteManagementSessionSuccess(client, 'steward', session, staleGeneration)).toBe(false);
    expect(client.getQueryData(charityManagementKeys.capability('steward'))).toBe(true);
    const otherUser = {
      user: { ...session.user, id: '2', username: 'other-user', effective_level: 6 },
    };
    expect(noteManagementSessionSuccess(client, 'steward', otherUser, nextGeneration)).toBe(true);
    expect(client.getQueryData(charityManagementKeys.capability('steward'))).toBe(false);

    const downgradeGeneration = beginManagementSessionRequest(client, 'steward');
    expect(
      noteManagementSessionSuccess(
        client,
        'steward',
        {
          user: { ...otherUser.user, effective_level: 4 },
        },
        downgradeGeneration,
      ),
    ).toBe(true);
    expect(client.getQueryData(charityManagementKeys.capability('steward'))).toBe(true);
    const reauthGeneration = beginManagementSessionRequest(client, 'steward');
    expect(noteManagementSessionSuccess(client, 'steward', otherUser, reauthGeneration)).toBe(true);
    expect(client.getQueryData(charityManagementKeys.capability('steward'))).toBe(false);
  });

  test('binds administrator recovery to username rather than an administrator role', async () => {
    const rendered = await renderWithProviders(
      <ManagementSessionGate frame="admin">
        <span data-testid="session-gate-ready">ready</span>
      </ManagementSessionGate>,
      { station: 'admin', role: 'admin' },
    );
    await screen.findByTestId('session-gate-ready');
    const client = rendered.queryClient;
    client.setQueryData(charityManagementKeys.capability('admin'), true);
    const nextGeneration = beginManagementSessionRequest(client, 'admin');
    expect(
      noteManagementSessionSuccess(client, 'admin', { admin: { username: 'fixture-admin' } }, 1),
    ).toBe(false);
    expect(client.getQueryData(charityManagementKeys.capability('admin'))).toBe(true);
    expect(
      noteManagementSessionSuccess(
        client,
        'admin',
        { admin: { username: 'other-admin' } },
        nextGeneration,
      ),
    ).toBe(true);
    expect(client.getQueryData(charityManagementKeys.capability('admin'))).toBe(false);
  });

  test('keeps only binding data when its response envelope has extra fields', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: [], extra: true }));
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(
      <ManagementSessionGate frame="admin">
        <ManagementBindingsProbe />
      </ManagementSessionGate>,
      { station: 'admin', role: 'admin' },
    );
    await waitFor(() =>
      expect(screen.getByTestId('management-bindings-state')).toHaveTextContent('[]'),
    );
    expect(rendered.queryClient.getQueryData(charityManagementKeys.bindings('admin', '7'))).toEqual(
      [],
    );
  });

  test.each([{}, { data: null }, { data: 'wrong' }])(
    'rejects an unusable bindings envelope: %j',
    async (payload) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse(payload)),
      );
      const rendered = await renderWithProviders(
        <ManagementSessionGate frame="admin">
          <ManagementBindingsProbe />
        </ManagementSessionGate>,
        { station: 'admin', role: 'admin' },
      );
      await expect(screen.findByText(/invalid charity bindings list data/i)).resolves.toBeVisible();
      expect(
        rendered.queryClient.getQueryData(charityManagementKeys.bindings('admin', '7')),
      ).toBeUndefined();
    },
  );

  test('drops a management read that returns after the session generation changes', async () => {
    let release!: () => void;
    const responseGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestURL = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (requestURL.pathname === '/admin/api/charity-models/7/bindings') {
        await responseGate;
        return jsonResponse({ data: [] });
      }
      throw new Error(`Unexpected fixture request: ${requestURL.pathname}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(
      <ManagementSessionGate frame="admin">
        <ManagementBindingsProbe />
      </ManagementSessionGate>,
      { station: 'admin', role: 'admin' },
    );
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(0));
    const nextGeneration = beginManagementSessionRequest(rendered.queryClient, 'admin');
    expect(nextGeneration).toBe(2);
    noteManagementSessionSuccess(
      rendered.queryClient,
      'admin',
      { admin: { username: 'other-admin' } },
      nextGeneration,
    );
    await act(async () => {
      release();
      await responseGate;
    });
    expect(screen.queryByText(/old administrator/)).not.toBeInTheDocument();
    expect(
      rendered.queryClient.getQueryState(charityManagementKeys.bindings('admin', '7'))?.data,
    ).toBeUndefined();
    expect(rendered.queryClient.getQueryData(charityManagementKeys.capability('admin'))).not.toBe(
      true,
    );
  });

  test('does not cache or reconcile a management mutation response from an old subject', async () => {
    let release!: () => void;
    const responseGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const requestURL = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (requestURL.pathname === '/admin/api/charity-models' && init?.method === 'POST') {
        await responseGate;
        return jsonResponse(managedModel);
      }
      throw new Error(
        `Unexpected fixture request: ${init?.method ?? 'GET'} ${requestURL.pathname}`,
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(
      <ManagementSessionGate frame="admin">
        <ManagedModelMutationProbe />
      </ManagementSessionGate>,
      { station: 'admin', role: 'admin' },
    );
    await screen.findByRole('button', { name: 'run mutation' });
    await rendered.user.click(screen.getByRole('button', { name: 'run mutation' }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(1));
    const nextGeneration = beginManagementSessionRequest(rendered.queryClient, 'admin');
    expect(
      noteManagementSessionSuccess(
        rendered.queryClient,
        'admin',
        { admin: { username: 'other-admin' } },
        nextGeneration,
      ),
    ).toBe(true);
    release();
    await expect(screen.findByText(/management session changed/i)).resolves.toBeVisible();
    const mutations = rendered.queryClient.getMutationCache().getAll();
    expect(mutations.at(-1)?.state.data).toBeUndefined();
    expect(fetchMock.mock.calls).toHaveLength(1);
    expect(rendered.queryClient.getQueryData(charityManagementKeys.capability('admin'))).not.toBe(
      true,
    );
  });

  test('does not revoke a current administrator after an old management read returns 403', async () => {
    let release!: () => void;
    const responseGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestURL = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (requestURL.pathname === '/admin/api/charity-models/7/bindings') {
        await responseGate;
        return jsonResponse({ error: { code: 'forbidden', message: 'old administrator' } }, 403);
      }
      throw new Error(`Unexpected fixture request: ${requestURL.pathname}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(
      <ManagementSessionGate frame="admin">
        <ManagementBindingsProbe />
      </ManagementSessionGate>,
      { station: 'admin', role: 'admin' },
    );
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(1));
    const request = beginManagementSessionRequest(rendered.queryClient, 'admin');
    noteManagementSessionSuccess(
      rendered.queryClient,
      'admin',
      { admin: { username: 'other-admin' } },
      request,
    );
    await act(async () => {
      release();
      await responseGate;
    });
    expect(screen.queryByText(/old administrator/)).not.toBeInTheDocument();
    expect(fetchMock.mock.calls).toHaveLength(1);
    expect(rendered.queryClient.getQueryData(charityManagementKeys.capability('admin'))).not.toBe(
      true,
    );
  });

  test('does not revoke or reconcile a current administrator after an old mutation returns 401', async () => {
    let release!: () => void;
    const responseGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const requestURL = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (requestURL.pathname === '/admin/api/charity-models' && init?.method === 'POST') {
        await responseGate;
        return jsonResponse({ error: { code: 'unauthorized', message: 'old administrator' } }, 401);
      }
      throw new Error(
        `Unexpected fixture request: ${init?.method ?? 'GET'} ${requestURL.pathname}`,
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(
      <ManagementSessionGate frame="admin">
        <ManagedModelMutationProbe />
      </ManagementSessionGate>,
      { station: 'admin', role: 'admin' },
    );
    await screen.findByRole('button', { name: 'run mutation' });
    await rendered.user.click(screen.getByRole('button', { name: 'run mutation' }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(1));
    const request = beginManagementSessionRequest(rendered.queryClient, 'admin');
    noteManagementSessionSuccess(
      rendered.queryClient,
      'admin',
      { admin: { username: 'other-admin' } },
      request,
    );
    release();
    await expect(screen.findByText(/management session changed/i)).resolves.toBeVisible();
    expect(fetchMock.mock.calls).toHaveLength(1);
    expect(rendered.queryClient.getQueryData(charityManagementKeys.capability('admin'))).not.toBe(
      true,
    );
  });

  test('evicts every user-station projection on a same-level account switch', async () => {
    const rendered = await renderWithProviders(<span>session fixture</span>, {
      station: 'user',
      role: 'level5',
    });
    const client = rendered.queryClient;
    const firstGeneration = beginManagementSessionRequest(client, 'steward');
    expect(
      noteManagementSessionSuccess(
        client,
        'steward',
        {
          user: { id: '1', username: 'account-a', effective_level: 6 },
        },
        firstGeneration,
      ),
    ).toBe(true);
    client.setQueryData(userKeys.session, { user: { id: '1', username: 'account-a' } });
    client.setQueryData(userKeys.endpoints, [{ id: 'endpoint-a' }]);
    client.setQueryData(userKeys.endpointKeysRoot, [{ id: 'key-a' }]);
    client.setQueryData(userKeys.models, [{ id: 'model-a' }]);
    client.setQueryData(userKeys.logsRoot, [{ id: 'log-a' }]);
    client.setQueryData(userKeys.callerKey, { id: 'caller-a' });
    const accountQueries = [
      charityCatalogKeys.page('1', { ...DEFAULT_CHARITY_CATALOG_FILTERS, page: '1', pageSize: 20 }),
      economyKeys.donation('1', '3'),
      [...economyKeys.uses('1'), '3', 'owner', ['4']],
      [...economyKeys.uses('1'), '3', 'steward', ['4']],
      [...economyKeys.grants('1'), '7', '9'],
      charityKeys.models('steward', '', '', null),
      ['risk', 'steward', '1:6:0', 'config'],
      ['steward', 'global-pressure', '1'],
    ];
    for (const key of accountQueries) client.setQueryData(key, { label: 'account-a' });

    const secondGeneration = beginManagementSessionRequest(client, 'steward');
    expect(
      noteManagementSessionSuccess(
        client,
        'steward',
        {
          user: { id: '2', username: 'account-b', effective_level: 6 },
        },
        secondGeneration,
      ),
    ).toBe(true);
    expect(client.getQueryData(userKeys.session)).toBeNull();
    for (const key of [
      userKeys.endpoints,
      userKeys.endpointKeysRoot,
      userKeys.models,
      userKeys.logsRoot,
      userKeys.callerKey,
      ...accountQueries,
    ]) {
      expect(client.getQueryData(key)).toBeUndefined();
    }
    expect(client.getQueryData(charityManagementKeys.capability('steward'))).toBe(false);
  });

  test('purges mutation results and remounts route-local state on an account switch', async () => {
    const otherSession = {
      user: { ...session.user, id: '2', username: 'account-b' },
    };
    installJsonFetchFixtures([
      { method: 'GET', path: '/api/session', body: session },
      {
        method: 'GET',
        path: '/api/config?view=site',
        body: {
          site_name: 'NonbiriAPI',
          site_logo_url: '',
          charity_donation_notice_zh: '',
          charity_donation_notice_en: '',
          legal_authoritative_locale: '',
          maintenance_mode: false,
          registration_open: true,
          artwork_r18_disabled: true,
          announcement_epoch: 'b1e_AAAAAAAAAAAAAAAAAAAAAA',
        },
      },
    ]);
    const rendered = await renderWithProviders(
      <Routes>
        <Route element={<UserLayout />}>
          <Route index element={<StationMutationProbe />} />
        </Route>
      </Routes>,
      { station: 'user', role: 'user' },
    );
    await screen.findByText('fixture-user');
    await rendered.user.click(screen.getByRole('button', { name: 'run station mutation' }));
    await waitFor(() =>
      expect(screen.getByTestId('station-mutation-state')).toHaveTextContent(
        'account-a-mutation-result',
      ),
    );
    expect(
      rendered.queryClient
        .getMutationCache()
        .getAll()
        .some((mutation) =>
          JSON.stringify(mutation.state.data).includes('account-a-mutation-result'),
        ),
    ).toBe(true);

    const generation = beginManagementSessionRequest(rendered.queryClient, 'steward');
    expect(
      noteManagementSessionSuccess(rendered.queryClient, 'steward', otherSession, generation),
    ).toBe(true);
    rendered.queryClient.setQueryData(userKeys.session, otherSession);

    await screen.findByText('account-b');
    await waitFor(() =>
      expect(screen.getByTestId('station-mutation-state')).toHaveTextContent('idle'),
    );
    expect(rendered.queryClient.getMutationCache().getAll()).toHaveLength(0);
  });

  test('turns an old subject 401 into a session-change result without closing the new account', async () => {
    let release!: () => void;
    const responseGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const rendered = await renderWithProviders(
      <ManagementSessionGate frame="steward">
        <span data-testid="session-gate-ready">ready</span>
      </ManagementSessionGate>,
      { station: 'user', role: 'level5' },
    );
    await screen.findByTestId('session-gate-ready');
    const oldWrite = stationSessionWrite(rendered.queryClient, 'steward', async () => {
      await responseGate;
      throw new ApiError('unauthorized', 'old account rejected', 401);
    });
    const otherSession = {
      user: { ...session.user, id: '2', username: 'account-b', effective_level: 6 },
    };
    const generation = beginManagementSessionRequest(rendered.queryClient, 'steward');
    expect(
      noteManagementSessionSuccess(rendered.queryClient, 'steward', otherSession, generation),
    ).toBe(true);
    rendered.queryClient.setQueryData(userKeys.session, otherSession);
    release();

    await expect(oldWrite).rejects.toSatisfy(isStationSessionChanged);
    expect(rendered.queryClient.getQueryData(userKeys.session)).toEqual(otherSession);
    expect(rendered.queryClient.getQueryData(charityManagementKeys.capability('steward'))).toBe(
      false,
    );
  });

  test('failed user logout clears the station before showing the server error', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const requestURL = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (requestURL.pathname === '/api/session') return jsonResponse(session);
      if (requestURL.pathname === '/api/config' && requestURL.search === '?view=site')
        return jsonResponse({
          site_name: 'NonbiriAPI',
          site_logo_url: '',
          charity_donation_notice_zh: '',
          charity_donation_notice_en: '',
          legal_authoritative_locale: '',
          maintenance_mode: false,
          registration_open: true,
          artwork_r18_disabled: true,
          announcement_epoch: 'b1e_AAAAAAAAAAAAAAAAAAAAAA',
        });
      if (requestURL.pathname === '/api/auth/logout' && init?.method === 'POST') {
        return jsonResponse({ error: { code: 'logout_failed', message: 'logout refused' } }, 401);
      }
      throw new Error(
        `Unexpected fixture request: ${init?.method ?? 'GET'} ${requestURL.pathname}`,
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<UserLayout />, { station: 'user', role: 'user' });
    await screen.findByText('fixture-user');
    rendered.queryClient.setQueryData(userKeys.models, [model]);
    await rendered.user.click(
      screen.getByRole('button', { name: 'Account actions · fixture-user' }),
    );
    await rendered.user.click(screen.getByRole('button', { name: 'Sign out' }));
    await expect(screen.findByText('logout refused')).resolves.toBeVisible();
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeVisible();
    expect(rendered.queryClient.getQueryData(userKeys.models)).toBeUndefined();
    expect(rendered.queryClient.getQueryData(userKeys.session)).toBeNull();
    expect(
      fetchMock.mock.calls.filter((call) => {
        const requestURL = new URL(String(call[0]), window.location.origin);
        return requestURL.pathname === '/api/session';
      }),
    ).toHaveLength(1);
  });

  test('closes steward management when the current user session fails', async () => {
    const levelSix = { ...session, user: { ...session.user, effective_level: 6 } };
    let healthy = true;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestURL = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (requestURL.pathname === '/api/session') {
        return healthy
          ? jsonResponse(levelSix)
          : jsonResponse({ error: { code: 'unauthorized', message: 'session expired' } }, 401);
      }
      throw new Error(`Unexpected fixture request: ${requestURL.pathname}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(
      <>
        <UserSessionProbe />
        <ManagementCapabilityProbe frame="steward" />
      </>,
      { station: 'user', role: 'level5' },
    );
    await screen.findByText('fixture-user');
    await waitFor(() =>
      expect(screen.getByTestId('steward-capability-state')).toHaveTextContent('ready'),
    );
    rendered.queryClient.setQueryData(charityKeys.models('steward', '', '', null), [managedModel]);
    healthy = false;
    await rendered.queryClient.refetchQueries({
      queryKey: userKeys.session,
      exact: true,
      type: 'all',
    });
    await waitFor(() =>
      expect(screen.getByTestId('user-session-state')).toHaveTextContent('error'),
    );
    expect(screen.getByTestId('steward-capability-state')).toHaveTextContent('closed');
    expect(
      rendered.queryClient.getQueryData(charityKeys.models('steward', '', '', null)),
    ).toBeUndefined();
  });

  test('closes administrator management when the current admin session is invalid', async () => {
    const adminSession = { admin: { username: 'fixture-admin' } };
    let healthy = true;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestURL = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (requestURL.pathname === '/admin/api/session') {
        return healthy
          ? jsonResponse(adminSession)
          : jsonResponse({ error: { code: 'invalid_response', message: 'session invalid' } }, 200);
      }
      throw new Error(`Unexpected fixture request: ${requestURL.pathname}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(
      <>
        <AdminSessionProbe />
        <ManagementCapabilityProbe frame="admin" />
      </>,
      { station: 'admin', role: 'admin' },
    );
    await screen.findByText('fixture-admin');
    await waitFor(() =>
      expect(screen.getByTestId('admin-capability-state')).toHaveTextContent('ready'),
    );
    rendered.queryClient.setQueryData(charityKeys.models('admin', '', '', null), [managedModel]);
    healthy = false;
    await rendered.queryClient.refetchQueries({
      queryKey: ['admin', 'session'],
      exact: true,
      type: 'all',
    });
    await waitFor(() =>
      expect(screen.getByTestId('admin-session-state')).toHaveTextContent('error'),
    );
    expect(screen.getByTestId('admin-capability-state')).toHaveTextContent('closed');
    expect(
      rendered.queryClient.getQueryData(charityKeys.models('admin', '', '', null)),
    ).toBeUndefined();
  });

  test('ignores a stale session failure after a newer administrator identity succeeds', async () => {
    const rendered = await renderWithProviders(<span>session fixture</span>, {
      station: 'admin',
      role: 'admin',
    });
    const client = rendered.queryClient;
    const staleGeneration = beginManagementSessionRequest(client, 'admin');
    const freshGeneration = beginManagementSessionRequest(client, 'admin');
    expect(
      noteManagementSessionSuccess(
        client,
        'admin',
        { admin: { username: 'new-admin' } },
        freshGeneration,
      ),
    ).toBe(true);
    client.setQueryData(charityManagementKeys.capability('admin'), false);
    client.setQueryData(charityKeys.models('admin', '', '', null), [managedModel]);
    expect(failManagementSessionRequest(client, 'admin', staleGeneration)).toBe(false);
    expect(client.getQueryData(charityManagementKeys.capability('admin'))).toBe(false);
    expect(client.getQueryData(charityKeys.models('admin', '', '', null))).toEqual([managedModel]);
  });

  test('keeps explicit logout closed until a new authoritative steward session succeeds', async () => {
    const rendered = await renderWithProviders(<span>session fixture</span>, {
      station: 'user',
      role: 'level5',
    });
    const client = rendered.queryClient;
    const initialGeneration = beginManagementSessionRequest(client, 'steward');
    expect(
      noteManagementSessionSuccess(
        client,
        'steward',
        {
          user: { ...session.user, effective_level: 6 },
        },
        initialGeneration,
      ),
    ).toBe(true);
    client.setQueryData(charityManagementKeys.capability('steward'), false);
    client.setQueryData(charityKeys.models('steward', '', '', null), [managedModel]);
    const staleGeneration = beginManagementSessionRequest(client, 'steward');
    clearManagementSession(client, 'steward');
    expect(client.getQueryData(charityManagementKeys.capability('steward'))).toBe(true);
    expect(client.getQueryData(charityKeys.models('steward', '', '', null))).toBeUndefined();
    expect(
      noteManagementSessionSuccess(
        client,
        'steward',
        {
          user: { ...session.user, effective_level: 6 },
        },
        staleGeneration,
      ),
    ).toBe(false);
    expect(client.getQueryData(charityManagementKeys.capability('steward'))).toBe(true);
    const freshGeneration = beginManagementSessionRequest(client, 'steward');
    expect(
      noteManagementSessionSuccess(
        client,
        'steward',
        {
          user: { ...session.user, effective_level: 6 },
        },
        freshGeneration,
      ),
    ).toBe(true);
    expect(client.getQueryData(charityManagementKeys.capability('steward'))).toBe(false);
  });

  test.each([21, 22])(
    'keeps known rows after a 204 key deletion from %i results while the page refills',
    async (total) => {
      const others = Array.from({ length: total - 1 }, (_, index) => ({
        ...coreEndpointKey,
        id: String(10 + index),
        note: 'kept ' + index,
        display_tail: String(index).padStart(4, '0'),
      }));
      let reread: 'fail' | 'ok' | 'forbidden' = 'fail';
      let deleted = false;
      let holdPriorRead = false;
      let releasePrior!: () => void;
      const priorRead = new Promise<void>((resolve) => {
        releasePrior = resolve;
      });
      let releaseRefresh!: () => void;
      const refresh = new Promise<void>((resolve) => {
        releaseRefresh = resolve;
      });
      let refreshStarted = false;
      const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const path = requestPath(input);
        const method = (
          init?.method ?? (input instanceof Request ? input.method : 'GET')
        ).toUpperCase();
        if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
        if (method === 'GET' && path === '/api/endpoints/1') {
          return jsonResponse({
            ...coreEndpoint,
            revision: deleted ? '2' : '1',
            key_count: String(deleted ? total - 1 : total),
          });
        }
        if (method === 'GET' && path === '/api/endpoints/1/keys?page=1&page_size=20') {
          if (deleted) {
            refreshStarted = true;
            await refresh;
            if (reread === 'forbidden')
              return jsonResponse({ error: { code: 'forbidden', message: 'Access denied.' } }, 403);
            if (reread === 'fail')
              throw new TypeError('Endpoint key list temporarily unavailable.');
            return jsonResponse({
              ...coreNumberedPage(others.slice(0, 20)),
              pagination: {
                page: '1',
                page_size: 20,
                total_items: String(total - 1),
                total_pages: total === 21 ? '1' : '2',
              },
            });
          }
          if (holdPriorRead) await priorRead;
          return jsonResponse({
            ...coreNumberedPage([coreEndpointKey, ...others.slice(0, 19)]),
            pagination: { page: '1', page_size: 20, total_items: String(total), total_pages: '2' },
          });
        }
        if (method === 'GET' && path === '/api/models?page=1&page_size=20')
          return jsonResponse(coreNumberedPage([]));
        if (
          method === 'GET' &&
          /^\/api\/endpoints\/1\/keys\/2\/models\?page=1&page_size=20&source=(automatic|manual)$/.test(
            path,
          )
        )
          return jsonResponse(coreNumberedCatalog(coreCatalogUnknown));
        if (method === 'DELETE' && path === '/api/endpoints/1/keys/2') {
          deleted = true;
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected fixture request: ${method} ${path}`);
      });
      vi.stubGlobal('fetch', fetchMock);
      const rendered = await renderWithProviders(endpointRouteTree(), {
        station: 'user',
        role: 'user',
        route: '/endpoints/1',
      });
      await screen.findByText('sk-a…tail');
      const endpointList = [...coreKeys.endpointsRoot('1'), 'filters', '', 'page', '1', 20];
      const keyPage = [...coreKeys.endpointKeysRoot('1', '1'), 'filters', '', 'page', '1', 20];
      const foreignPage = [...coreKeys.endpointKeysRoot('7', '1'), 'filters', '', 'page', '1', 20];
      rendered.queryClient.setQueryData(endpointList, coreNumberedPage([coreEndpoint]));
      rendered.queryClient.setQueryData(foreignPage, coreNumberedPage([coreEndpointKey]));
      expect(rendered.queryClient.getQueryState(endpointList)?.isInvalidated).toBe(false);
      holdPriorRead = true;
      const stale = rendered.queryClient.refetchQueries({ queryKey: keyPage, exact: true });
      await rendered.user.click(screen.getByRole('button', { name: 'More actions · key note' }));
      await rendered.user.click(
        await screen.findByRole('menuitem', { name: 'Remove key from endpoint…' }),
      );
      const dialog = screen.getByRole('alertdialog');
      await rendered.user.click(
        within(dialog).getByRole('button', { name: 'Remove key from endpoint' }),
      );
      await waitFor(() => expect(screen.queryByText('sk-a…tail')).toBeNull());
      expect(lastBody(fetchMock, 'DELETE', '/api/endpoints/1/keys/2')).toEqual({
        expected_revision: '1',
      });
      expect(
        new Headers(
          (
            fetchMock.mock.calls.find(
              (call) =>
                requestPath(call[0] as string) === '/api/endpoints/1/keys/2' &&
                (call[1] as RequestInit | undefined)?.method === 'DELETE',
            )?.[1] as RequestInit | undefined
          )?.headers,
        ).get('Idempotency-Key'),
      ).toMatch(/^[A-Za-z0-9_-]{22,128}$/);
      expect(screen.getAllByRole('button', { name: /^More actions · kept/ })).toHaveLength(19);
      expect(screen.getByRole('button', { name: 'More actions · kept 18' })).toBeEnabled();
      expect(rendered.queryClient.getQueryData(keyPage)).toMatchObject({
        data: others.slice(0, 19).map(({ id }) => ({ id })),
        pagination: { total_items: String(total - 1), total_pages: total === 21 ? '1' : '2' },
      });
      expect(rendered.queryClient.getQueryData(foreignPage)).toEqual(
        coreNumberedPage([coreEndpointKey]),
      );
      expect(rendered.queryClient.getQueryState(endpointList)?.isInvalidated).toBe(true);
      await waitFor(() => expect(refreshStarted).toBe(true));
      const pager = screen.getByRole('navigation', { name: 'Pagination' });
      if (total === 21) expect(within(pager).queryByRole('button', { name: 'Next' })).toBeNull();
      else expect(within(pager).getByRole('button', { name: 'Next' })).toBeEnabled();
      await rendered.user.click(screen.getByRole('button', { name: 'More actions · kept 18' }));
      expect(
        await screen.findByRole('menuitem', { name: 'Remove key from endpoint…' }),
      ).toBeVisible();
      await rendered.user.keyboard('{Escape}');
      releasePrior();
      await stale;
      releaseRefresh();
      await waitFor(() =>
        expect(rendered.queryClient.getQueryState(keyPage)?.status).toBe('error'),
      );
      expect(screen.queryByText('sk-a…tail')).toBeNull();
      expect(screen.getAllByRole('button', { name: /^More actions · kept/ })).toHaveLength(19);
      expect(screen.getByRole('button', { name: 'More actions · kept 18' })).toBeEnabled();
      reread = 'ok';
      await act(() => rendered.queryClient.refetchQueries({ queryKey: keyPage, exact: true }));
      expect(await screen.findByRole('button', { name: 'More actions · kept 19' })).toBeEnabled();
      expect(screen.getAllByRole('button', { name: /^More actions · kept/ })).toHaveLength(20);
      reread = 'forbidden';
      await act(() => rendered.queryClient.refetchQueries({ queryKey: keyPage, exact: true }));
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'More actions · kept 0' })).toBeNull(),
      );
    },
  );

  test.each(['rejected', 'unknown', 'confirmed absent'] as const)(
    'preserves key deletion evidence when the DELETE is %s',
    async (outcome) => {
      let deletes = 0;
      let detailReads = 0;
      const list = coreNumberedPage([coreEndpointKey]);
      const fallback = installJsonFetchFixtures([
        { method: 'GET', path: '/api/session', body: coreSession },
        { method: 'GET', path: '/api/endpoints/1', body: coreEndpoint },
        { method: 'GET', path: '/api/endpoints/1/keys?page=1&page_size=20', body: list },
        { method: 'GET', path: '/api/models?page=1&page_size=20', body: coreNumberedPage([]) },
      ]);
      vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
        const path = requestPath(input);
        if (path === '/api/endpoints/1/keys/2' && init?.method === 'DELETE') {
          deletes++;
          if (outcome === 'rejected')
            return jsonResponse(
              { error: { code: 'invalid_request', message: 'Delete rejected.' } },
              400,
            );
          throw new TypeError('Delete response lost.');
        }
        if (path === '/api/endpoints/1/keys/2') {
          detailReads++;
          if (outcome === 'confirmed absent')
            return jsonResponse({ error: { code: 'not_found', message: 'Key removed.' } }, 404);
          throw new TypeError('Key state unavailable.');
        }
        if (
          outcome === 'confirmed absent' &&
          deletes &&
          path === '/api/endpoints/1/keys?page=1&page_size=20'
        )
          throw new TypeError('List temporarily unavailable.');
        if (/^\/api\/endpoints\/1\/keys\/2\/models\?/.test(path))
          return jsonResponse(coreNumberedCatalog(coreCatalogUnknown));
        return fallback(input, init);
      });
      const view = await renderWithProviders(endpointRouteTree(), {
        station: 'user',
        role: 'user',
        route: '/endpoints/1',
      });
      await view.user.click(await screen.findByRole('button', { name: 'More actions · key note' }));
      await view.user.click(
        await screen.findByRole('menuitem', { name: 'Remove key from endpoint…' }),
      );
      await view.user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Remove key from endpoint',
        }),
      );
      if (outcome === 'confirmed absent') {
        await waitFor(() => expect(screen.queryByText('sk-a…tail')).toBeNull());
      } else {
        await waitFor(() => expect(deletes).toBe(1));
        if (outcome === 'unknown') await waitFor(() => expect(detailReads).toBe(1));
        expect(screen.getByText('sk-a…tail')).toBeVisible();
      }
      expect(deletes).toBe(1);
      expect(detailReads).toBe(outcome === 'rejected' ? 0 : 1);
    },
  );

  test('invalidates the H1 endpoint list after an authoritative endpoint deletion', async () => {
    let deleted = false;
    let listReads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/endpoints/1') return jsonResponse(coreEndpoint);
      if (method === 'GET' && path === '/api/endpoints/1?view=deletion')
        return jsonResponse(coreEndpointReview);
      if (method === 'GET' && path === '/api/endpoints/1/keys?page=1&page_size=20') {
        return jsonResponse(coreNumberedPage([]));
      }
      if (method === 'GET' && path === '/api/connections?page=1&page_size=20') {
        listReads += 1;
        return jsonResponse(coreNumberedPage(deleted ? [] : [coreEndpoint]));
      }
      if (method === 'DELETE' && path === '/api/endpoints/1') {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(endpointRouteTree(), {
      station: 'user',
      role: 'user',
      route: '/endpoints/1',
    });
    rendered.queryClient.setQueryDefaults([...coreKeys.account('1'), 'connections'], {
      staleTime: Infinity,
    });
    rendered.queryClient.setQueryData(
      [...coreKeys.account('1'), 'connections', 'all', 'connections', '', '', '1', 20],
      coreNumberedPage([]),
    );

    await screen.findByRole('heading', { name: 'primary' });
    await rendered.user.click(screen.getByRole('button', { name: 'Delete endpoint' }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete endpoint' }),
      ).toBeEnabled(),
    );
    await rendered.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete endpoint' }),
    );

    await waitFor(() => {
      expect(listReads).toBe(1);
      expect(screen.getByText('No services yet')).toBeVisible();
    });
    expect(lastBody(fetchMock, 'DELETE', '/api/endpoints/1')).toEqual({
      expected_revision: '1',
      expected_scope: coreEndpointReview.scope,
    });
  });

  test('keeps endpoint deletion reconciliation reachable until a later 404 refreshes the list', async () => {
    let detailReads = 0;
    let deleteCalls = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/endpoints/1') return jsonResponse(coreEndpoint);
      if (method === 'GET' && path === '/api/endpoints/1?view=deletion') {
        detailReads += 1;
        if (detailReads === 1) return jsonResponse(coreEndpointReview);
        if (detailReads === 2) {
          return jsonResponse(
            { error: { code: 'internal', message: 'authority unavailable' } },
            503,
          );
        }
        return jsonResponse({ error: { code: 'not_found', message: 'already deleted' } }, 404);
      }
      if (method === 'GET' && path === '/api/endpoints/1/keys?page=1&page_size=20') {
        return jsonResponse(coreNumberedPage([]));
      }
      if (method === 'GET' && path === '/api/connections?page=1&page_size=20') {
        return jsonResponse(coreNumberedPage(detailReads >= 3 ? [] : [coreEndpoint]));
      }
      if (method === 'DELETE' && path === '/api/endpoints/1') {
        deleteCalls += 1;
        throw new TypeError('connection reset before authority was readable');
      }
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(endpointRouteTree(), {
      station: 'user',
      role: 'user',
      route: '/endpoints/1',
    });
    rendered.queryClient.setQueryDefaults([...coreKeys.account('1'), 'connections'], {
      staleTime: Infinity,
    });
    rendered.queryClient.setQueryData(
      [...coreKeys.account('1'), 'connections', 'all', 'connections', '', '', '1', 20],
      coreNumberedPage([]),
    );

    await screen.findByRole('heading', { name: 'primary' });
    await rendered.user.click(screen.getByRole('button', { name: 'Delete endpoint' }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete endpoint' }),
      ).toBeEnabled(),
    );
    await rendered.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete endpoint' }),
    );

    expect(
      await within(screen.getByRole('alertdialog')).findByText(/Could not confirm the result/),
    ).toBeVisible();
    expect(screen.getAllByText(/Could not confirm the result/)).toHaveLength(1);
    await rendered.user.click(screen.getByRole('button', { name: 'Cancel' }));
    await rendered.user.click(
      within(screen.getByText(/Could not confirm the result/).closest('[role="alert"]')!).getByRole(
        'button',
        { name: 'Check again' },
      ),
    );

    await waitFor(() => expect(screen.getByText('No services yet')).toBeVisible());
    expect(deleteCalls).toBe(1);
    expect(detailReads).toBeGreaterThanOrEqual(3);
  });

  test('treats a 204 model deletion as authoritative and returns to the model list', async () => {
    let deleted = false;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/models?page=1&page_size=20')
        return jsonResponse(coreNumberedPage(deleted ? [] : [coreModel]));
      if (method === 'GET' && path === '/api/models/3') return jsonResponse(coreModel);
      if (method === 'GET' && path === '/api/models/3/bindings') {
        return jsonResponse({
          bindings: [coreBinding('10', 'gpt-a', 0), coreBinding('11', 'gpt-b', 1)],
          binding_revision: '2',
        });
      }
      if (method === 'GET' && path === '/api/endpoints?page=1&page_size=20')
        return jsonResponse(coreNumberedPage([]));
      if (method === 'DELETE' && path === '/api/models/3') {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      if (method === 'GET' && path.startsWith('/api/models/3/binding-candidates?'))
        return jsonResponse({
          ...coreNumberedPage([]),
          pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
        });
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<ModelsPage />, { station: 'user', role: 'user' });
    await screen.findByRole('heading', { name: 'My models' });
    await rendered.user.click(await screen.findByRole('button', { name: 'provider/model' }));
    await rendered.user.click(await screen.findByRole('button', { name: 'More model actions' }));
    await rendered.user.click(await screen.findByRole('menuitem', { name: 'Delete model' }));
    const dialog = screen.getByRole('alertdialog');
    await rendered.user.click(within(dialog).getByRole('button', { name: 'Delete model' }));
    await screen.findByText('No models');
    expect(lastBody(fetchMock, 'DELETE', '/api/models/3')).toEqual({
      expected_revision: '1',
      expected_binding_revision: '2',
    });
  });

  test('invalidates the model list when a lost delete response reconciles directly to 404', async () => {
    let detailReads = 0;
    let deleteCalls = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = requestPath(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
      if (method === 'GET' && path === '/api/models?page=1&page_size=20') {
        return jsonResponse(coreNumberedPage(detailReads >= 2 ? [] : [coreModel]));
      }
      if (method === 'GET' && path === '/api/models/3') {
        detailReads += 1;
        return detailReads === 1
          ? jsonResponse(coreModel)
          : jsonResponse({ error: { code: 'not_found', message: 'already deleted' } }, 404);
      }
      if (method === 'GET' && path === '/api/models/3/bindings') {
        return jsonResponse({ bindings: [], binding_revision: '2' });
      }
      if (method === 'GET' && path === '/api/endpoints?page=1&page_size=20') {
        return jsonResponse(coreNumberedPage([]));
      }
      if (method === 'DELETE' && path === '/api/models/3') {
        deleteCalls += 1;
        throw new TypeError('connection reset after commit');
      }
      if (method === 'GET' && path.startsWith('/api/models/3/binding-candidates?'))
        return jsonResponse({
          ...coreNumberedPage([]),
          pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
        });
      throw new Error(`Unexpected fixture request: ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(<ModelsPage />, { station: 'user', role: 'user' });
    rendered.queryClient.setQueryDefaults(coreKeys.modelsRoot('1'), { staleTime: Infinity });
    await screen.findByRole('heading', { name: 'My models' });
    await rendered.user.click(await screen.findByRole('button', { name: 'provider/model' }));
    await rendered.user.click(await screen.findByRole('button', { name: 'More model actions' }));
    await rendered.user.click(await screen.findByRole('menuitem', { name: 'Delete model' }));
    await rendered.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Delete model',
      }),
    );

    expect(await screen.findByText('No models')).toBeVisible();
    expect(deleteCalls).toBe(1);
    expect(detailReads).toBe(2);
  });

  test.each([
    'deleted',
    'read failed',
    'renamed',
    'reread changed',
    'sources changed',
    'list changed',
    'retry',
  ] as const)(
    'checks the most recent result before repeating a model deletion (%s)',
    async (result) => {
      let detailReads = 0;
      let deleteCalls = 0;
      const sent: { revision: string; bindings: string; key: string | null }[] = [];
      const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const path = requestPath(input);
        const method = (
          init?.method ?? (input instanceof Request ? input.method : 'GET')
        ).toUpperCase();
        if (method === 'GET' && path === '/api/session') return jsonResponse(coreSession);
        if (method === 'GET' && path === '/api/models?page=1&page_size=20') {
          return jsonResponse(
            coreNumberedPage(
              (result === 'deleted' && detailReads >= 3) ||
                (result === 'retry' && deleteCalls === 2)
                ? []
                : [coreModel],
            ),
          );
        }
        if (method === 'GET' && path === '/api/models/3') {
          detailReads += 1;
          if (
            detailReads === 1 ||
            (result === 'read failed' && detailReads === 2) ||
            result === 'retry'
          )
            return jsonResponse(coreModel);
          if (result === 'sources changed')
            return jsonResponse({ ...coreModel, binding_revision: '3', binding_count: '0' });
          if (result === 'reread changed')
            return jsonResponse({
              ...coreModel,
              model: 'new',
              full_name: 'provider/new',
              revision: '2',
            });
          if (detailReads === 2 || result === 'read failed') {
            return jsonResponse(
              { error: { code: 'internal', message: 'authority unavailable' } },
              503,
            );
          }
          return jsonResponse({ error: { code: 'not_found', message: 'already deleted' } }, 404);
        }
        if (method === 'GET' && path === '/api/models/3/bindings') {
          return jsonResponse({
            bindings: [],
            binding_revision: result === 'sources changed' && deleteCalls ? '3' : '2',
          });
        }
        if (method === 'GET' && path === '/api/endpoints?page=1&page_size=20') {
          return jsonResponse(coreNumberedPage([]));
        }
        if (method === 'DELETE' && path === '/api/models/3') {
          deleteCalls += 1;
          sent.push({
            revision: JSON.parse(String(init?.body)).expected_revision,
            bindings: JSON.parse(String(init?.body)).expected_binding_revision,
            key: new Headers(init?.headers).get('Idempotency-Key'),
          });
          if (result === 'retry' && deleteCalls === 2) return new Response(null, { status: 204 });
          throw new TypeError('connection reset before authority was readable');
        }
        if (method === 'GET' && path.startsWith('/api/models/3/binding-candidates?'))
          return jsonResponse({
            ...coreNumberedPage([]),
            pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
          });
        throw new Error(`Unexpected fixture request: ${method} ${path}`);
      });
      vi.stubGlobal('fetch', fetchMock);
      const rendered = await renderWithProviders(<ModelsPage />, { station: 'user', role: 'user' });
      rendered.queryClient.setQueryDefaults(coreKeys.modelsRoot('1'), { staleTime: Infinity });
      await screen.findByRole('heading', { name: 'My models' });
      await rendered.user.click(await screen.findByRole('button', { name: 'provider/model' }));
      await rendered.user.click(await screen.findByRole('button', { name: 'More model actions' }));
      await rendered.user.click(await screen.findByRole('menuitem', { name: 'Delete model' }));
      const review = within(screen.getByRole('alertdialog'));
      expect(screen.getByRole('alertdialog')).toHaveTextContent('provider/model');
      expect(screen.getByRole('alertdialog')).toHaveTextContent('Linked sources to remove (2)');
      if (result === 'list changed') {
        act(() => {
          rendered.queryClient.setQueryData(coreKeys.bindings('1', '3'), {
            bindings: [],
            binding_revision: '3',
          });
        });
        await waitFor(() =>
          expect(review.getByRole('button', { name: 'Delete model' })).toBeDisabled(),
        );
        expect(review.getByText(/This item changed/)).toBeVisible();
        expect(deleteCalls).toBe(0);
        return;
      }
      if (result === 'renamed') {
        act(() => {
          rendered.queryClient.setQueryData(coreKeys.model('1', '3'), {
            ...coreModel,
            revision: '2',
            model: 'new',
            full_name: 'provider/new',
          });
        });
        await waitFor(() =>
          expect(review.getByRole('button', { name: 'Delete model' })).toBeDisabled(),
        );
        expect(review.getByText(/This item changed/)).toBeVisible();
        expect(screen.getByRole('alertdialog')).toHaveTextContent('provider/model');
        expect(deleteCalls).toBe(0);
        await rendered.user.click(review.getByRole('button', { name: 'Cancel' }));
        await rendered.user.click(
          await screen.findByRole('button', { name: 'More model actions' }),
        );
        await rendered.user.click(await screen.findByRole('menuitem', { name: 'Delete model' }));
        expect(screen.getByRole('alertdialog')).toHaveTextContent('provider/new');
        expect(
          within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete model' }),
        ).toBeEnabled();
        return;
      }
      await rendered.user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Delete model',
        }),
      );

      if (result === 'reread changed' || result === 'sources changed') {
        await review.findByText(/This item changed/);
        expect(review.getByRole('button', { name: 'Retry the original action' })).toBeDisabled();
        await waitFor(() => expect(review.getByRole('button', { name: 'Cancel' })).toBeEnabled());
        await rendered.user.click(review.getByRole('button', { name: 'Cancel' }));
        await screen.findByRole('heading', {
          name: result === 'sources changed' ? 'provider/model' : 'provider/new',
        });
        expect(deleteCalls).toBe(1);
        expect(screen.queryByRole('button', { name: 'Retry the original action' })).toBeNull();
        return;
      }
      expect(await review.findByText(/Could not confirm the result/)).toBeVisible();
      const readOnly = review.getByRole('button', { name: 'Check again' });
      await waitFor(() => expect(readOnly).toBeEnabled());
      expect(screen.getAllByText(/Could not confirm the result/)).toHaveLength(1);
      if (result === 'retry') {
        await rendered.user.click(readOnly);
        await waitFor(() => expect(readOnly).toBeEnabled());
        expect(detailReads).toBe(3);
        await rendered.user.click(review.getByRole('button', { name: 'Cancel' }));
        await rendered.user.click(screen.getByRole('button', { name: 'Delete model' }));
        expect(deleteCalls).toBe(1);
        await rendered.user.click(
          within(screen.getByRole('alertdialog')).getByRole('button', {
            name: 'Retry the original action',
          }),
        );
        await screen.findByText('No models');
        expect(detailReads).toBe(4);
        expect(sent[0]?.key).toBeTruthy();
        expect(sent).toEqual([{ revision: '1', bindings: '2', key: sent[0]?.key }, sent[0]]);
        return;
      }
      if (result === 'read failed') {
        const dialog = within(screen.getByRole('alertdialog'));
        const retry = dialog.getByRole('button', { name: 'Retry the original action' });
        await waitFor(() => expect(retry).toBeEnabled());
        expect(deleteCalls).toBe(1);
        expect(detailReads).toBe(2);
        await rendered.user.click(retry);
        await waitFor(() => expect(detailReads).toBeGreaterThanOrEqual(3));
        await waitFor(() => expect(retry).toBeEnabled());
        expect(dialog.getByText(/Nothing was resubmitted/)).toBeVisible();
        expect(deleteCalls).toBe(1);
        return;
      }
      await rendered.user.click(screen.getByRole('button', { name: 'Cancel' }));
      await rendered.user.click(
        within(
          screen.getByText(/Could not confirm the result/).closest('[role="alert"]')!,
        ).getByRole('button', { name: 'Check again' }),
      );

      expect(await screen.findByText('No models')).toBeVisible();
      expect(deleteCalls).toBe(1);
      expect(detailReads).toBe(3);
    },
  );
});
