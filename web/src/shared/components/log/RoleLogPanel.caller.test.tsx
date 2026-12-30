import { renderHistoricalLogs as renderWithProviders } from '../../../../test/unit/logSupport';
import { installNativeDialog } from '../../../../test/unit/nativeDialog';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installJsonFetchFixtures, type JsonFetchFixture } from '../../../../test/unit/support';
import { RoleLogPanel } from './RoleLogPanel';

installNativeDialog();

const usage = {
  uncached_input_tokens: '0',
  cache_write_input_tokens: '0',
  cache_read_input_tokens: '0',
  output_tokens: '1',
  total_tokens: '1',
  usage_unknown: false,
  charge: '0',
};
const requestID = `req_${'A'.repeat(21)}Q`;

const stewardRow = (caller_identity: unknown) => ({
  id: requestID,
  route_kind: 'charity_chat_completions',
  phase: 'handler' as const,
  rejection_stage: null,
  rejection_reason: null,
  request_method: null,
  request_path: null,
  caller_result_class: 'success',
  caller_status: 200,
  caller_error_code: null,
  started_at: 1,
  completed_at: 2,
  usage,
  usage_total_mismatch: false,
  user_id: '7',
  caller_identity,
  attempt_count: '1',
});

function installFixtures(
  role: 'admin' | 'steward' | 'user',
  row: Record<string, unknown>,
  detail?: unknown,
) {
  const prefix = role === 'admin' ? '/admin/api' : '/api';
  const logPath =
    role === 'admin' ? '/admin/api/logs' : role === 'user' ? '/api/logs' : '/api/steward/logs';
  const pageBody = {
    data: [row],
    next_cursor: null,
    pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
  };
  const fixtures: JsonFetchFixture[] = [
    {
      method: 'GET',
      path: `${prefix}/time-zones`,
      body: { version: 'go1.26.6-zoneinfo', zones: ['UTC'] },
    },
    {
      method: 'GET',
      path: `${logPath}?page=1&page_size=20`,
      body: pageBody,
    },
  ];
  {
    detail ??= { request: row, attempts: { data: [], next_cursor: null } };
    fixtures.push({
      method: 'GET',
      path: `${logPath}/${encodeURIComponent(requestID)}?attempt_page=1&attempt_page_size=20`,
      body: {
        ...(detail as Record<string, unknown>),
        attempt_pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
      },
    });
  }
  return installJsonFetchFixtures(fixtures);
}

function installClipboard(writeText: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(['admin', 'steward'] as const)(
  'restores the %s charity model filter from the URL and carries it to export',
  async (role) => {
    const root = role === 'admin' ? '/admin/api/logs' : '/api/steward/logs';
    const literal = 'Model%_Case';
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), window.location.origin);
      const body = url.pathname.endsWith('/time-zones')
        ? { version: 'go1.26.6-zoneinfo', zones: ['UTC'] }
        : {
            data: [],
            next_cursor: null,
            pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
          };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role={role} />, {
      station: role === 'admin' ? 'admin' : 'user',
      role: role === 'admin' ? 'admin' : 'level6',
      route: '/logs?charity_model=Model%25_Case',
    });
    expect(
      screen.getByLabelText(view.i18n.t('common.operations.logs.charityModelFilter')),
    ).toHaveValue(literal);
    await waitFor(() =>
      expect(fetchMock.mock.calls.map(([path]) => String(path))).toContain(
        `${root}?charity_model=Model%25_Case&page=1&page_size=20`,
      ),
    );
    await view.user.click(screen.getByText('Export ▾'));
    expect(
      screen.getByRole(role === 'admin' ? 'link' : 'button', {
        name: view.i18n.t('common.operations.logs.presentation.exportCsv'),
      }),
    ).toHaveAttribute(
      role === 'admin' ? 'href' : 'value',
      `${root}/export.csv?charity_model=Model%25_Case`,
    );
    expect(
      screen.getByRole(role === 'admin' ? 'link' : 'button', {
        name: view.i18n.t('common.operations.logs.presentation.exportJson'),
      }),
    ).toHaveAttribute(
      role === 'admin' ? 'href' : 'value',
      `${root}/export.json?charity_model=Model%25_Case`,
    );
  },
);

it('lists confirmed omissions and distinguishes the model setting from the client', async () => {
  const row = {
    ...stewardRow(null),
    auto_ignore_unsupported_parameters: true,
    ignored_parameters: { count: 2, names: ['frequency_penalty', 'seed'] },
  };
  installFixtures('steward', row);
  const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="steward" />, {
    station: 'user',
    role: 'level6',
  });
  expect(await screen.findByText('2 omitted')).toBeVisible();
  await view.user.click(screen.getByRole('button', { name: 'Details' }));
  expect(await screen.findByText('2 omitted · frequency_penalty, seed')).toBeVisible();
});

describe('steward caller identity', () => {
  it('shows the complete identity in the detail and copies the full ID', async () => {
    const discordID = '1'.repeat(18);
    const row = stewardRow({ discord_nickname: 'Ada Example', discord_id: discordID });
    const fetchMock = installFixtures('steward', row, {
      request: row,
      attempts: { data: [], next_cursor: null },
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="steward" />, {
      station: 'user',
      role: 'level5',
    });
    installClipboard(writeText);

    await waitFor(() =>
      expect(fetchMock.mock.calls.map(([path]) => String(path))).toContain(
        '/api/steward/logs?page=1&page_size=20',
      ),
    );
    await view.user.click(await screen.findByRole('button', { name: 'Details' }));
    await waitFor(() => expect(screen.getByText('Ada Example', { exact: true })).toBeVisible());
    expect(screen.getByText(discordID, { exact: true })).toBeVisible();
    const copy = screen.getByRole('button', { name: 'Copy Discord ID' });
    expect(navigator.clipboard.writeText).toBe(writeText);
    await view.user.click(copy);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(discordID));
    await waitFor(() => expect(copy).toHaveTextContent('Copied'));

    const dialog = await screen.findByRole('dialog', { name: /Log details/ });
    await waitFor(() =>
      expect(within(dialog).getByText('Ada Example', { exact: true })).toBeVisible(),
    );
    expect(within(dialog).getByText(discordID, { exact: true })).toBeVisible();
    expect(fetchMock.mock.calls.map(([path]) => String(path))).toContain(
      `/api/steward/logs/${requestID}?attempt_page=1&attempt_page_size=20`,
    );
  });

  it('keeps partial identities explainable and offers copy for an available ID', async () => {
    const discordID = '1'.repeat(18);
    const partialFetch = installFixtures(
      'steward',
      stewardRow({ discord_nickname: null, discord_id: discordID }),
    );
    const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="steward" />, {
      station: 'user',
      role: 'level5',
    });
    await waitFor(() => expect(partialFetch.mock.calls.length).toBeGreaterThan(0));
    await view.user.click(await screen.findByRole('button', { name: 'Details' }));
    await waitFor(() =>
      expect(screen.getByText('Profile unavailable', { exact: true })).toBeVisible(),
    );
    expect(screen.getByText(discordID, { exact: true })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy Discord ID' })).toBeVisible();
  });

  it('shows detached identities as unavailable without a copy button', async () => {
    const detachedFetch = installFixtures('steward', stewardRow(null));
    const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="steward" />, {
      station: 'user',
      role: 'level5',
    });
    await waitFor(() => expect(detachedFetch.mock.calls.length).toBeGreaterThan(0));
    await view.user.click(await screen.findByRole('button', { name: 'Details' }));
    await waitFor(() =>
      expect(screen.getByText('Profile unavailable', { exact: true })).toBeVisible(),
    );
    expect(screen.queryByRole('button', { name: 'Copy Discord ID' })).toBeNull();
  });

  it('reports clipboard failure after the promise rejects', async () => {
    const discordID = '1'.repeat(18);
    const fetchMock = installFixtures(
      'steward',
      stewardRow({ discord_nickname: 'Ada Example', discord_id: discordID }),
    );
    const writeText = vi.fn().mockRejectedValue(new Error('clipboard unavailable'));
    const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="steward" />, {
      station: 'user',
      role: 'level5',
    });
    installClipboard(writeText);
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn().mockReturnValue(false),
    });
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(0));
    await view.user.click(await screen.findByRole('button', { name: 'Details' }));
    const copy = await screen.findByRole('button', { name: 'Copy Discord ID' });
    await view.user.click(copy);
    await waitFor(() =>
      expect(screen.getByText(/^Copy failed\./)).toHaveAttribute('role', 'status'),
    );
    expect(writeText).toHaveBeenCalledWith(discordID);
  });

  it('keeps long caller values visible for narrow-screen wrapping', async () => {
    const nickname = '名'.repeat(80);
    const discordID = '9'.repeat(128);
    const fetchMock = installFixtures(
      'steward',
      stewardRow({ discord_nickname: nickname, discord_id: discordID }),
    );
    const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="steward" />, {
      station: 'user',
      role: 'level5',
    });
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(0));
    await view.user.click(await screen.findByRole('button', { name: 'Details' }));
    await waitFor(() => expect(screen.getByText(nickname, { exact: true })).toBeVisible());
    expect(screen.getByText(discordID, { exact: true })).toBeVisible();
    expect(
      screen.getByText(nickname, { exact: true }).closest('.log-caller-identity'),
    ).not.toBeNull();
  });

  it.each([
    {
      role: 'admin' as const,
      station: 'admin' as const,
      testRole: 'admin' as const,
      row: {
        id: requestID,
        route_kind: 'openai_chat_completions',
        phase: 'handler' as const,
        rejection_stage: null,
        rejection_reason: null,
        request_method: null,
        request_path: null,
        caller_result_class: 'success',
        caller_status: 200,
        caller_error_code: null,
        started_at: 1,
        completed_at: 2,
        usage,
        usage_total_mismatch: false,
        user_id: null,
        caller_identity: null,
        attempt_count: '1',
      },
    },
    {
      role: 'user' as const,
      station: 'user' as const,
      testRole: 'user' as const,
      row: {
        id: requestID,
        route_kind: 'openai_chat_completions',
        phase: 'handler' as const,
        rejection_stage: null,
        rejection_reason: null,
        request_method: null,
        request_path: null,
        caller_result_class: 'success',
        caller_status: 200,
        caller_error_code: null,
        started_at: 1,
        completed_at: 2,
        usage,
        model: 'model',
        attempt_count: '1',
      },
    },
  ])(
    'renders the management caller field and keeps it off the user station',
    async ({ role, station, testRole, row }) => {
      const fetchMock = installFixtures(role, row);
      const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role={role} />, {
        station,
        role: testRole,
      });
      await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(0));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Details' })).toBeVisible());
      await view.user.click(screen.getByRole('button', { name: 'Details' }));
      await screen.findByRole('dialog', { name: /Log details/ });
      if (role === 'admin') {
        expect(screen.getByText('Caller identity', { exact: true })).toBeVisible();
      } else {
        expect(screen.queryByText('Caller identity', { exact: true })).toBeNull();
      }
      expect(screen.queryByRole('button', { name: 'Copy Discord ID' })).toBeNull();
    },
  );
});

for (const role of ['admin', 'steward'] as const) {
  it(`${role} shows the requested charity model in the list and detail as text`, async () => {
    const model = 'Public model <example>';
    const row = { ...stewardRow(null), charity_model: model };
    installFixtures(role, row, { request: row, attempts: { data: [], next_cursor: null } });
    const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role={role} />, {
      station: role === 'admin' ? 'admin' : 'user',
      role: role === 'admin' ? 'admin' : 'level5',
    });
    expect(await screen.findByText(model, { exact: true })).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Details' }));
    const drawer = await screen.findByRole('dialog', { name: /Log details/ });
    expect(within(drawer).getByText('Called charity model')).toBeVisible();
    expect(within(drawer).getAllByText(model)[0]).toBeVisible();
    expect(drawer.querySelector('example')).toBeNull();
  });
}

describe('preflight rejection details', () => {
  it('opens the exact request by ID and explains the recorded path for the steward', async () => {
    const row = {
      ...stewardRow(null),
      phase: 'pre_handler',
      rejection_stage: 'preflight',
      rejection_reason: 'invalid_request',
      request_method: 'POST',
      request_path: '/v1/chat/completions',
      caller_result_class: 'failed',
      caller_status: 400,
      caller_error_code: 'invalid_request',
      attempt_count: '0',
      usage: { ...usage, total_tokens: '0', output_tokens: '0' },
      rejection_detail: { field: 'presence_penalty', reason: 'unsupported top-level field' },
    };
    installFixtures('steward', row, {
      request: row,
      attempts: { data: [], next_cursor: null },
      route_decision: {
        observations: [
          {
            reason: 'failure_disabled',
            binding_id: '12',
            native_service: 'chat_completions',
            match: 'native',
          },
          {
            reason: 'protocol_rejected',
            binding_id: '13',
            native_service: 'responses',
            match: 'conversion',
            field: 'presence_penalty',
          },
          { reason: 'key_queue_full', stage: 'queue', binding_id: '14' },
          { reason: 'ledger_busy', stage: 'accept' },
        ],
      },
    });
    const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="steward" />, {
      station: 'user',
      role: 'level5',
    });
    await view.user.type(screen.getByLabelText('Request ID'), requestID);
    await view.user.click(screen.getByRole('button', { name: 'Open request' }));
    const panel = await screen.findByRole('dialog', { name: /Log details/ });
    expect(
      await within(panel).findByText(
        'The platform returned HTTP 400 before sending an upstream request.',
      ),
    ).toBeVisible();
    const routing = await within(panel).findByRole('region', {
      name: 'Routing decisions for this request',
    });
    const rows = within(routing).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Binding #12');
    expect(rows[0]).toHaveTextContent('repeated failures');
    expect(rows[1]).toHaveTextContent('Protocol conversion');
    expect(rows[1]).toHaveTextContent('presence_penalty');
    expect(rows[2]).toHaveTextContent('Waiting for a model connection');
    expect(rows[2]).toHaveTextContent('no room for another waiting request');
    expect(rows[3]).toHaveTextContent('Accepting the request');
    expect(rows[3]).toHaveTextContent('temporary write lock');
  });

  it.each([
    {
      path: '/v1/chat/completions',
      detail: {
        field: 'request.fields[3]',
        reason: 'unsupported top-level field',
        suggestion:
          'The field name is omitted for privacy. Check its position in the top-level request fields after configured overrides; numbering starts at 1.',
      },
      explanation: '第 3 个顶层字段: 不支持此顶层字段',
      action:
        '为保护隐私，未保存自定义字段名。请检查应用参数覆盖后的请求中对应的顶层字段，序号从 1 开始。',
    },
    {
      path: '/v1/chat/completions',
      detail: {
        field: 'messages[1].name',
        reason: 'the native message cannot represent a participant name',
        suggestion:
          'Remove the unsupported attribute if it is optional, or choose a protocol that preserves it.',
      },
      explanation: '第 2 条消息（messages[1].name）: 此协议无法保留消息中的发言者名称',
      action: '若该属性可省略，请移除它；如需保留，请选择支持该属性的协议。',
    },
    {
      path: '/v1/embeddings',
      detail: {
        field: 'stream',
        reason: 'expected false or null',
        suggestion: 'Embeddings return one response. Omit stream or set it to false or null.',
      },
      explanation: 'stream: 需要 false 或 null',
      action: '向量接口一次返回完整结果。请省略 stream，或将它设为 false 或 null。',
    },
  ])(
    'explains $detail.field and its next action in Chinese',
    async ({ path, detail, explanation, action }) => {
      const row = {
        ...stewardRow(null),
        phase: 'pre_handler',
        rejection_stage: 'preflight',
        rejection_reason: 'invalid_request',
        request_method: 'POST',
        request_path: path,
        caller_result_class: 'failed',
        caller_status: 400,
        caller_error_code: 'invalid_request',
        attempt_count: '0',
        usage: { ...usage, output_tokens: '0', total_tokens: '0' },
        rejection_detail: detail,
      };
      installFixtures('admin', row);
      const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="admin" />, {
        station: 'admin',
        role: 'admin',
        locale: 'zh',
      });
      await view.user.click(await screen.findByRole('button', { name: '详情' }));
      expect(await screen.findByText(explanation)).toBeInTheDocument();
      expect(screen.getByText(action)).toBeInTheDocument();
      view.unmount();
    },
  );

  it.each(['admin', 'steward'] as const)(
    'shows the recorded check for %s and keeps markup as text',
    async (role) => {
      const row = {
        ...stewardRow(null),
        phase: 'pre_handler',
        rejection_stage: 'preflight',
        rejection_reason: 'invalid_request',
        request_method: 'POST',
        request_path: '/v1/chat/completions',
        caller_result_class: 'failed',
        caller_status: 400,
        caller_error_code: 'invalid_request',
        attempt_count: '0',
        usage: { ...usage, output_tokens: '0', total_tokens: '0' },
        rejection_detail: {
          field: 'messages[5].content[1].text',
          reason: '<img src=x onerror=alert(1)>',
        },
      };
      installFixtures(role, row);
      const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role={role} />, {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'level6',
      });
      await view.user.click(await screen.findByRole('button', { name: 'Details' }));
      const drawer = await screen.findByRole('dialog', { name: /Log details/ });
      expect(within(drawer).getByText('Rejection details')).toBeInTheDocument();
      expect(
        within(drawer).getByText(
          'Message 6, content block 2 (messages[5].content[1].text): <img src=x onerror=alert(1)>',
        ),
      ).toBeInTheDocument();
      expect(drawer.querySelector('img')).toBeNull();
      view.unmount();
    },
  );

  it.each(['admin', 'steward'] as const)(
    'shows an honest fallback for older %s rows',
    async (role) => {
      const row = {
        ...stewardRow(null),
        phase: 'pre_handler',
        rejection_stage: 'preflight',
        rejection_reason: 'invalid_request',
        request_method: 'POST',
        request_path: '/v1/chat/completions',
        caller_result_class: 'failed',
        caller_status: 400,
        caller_error_code: 'invalid_request',
        attempt_count: '0',
        usage: { ...usage, output_tokens: '0', total_tokens: '0' },
      };
      installFixtures(role, row);
      const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role={role} />, {
        station: role === 'admin' ? 'admin' : 'user',
        role: role === 'admin' ? 'admin' : 'level6',
      });
      await view.user.click(await screen.findByRole('button', { name: 'Details' }));
      expect(await screen.findByText('Detailed reason was not recorded')).toBeInTheDocument();
      view.unmount();
    },
  );
});

it('shows the recorded validation reason in Chinese', async () => {
  const row = {
    ...stewardRow(null),
    phase: 'pre_handler',
    rejection_stage: 'preflight',
    rejection_reason: 'invalid_request',
    request_method: 'POST',
    request_path: '/v1/chat/completions',
    caller_result_class: 'failed',
    caller_status: 400,
    caller_error_code: 'invalid_request',
    attempt_count: '0',
    usage: { ...usage, output_tokens: '0', total_tokens: '0' },
    rejection_detail: { field: 'stream', reason: 'expected a boolean or null' },
  };
  installFixtures('steward', row);
  const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="steward" />, {
    station: 'user',
    role: 'level6',
    locale: 'zh',
  });
  await view.user.click(await screen.findByRole('button', { name: '详情' }));
  expect(await screen.findByText('stream: 需要布尔值或 null')).toBeInTheDocument();
  view.unmount();
});

it.each(['admin', 'steward'] as const)(
  '%s shows original mode and applied actions in the list and detail',
  async (role) => {
    const row = {
      ...stewardRow(null),
      requested_streaming: true,
      automatic_actions: ['context_penalty'],
    };
    installFixtures(role, row);
    const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role={role} />, {
      station: role === 'admin' ? 'admin' : 'user',
      role: role === 'admin' ? 'admin' : 'level6',
    });
    const mode = view.i18n.t('common.operations.logs.facts.streaming');
    const action = view.i18n.t('common.operations.logs.facts.context_penalty');
    expect(await screen.findByText(mode)).toBeVisible();
    expect(screen.getByText(action)).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Details' }));
    const dialog = await screen.findByRole('dialog', { name: /Log details/ });
    expect(within(dialog).getByText(mode)).toBeVisible();
    expect(within(dialog).getByText(action)).toBeVisible();
  },
);

it('keeps an empty penalty history in the detail and distinguishes missing facts in the list', async () => {
  const role = 'steward';
  const row = { ...stewardRow(null), requested_streaming: false, automatic_actions: [] };
  installFixtures(role, row);
  const options = { station: 'user', role: 'level5' } as const;
  const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role={role} />, options);
  const table = await screen.findByRole('table');
  expect(
    within(table).getByText(view.i18n.t('common.operations.logs.facts.nonStreaming')),
  ).toBeVisible();
  const noActions = view.i18n.t('common.operations.logs.facts.noActions');
  expect(within(table).queryByText(noActions)).toBeNull();
  await view.user.click(within(table).getByRole('button', { name: 'Details' }));
  expect(
    await within(await screen.findByRole('dialog', { name: /Log details/ })).findByText(noActions),
  ).toBeVisible();
  view.unmount();

  installFixtures(role, stewardRow(null));
  await renderWithProviders(<RoleLogPanel accountId="viewer" role={role} />, options);
  const historical = await screen.findByRole('table');
  expect(within(historical).getByText('Request mode unknown')).toBeVisible();
  expect(within(historical).getByText('Penalty history unknown')).toBeVisible();
});

it.each(['en', 'zh'] as const)(
  'shows the owner safe check and correction in %s',
  async (locale) => {
    const row = {
      id: requestID,
      route_kind: 'openai_chat_completions',
      phase: 'pre_handler',
      rejection_stage: 'preflight',
      rejection_reason: 'invalid_request',
      request_method: 'POST',
      request_path: '/v1/chat/completions',
      caller_result_class: 'failed',
      caller_status: 400,
      caller_error_code: 'invalid_request',
      started_at: 1,
      completed_at: 2,
      model: 'model',
      attempt_count: '0',
      usage: { ...usage, output_tokens: '0', total_tokens: '0' },
      rejection_detail: {
        field: 'n',
        reason: 'expected the integer 1',
        suggestion: 'Correct the field type or value according to the stated requirement.',
      },
    };
    installFixtures('user', row);
    const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="user" />, {
      station: 'user',
      role: 'user',
      locale,
    });
    await view.user.click(
      await screen.findByRole('button', { name: locale === 'en' ? 'Details' : '详情' }),
    );
    expect(
      await screen.findByText(
        locale === 'en' ? 'n: expected the integer 1' : 'n: 此字段须为整数 1',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        locale === 'en'
          ? 'Correct the field type or value according to the stated requirement.'
          : '请按上述要求修改字段类型或值。',
      ),
    ).toBeInTheDocument();
    view.unmount();
  },
);

it.each(['en', 'zh'] as const)(
  'shows an undispatched handler resource failure in %s',
  async (locale) => {
    const reason = 'no usable model resource is available for this request';
    const suggestion =
      'No upstream request was sent. Retry later or choose another available model.';
    const row = {
      id: requestID,
      route_kind: 'openai_chat_completions',
      phase: 'handler',
      rejection_stage: null,
      rejection_reason: null,
      request_method: null,
      request_path: null,
      model: 'model',
      started_at: 1,
      completed_at: 2,
      caller_result_class: 'failed',
      caller_status: 429,
      caller_error_code: 'rate_limited',
      attempt_count: '0',
      usage: { ...usage, output_tokens: '0', total_tokens: '0' },
      rejection_detail: { field: 'model', reason, suggestion },
    };
    installFixtures('user', row);
    const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="user" />, {
      station: 'user',
      role: 'user',
      locale,
    });
    const result =
      locale === 'en' ? 'No model resources available (429)' : '暂无可用模型资源（429）';
    const badge = await screen.findByText(result);
    expect(badge.closest('.log-result')).toHaveTextContent(result);
    expect(badge.closest('.log-result')?.querySelector('.log-result__field')).toBeNull();
    await view.user.click(
      await screen.findByRole('button', { name: locale === 'en' ? 'Details' : '详情' }),
    );
    expect(
      await screen.findByText(
        locale === 'en' ? `model: ${reason}` : 'model: 当前没有可用于此请求的模型资源',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        locale === 'en' ? suggestion : '请求未发送到上游。请稍后重试，或选择其他可用模型。',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(view.i18n.t('logs.rejectionStage'))).not.toBeInTheDocument();
    expect(screen.getAllByText(result).some((node) => !node.closest('.log-result'))).toBe(true);
    view.unmount();
  },
);

it('shows an honest missing-detail fallback for an older owner row', async () => {
  const row = {
    id: requestID,
    route_kind: 'openai_chat_completions',
    phase: 'pre_handler',
    rejection_stage: 'preflight',
    rejection_reason: 'invalid_request',
    request_method: 'POST',
    request_path: '/v1/chat/completions',
    caller_result_class: 'failed',
    caller_status: 400,
    caller_error_code: 'invalid_request',
    started_at: 1,
    completed_at: 2,
    model: 'model',
    attempt_count: '0',
    usage: { ...usage, output_tokens: '0', total_tokens: '0' },
  };
  installFixtures('user', row);
  const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="user" />, {
    station: 'user',
    role: 'user',
  });
  await view.user.click(await screen.findByRole('button', { name: 'Details' }));
  expect(await screen.findByText('Detailed reason was not recorded')).toBeInTheDocument();
  expect(screen.queryByText('How to correct it')).not.toBeInTheDocument();
  view.unmount();
});

it.each(['admin', 'steward'] as const)(
  'restores %s failure filters from the URL and exports the same scope',
  async (role) => {
    const root = role === 'admin' ? '/admin/api/logs' : '/api/steward/logs';
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), window.location.origin);
      const body = url.pathname.endsWith('/time-zones')
        ? { version: 'go1.26.6-zoneinfo', zones: ['UTC'] }
        : {
            data: [],
            next_cursor: null,
            pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
          };
      return new Response(JSON.stringify(body), {
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role={role} />, {
      station: role === 'admin' ? 'admin' : 'user',
      role: role === 'admin' ? 'admin' : 'level6',
      route: '/logs?error_category=network&error_phase=read_response',
    });
    expect(screen.getByLabelText('Failure type')).toHaveValue('network');
    expect(screen.getByLabelText('Failure stage')).toHaveValue('read_response');
    await waitFor(() =>
      expect(fetchMock.mock.calls.map(([path]) => String(path))).toContain(
        root + '?error_category=network&error_phase=read_response&page=1&page_size=20',
      ),
    );
    await view.user.click(screen.getByText('Export ▾'));
    expect(
      screen.getByRole(role === 'admin' ? 'link' : 'button', {
        name: view.i18n.t('common.operations.logs.presentation.exportJson'),
      }),
    ).toHaveAttribute(
      role === 'admin' ? 'href' : 'value',
      root + '/export.json?error_category=network&error_phase=read_response',
    );
  },
);

it.each(['en', 'zh'] as const)(
  'shows thinking and continuation rejection fields to the owner in %s',
  async (locale) => {
    for (const detail of [
      {
        field: 'messages[2].tool_calls[0].function.arguments',
        reason: 'function arguments must be a JSON object encoded as a string',
        chinese: '函数 arguments 须为内容是 JSON 对象的字符串',
        suggestion:
          'Serialize the function arguments as one JSON object, using {} for no arguments.',
        chineseSuggestion: '将函数参数序列化为一个 JSON 对象；无参数时使用 {}。',
      },
      {
        field: 'thinking.budget_tokens',
        reason: 'manual thinking requires an integer budget of at least 1024',
        chinese: '手动思考预算须为不小于 1024 的整数',
      },
      {
        field: 'extra_content.gateway',
        reason: 'continuation parts must match the assistant message',
        chinese: '续接内容块必须与助手消息一致',
      },
    ]) {
      const row = {
        id: requestID,
        route_kind: 'openai_chat_completions',
        phase: 'pre_handler',
        rejection_stage: 'preflight',
        rejection_reason: 'invalid_request',
        request_method: 'POST',
        request_path: '/v1/chat/completions',
        caller_result_class: 'failed',
        caller_status: 400,
        caller_error_code: 'invalid_request',
        started_at: 1,
        completed_at: 2,
        model: 'model',
        attempt_count: '0',
        usage: { ...usage, output_tokens: '0', total_tokens: '0' },
        rejection_detail: {
          field: detail.field,
          reason: detail.reason,
          suggestion:
            detail.suggestion ??
            'Correct the field type or value according to the stated requirement.',
        },
      };
      installFixtures('user', row);
      const view = await renderWithProviders(<RoleLogPanel accountId="viewer" role="user" />, {
        station: 'user',
        role: 'user',
        locale,
      });
      await view.user.click(
        await screen.findByRole('button', { name: locale === 'en' ? 'Details' : '详情' }),
      );
      expect(
        await screen.findByText(
          (detail.field.startsWith('messages[')
            ? locale === 'en'
              ? 'Message 3, tool call 1 (' + detail.field + ')'
              : '第 3 条消息的第 1 个工具调用（' + detail.field + '）'
            : detail.field) +
            ': ' +
            (locale === 'en' ? detail.reason : detail.chinese),
        ),
      ).toBeInTheDocument();
      if (detail.suggestion) {
        expect(
          screen.getByText(locale === 'en' ? detail.suggestion : detail.chineseSuggestion!),
        ).toBeVisible();
      }
      view.unmount();
    }
  },
);
