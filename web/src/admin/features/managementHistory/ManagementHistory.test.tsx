import { screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { ApiError } from '@shared/query/http';
import { ManagementHistory } from './ManagementHistory';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  detail: vi.fn(),
  items: vi.fn(),
  prepare: vi.fn(),
  start: vi.fn(),
  progress: vi.fn(),
  resume: vi.fn(),
}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  getHistory: mocks.list,
  getOperation: mocks.detail,
  getOperationItems: mocks.items,
  prepareCleanup: mocks.prepare,
  startCleanup: mocks.start,
  getCleanup: mocks.progress,
  resumeCleanup: mocks.resume,
}));
const person = { id: '7', name: 'Example operator', role: 'level5' };
const counts = { targets: '123', succeeded: '120', skipped: '2', failed: '1' };
const group = {
  ...counts,
  key: 'selected-group',
  bucket: 1700000000000,
  source: 'ai_manual',
  domain: 'donations',
  action: 'approve',
  actor: person,
  authorizer: person,
  outcome: 'partial',
  operations: '123',
};
const operation = {
  ...counts,
  id: '9007199254740993',
  event_id: 'event-1',
  created_at: 1700000000000,
  source: 'ai_manual',
  executor_kind: 'ai',
  actor: person,
  authorizer: person,
  domain: 'donations',
  action: 'approve',
  outcome: 'partial',
  code: '',
  summary: 'Approve donations',
};
const job = {
  id: '9',
  state: 'completed',
  created_at: 1700000000000,
  updated_at: 1700000000001,
  actor: person,
  filter: {},
  cutoff_max_id: '9007199254740993',
  deleted_operations: '120',
  deleted_items: '120',
  skipped_active: '3',
  error_code: '',
};
function HistoryAddress() {
  const location = useLocation();
  return <output aria-label="History address">{location.search}</output>;
}
function history(view = 'groups') {
  return {
    view,
    groups: view === 'groups' ? [group] : [],
    operations: view === 'operations' ? [operation] : [],
    total: '1',
    page: 1,
    page_size: 20 as const,
    snapshot_max_id: '9007199254740993',
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.list.mockImplementation(async (_filter, view) => history(view));
  mocks.detail.mockResolvedValue(operation);
  mocks.items.mockResolvedValue({ items: [], total: '0', page: 1, page_size: 20 });
  mocks.prepare.mockResolvedValue({ filter: {}, all: true, cutoff_max_id: '9007199254740993' });
  mocks.start.mockResolvedValue(job);
  mocks.progress.mockResolvedValue(job);
});

describe('management history workflows', () => {
  it('moves from a history record to its cleanup progress without refocusing the list', async () => {
    mocks.detail.mockResolvedValue({
      ...operation,
      correlation_kind: 'cleanup_job',
      correlation_id: job.id,
    });
    const { user } = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
      route: '/management-operations?mh_view=operations',
    });
    await user.click(await screen.findByRole('button', { name: 'Details · ' + operation.id }));
    await user.click(await screen.findByRole('button', { name: 'Cleanup progress' }));
    const title = await screen.findByText('Cleanup 9');
    await waitFor(() => expect(title.closest('[tabindex="-1"]')).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each(['account_changed', 'http_409'] as const)(
    'explains only a verified account mismatch for %s',
    async (code) => {
      const row = {
        ...operation,
        source: 'web',
        executor_kind: 'human',
        outcome: 'rejected',
        code,
        targets: '1',
        succeeded: '0',
        skipped: '0',
        failed: '1',
      };
      mocks.list.mockResolvedValue({ ...history('operations'), operations: [row] });
      mocks.detail.mockResolvedValue(row);
      const view = await renderWithProviders(<ManagementHistory account="synthetic" />, {
        station: 'admin',
        role: 'admin',
        route: '/management-operations?mh_view=operations',
      });
      const button = await screen.findByRole('button', { name: 'Details · ' + row.id });
      expect(screen.queryAllByText('Account mismatch')).toHaveLength(
        code === 'account_changed' ? 1 : 0,
      );
      await view.user.click(button);
      await screen.findByText('Operation ' + row.id);
      expect(await screen.findByText('Result code · ' + code)).toBeVisible();
      expect(
        screen.queryAllByText(
          'The page expected a different account from the one signed in for this request. No change was made.',
        ),
      ).toHaveLength(code === 'account_changed' ? 1 : 0);
    },
  );

  it('distinguishes automatic approvals by their recorded authorizer without repeating the source', async () => {
    const auto = {
      ...group,
      source: 'ai_auto',
      actor: { id: 'ai', name: 'AI', role: 'ai' },
      authorizer: { id: '37', name: 'First name', role: 'admin' },
      action: 'review.execute',
      domain: 'ai',
      outcome: 'succeeded',
    };
    const other = {
      ...auto,
      key: 'previous-name',
      authorizer: { ...auto.authorizer, name: 'Later name' },
    };
    mocks.list.mockResolvedValue({ ...history(), groups: [auto, other], total: '2' });
    mocks.detail.mockResolvedValue({ ...operation, ...auto });
    const { user } = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
      route: '/management-operations?mh_detail=' + operation.id,
    });
    await screen.findAllByRole('button', { name: 'Open 123' });
    const rows = screen
      .getAllByRole('row')
      .filter((row) => within(row).queryByRole('button', { name: 'Open 123' }));
    expect(rows).toHaveLength(2);
    for (const [index, row] of rows.entries()) {
      expect(row).toHaveTextContent(index === 0 ? 'First name' : 'Later name');
      expect(row).toHaveTextContent('Run an automatic AI review');
      expect(within(row).getAllByText('Automatic AI Agent action')).toHaveLength(1);
    }
    const references = await screen.findByText('Event ID and action codes');
    await user.click(references);
    const details = within(references.parentElement!);
    expect(details.getByText('Authorizer ID').nextElementSibling).toHaveTextContent('37');
    expect(details.getByText('Operator ID').nextElementSibling).toHaveTextContent('ai');
  });
  it('labels the donor for a rule separately from the operator and keeps the actual source on each event', async () => {
    const rows = [
      {
        ...operation,
        source: 'mainstream_rule',
        actor: { id: '41', name: 'Example donor', role: 'user' },
        authorizer: {},
      },
      { ...operation, id: '2', source: 'caller_key', authorizer: {} },
      { ...operation, id: '3', source: 'web', authorizer: {} },
    ];
    mocks.list.mockResolvedValue({ ...history('operations'), operations: rows, total: '3' });
    await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
      route: '/management-operations?mh_view=operations',
    });
    const table = await screen.findByRole('table');
    expect(table).toHaveTextContent('Donor · Example donor');
    expect(table).toHaveTextContent('Mainstream channel auto-approval');
    expect(table).toHaveTextContent('Web console');
    expect(table).toHaveTextContent('CallerKey automation');
  });
  it('keeps a target ID while prompting for its missing type', async () => {
    const { user } = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
      route: '/management-operations?mh_target_id=12&mh_domain=donations',
    });
    expect(
      await screen.findByText('Include the target type when looking up a target ID.'),
    ).toBeVisible();
    expect(screen.getByLabelText('Target ID')).toHaveValue('12');
    expect(mocks.list).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Target type'), 'donation{Enter}');
    await waitFor(() =>
      expect(mocks.list.mock.calls.at(-1)?.[0]).toEqual({
        domain: 'donations',
        target_kind: 'donation',
        target_id: '12',
      }),
    );
  });
  it.each([
    ['zh', '手动添加捐赠密钥的上游模型', '逐次操作'],
    ['en', 'Add an upstream model to a donated key', 'Individual operations'],
  ] as const)(
    'names nested resource actions in groups and historical rows (%s)',
    async (locale, title, tab) => {
      const action = 'keys.models.manual.create';
      mocks.list.mockImplementation(async (_filter, view) => ({
        ...history(view),
        groups: [{ ...group, action }],
        operations: [{ ...operation, action, summary: '新增捐赠' }],
      }));
      const rendered = await renderWithProviders(<ManagementHistory account="synthetic" />, {
        station: 'admin',
        role: 'admin',
        locale,
      });
      expect(await screen.findByText(title)).toHaveAttribute('title', 'donations · ' + action);
      await rendered.user.click(screen.getByRole('tab', { name: tab }));
      expect(await screen.findByText(title)).toBeVisible();
      expect(screen.queryByText('新增捐赠')).toBeNull();
    },
  );

  it('opens only targets with a matching kind and a usable resource ID', async () => {
    const report = 'rpc_' + 'a'.repeat(21) + 'w';
    const announcement = 'ann_' + 'b'.repeat(21) + 'Q';
    const cases: [string, string, string | null][] = [
      ['users', '9223372036854775807', '/users?user=9223372036854775807'],
      ['user', '7', '/users?user=7'],
      ['alert', '13', '/alerts?alert_id=13'],
      ['alerts', '14', '/alerts?alert_id=14'],
      ['donation', '15', '/charity?charity_section=donations&donation_id=15'],
      ['donations', '16', '/charity?charity_section=donations&donation_id=16'],
      ['charity-models', '17', '/charity?charity_section=models&charity_model=17'],
      ['charity_price_template', '18', '/charity?charity_section=templates&price_template=18'],
      ['report_case', report, '/reports/' + report],
      ['reports', report, '/reports/' + report],
      ['announcements', announcement, '/announcements/' + announcement],
      ['users', '9223372036854775808', null],
      ['donations', '0', null],
      ['alerts', '012', null],
      ['donation_key', '16', null],
      ['donation_use', '16', null],
      ['report_target', report, null],
      ['report_case', report.slice(0, -1) + 'B', null],
      ['reports', announcement, null],
      ['announcements', report, null],
    ];
    mocks.items.mockResolvedValue({
      items: cases.map(([target_kind, target_id], i) => ({
        ordinal: String(i + 1),
        action: 'update',
        target_kind,
        target_id,
        target_name: 'Object ' + i,
        outcome: 'succeeded',
        code: '',
        changes: [],
      })),
      total: String(cases.length),
      page: 1,
      page_size: 20,
    });
    await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
      route: '/management-operations?mh_view=operations&mh_detail=' + operation.id,
    });
    await screen.findByText('Object 0');
    cases.forEach(([, , path], i) => {
      const name = screen.getByText('Object ' + i);
      if (path) expect(name.closest('a')).toHaveAttribute('href', path);
      else expect(name.closest('a')).toBeNull();
    });
  });

  it('restores the target page independently and starts the next detail at page one', async () => {
    mocks.items.mockResolvedValue({
      items: [
        {
          ordinal: '21',
          action: 'approve',
          target_kind: 'donations',
          target_id: '9007199254740999',
          target_name: '',
          outcome: 'succeeded',
          code: '',
          changes: [],
        },
      ],
      total: '21',
      page: 2,
      page_size: 20,
    });
    const view = await renderWithProviders(
      <>
        <ManagementHistory account="synthetic" />
        <HistoryAddress />
      </>,
      {
        station: 'admin',
        role: 'admin',
        route:
          '/management-operations?mh_view=operations&mh_items_page=2&mh_detail=' + operation.id,
      },
    );
    expect(
      await screen.findByRole('link', { name: 'Donations · 9007199254740999' }),
    ).toHaveAttribute('href', '/charity?charity_section=donations&donation_id=9007199254740999');
    expect(mocks.items).toHaveBeenCalledWith(operation.id, '2', 20, expect.any(AbortSignal));
    await view.user.click(screen.getByRole('button', { name: 'Close details' }));
    await waitFor(() =>
      expect(screen.getByLabelText('History address')).not.toHaveTextContent('mh_items_page'),
    );
    await view.user.click(await screen.findByRole('button', { name: 'Details · ' + operation.id }));
    await waitFor(() =>
      expect(mocks.items).toHaveBeenLastCalledWith(operation.id, '1', 20, expect.any(AbortSignal)),
    );
  });

  it('opens a grouped operation with its human authorization without loading every target', async () => {
    mocks.list.mockImplementation(async (_filter, view, page) => ({
      ...history(view),
      total: view === 'groups' ? '60' : '1',
      page: Number(page),
    }));
    const view = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
      route: '/management-operations?mh_page=3',
    });
    expect(
      await screen.findByText('AI Agent (authorized by Example operator)'),
    ).toBeInTheDocument();
    expect(mocks.items).not.toHaveBeenCalled();
    await view.user.click(screen.getByRole('button', { name: 'Open 123' }));
    await waitFor(() =>
      expect(mocks.list).toHaveBeenCalledWith(
        expect.objectContaining({ group_key: 'selected-group' }),
        'operations',
        '1',
        20,
        expect.any(String),
        expect.any(AbortSignal),
      ),
    );
    await view.user.click(
      await screen.findByRole('button', { name: 'Details · 9007199254740993' }),
    );
    await screen.findByText('Operation 9007199254740993');
    expect(mocks.items).toHaveBeenCalledWith('9007199254740993', '1', 20, expect.any(AbortSignal));
    await view.user.click(screen.getByRole('button', { name: 'Back to overview' }));
    await screen.findByRole('button', { name: 'Open 123' });
    await waitFor(() =>
      expect(mocks.list).toHaveBeenLastCalledWith(
        {},
        'groups',
        '3',
        20,
        expect.any(String),
        expect.any(AbortSignal),
      ),
    );
  });
  it('freezes the cleanup scope and recovers an uncertain submission with the same request', async () => {
    mocks.start
      .mockRejectedValueOnce(new ApiError('network_error', 'Response lost', 0))
      .mockResolvedValueOnce(job);
    const view = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'synthetic' } });
    await screen.findByRole('button', { name: 'Open 123' });
    await view.user.click(screen.getByRole('button', { name: 'Clear all retained records' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByText('Operations selected · 1 (through record 9007199254740993)'),
    ).toBeInTheDocument();
    await view.user.click(within(dialog).getByRole('button', { name: 'Start cleanup' }));
    await within(dialog).findByText(
      'No cleanup result yet. Retrying sends the original request with the same scope. An accepted job will only run once.',
    );
    await view.user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: 'Retry original request' }));
    await screen.findByText('Cleanup 9');
    expect(mocks.prepare).toHaveBeenCalledTimes(1);
    expect(mocks.start).toHaveBeenCalledTimes(2);
    expect(mocks.start.mock.calls[1]?.slice(0, 2)).toEqual(mocks.start.mock.calls[0]?.slice(0, 2));
    expect(mocks.start.mock.calls[0]?.[0].cutoff_max_id).toBe('9007199254740993');
    await screen.findByText('Active operations kept (3)');
  });
  it('keeps a pending cleanup tied to the original scope while browsing another area', async () => {
    const prepared = { filter: { domain: 'donations' }, all: false, cutoff_max_id: '77' };
    mocks.prepare.mockResolvedValue(prepared);
    mocks.start
      .mockRejectedValueOnce(new ApiError('network_error', 'Response lost', 0))
      .mockResolvedValueOnce(job);
    const view = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
      route: '/management-operations?mh_domain=donations',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'synthetic' } });
    const { user } = view;
    await user.click(await screen.findByRole('button', { name: 'Clear matching records' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Start cleanup' }));
    await within(dialog).findByRole('button', { name: 'Retry original request' });
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await user.selectOptions(screen.getByLabelText('Area'), 'users');
    await waitFor(() => expect(mocks.list.mock.calls.at(-1)?.[0]).toEqual({ domain: 'users' }));
    expect(screen.getByRole('button', { name: 'Clear matching records' })).toBeDisabled();
    expect(screen.getByText(/Area.*Donations/)).toBeVisible();
    expect(screen.getByText(/through record 77/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Retry original request' }));
    await screen.findByText('Cleanup 9');
    expect(mocks.prepare).toHaveBeenCalledTimes(1);
    expect(mocks.start).toHaveBeenCalledTimes(2);
    expect(mocks.start.mock.calls[1]?.slice(0, 2)).toEqual(mocks.start.mock.calls[0]?.slice(0, 2));
    expect(mocks.start.mock.calls[1]?.[0]).toEqual(prepared);
    expect(screen.getByLabelText('Area')).toHaveValue('users');
    expect(
      screen.queryByRole('button', { name: 'Retry original request' }),
    ).not.toBeInTheDocument();
  });
  it('discards a late preview after changing a filter and can prepare the new scope', async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.prepare
      .mockImplementationOnce(async () => {
        await waiting;
        return { filter: {}, all: true, cutoff_max_id: '88' };
      })
      .mockResolvedValueOnce({ filter: { source: 'web' }, all: false, cutoff_max_id: '90' });
    const view = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'synthetic' } });
    const { user } = view;
    await user.click(await screen.findByRole('button', { name: 'Clear all retained records' }));
    await waitFor(() => expect(mocks.prepare).toHaveBeenCalledTimes(1));
    await user.selectOptions(screen.getByLabelText('Source'), 'web');
    await waitFor(() => expect(mocks.prepare.mock.calls[0][1].aborted).toBe(true));
    release();
    await user.click(await screen.findByRole('button', { name: 'Clear matching records' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/through record 90/)).toBeVisible();
    expect(mocks.list.mock.calls.some((args) => args[4] === '88')).toBe(false);
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('does not carry a pending cleanup over to another account', async () => {
    mocks.start.mockRejectedValueOnce(new ApiError('network_error', 'Response lost', 0));
    const view = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'synthetic' } });
    const { user } = view;
    await user.click(await screen.findByRole('button', { name: 'Clear all retained records' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Start cleanup' }));
    await within(dialog).findByRole('button', { name: 'Retry original request' });
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    view.rerender(<ManagementHistory account="other" />);
    await screen.findByRole('button', { name: 'Open 123' });
    expect(screen.queryByText(/Retry original request/)).not.toBeInTheDocument();
    expect(mocks.start).toHaveBeenCalledTimes(1);
  });
  it('checks the target type before applying and shows the exact scope when collapsed', async () => {
    const { user } = await renderWithProviders(<ManagementHistory account="operator" />, {
      station: 'admin',
      role: 'admin',
    });
    await screen.findByRole('button', { name: 'Open 123' });
    const more = screen.getByText('More filters');
    await user.click(more);
    await user.type(screen.getByLabelText('Target ID'), '921');
    await user.click(more);
    const submit = screen.getByRole('button', { name: 'Search' });
    await user.click(submit);
    expect(
      await screen.findByText('Include the target type when looking up a target ID.'),
    ).toBeVisible();
    expect(mocks.list).toHaveBeenCalledTimes(1);
    await user.type(screen.getByLabelText('Target type'), 'donation_key');
    await user.click(submit);
    await waitFor(() =>
      expect(mocks.list).toHaveBeenLastCalledWith(
        { target_kind: 'donation_key', target_id: '921' },
        'operations',
        '1',
        20,
        '',
        expect.any(AbortSignal),
      ),
    );
    await user.click(more);
    expect(screen.getByText('Target ID 921')).toBeVisible();
    expect(screen.getByText('Target type donation_key')).toBeVisible();
    expect(mocks.prepare).not.toHaveBeenCalled();
  });

  it('keeps free-text search scoped to the account and off the network until applied', async () => {
    const view = await renderWithProviders(
      <>
        <ManagementHistory account="synthetic" />
        <HistoryAddress />
      </>,
      {
        station: 'admin',
        role: 'admin',
      },
    );
    await screen.findByRole('button', { name: 'Open 123' });
    const initial = mocks.list.mock.calls.length;
    await view.user.type(
      screen.getByRole('searchbox', { name: 'Find records' }),
      'Example operator',
    );
    expect(mocks.list).toHaveBeenCalledTimes(initial);
    expect(screen.getByRole('button', { name: 'Clear all retained records' })).toBeDisabled();
    expect(
      screen.getByText('Apply or clear the edited filters before preparing cleanup.'),
    ).toBeVisible();
    expect(mocks.prepare).not.toHaveBeenCalled();
    await view.user.click(screen.getByRole('button', { name: /^Search$/ }));
    await waitFor(() =>
      expect(mocks.list).toHaveBeenLastCalledWith(
        { search: 'Example operator' },
        'operations',
        '1',
        20,
        '',
        expect.any(AbortSignal),
      ),
    );
    expect(screen.getByLabelText('History address').textContent).not.toContain('mh_search');
    expect(screen.getByLabelText('History address').textContent).not.toContain('Example');
    view.rerender(
      <>
        <ManagementHistory account="other" />
        <HistoryAddress />
      </>,
    );
    await waitFor(() =>
      expect(screen.getByRole('searchbox', { name: 'Find records' })).toHaveValue(''),
    );
  });
  it('counts, displays, and executes the server-prepared scope at its cutoff', async () => {
    const prepared = {
      filter: { source: 'ai_manual', action: 'approve' },
      cutoff_max_id: '77',
      all: false,
    };
    mocks.prepare.mockResolvedValue(prepared);
    mocks.list.mockImplementation(async (filter, view) => ({
      ...history(view),
      total: filter.action === 'approve' ? '4' : '17',
    }));
    const view = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'synthetic' } });
    await screen.findByRole('button', { name: 'Open 123' });
    await view.user.click(screen.getByRole('button', { name: 'Clear all retained records' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Operations selected · 4 (through record 77)')).toBeVisible();
    expect(within(dialog).getByText(/approve/)).toBeVisible();
    expect(mocks.list).toHaveBeenCalledWith(
      prepared.filter,
      'operations',
      '1',
      10,
      '77',
      expect.any(AbortSignal),
    );
    await view.user.click(within(dialog).getByRole('button', { name: 'Start cleanup' }));
    await waitFor(() =>
      expect(mocks.start).toHaveBeenCalledWith(
        prepared,
        expect.any(String),
        expect.any(AbortSignal),
      ),
    );
  });

  it('checks an uncertain resume without repeating the write after the connection returns', async () => {
    mocks.progress
      .mockResolvedValueOnce({ ...job, state: 'failed', error_code: 'storage_unavailable' })
      .mockRejectedValueOnce(new ApiError('network_error', 'Connection unavailable', 0))
      .mockResolvedValue(job);
    mocks.resume.mockRejectedValueOnce(new ApiError('network_error', 'Response lost', 0));
    const view = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
      route: '/management-operations?mh_job=9',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'synthetic' } });
    await view.user.click(await screen.findByRole('button', { name: 'Resume cleanup' }));
    await waitFor(() => expect(mocks.progress).toHaveBeenCalledTimes(2));
    await view.user.click(screen.getByRole('button', { name: 'Check saved result' }));
    await screen.findByText(/^Completed/);
    expect(mocks.resume).toHaveBeenCalledTimes(1);
    expect(mocks.progress).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('button', { name: 'Resume cleanup' })).not.toBeInTheDocument();
  });
  it('can restore a private search from another tab without running a broader query', async () => {
    const { user } = await renderWithProviders(
      <>
        <ManagementHistory account="synthetic" />
        <HistoryAddress />
      </>,
      {
        station: 'admin',
        role: 'admin',
        route: '/management-operations?mh_domain=donations&mh_local=1&mh_job=9',
      },
    );
    await screen.findByText('Cleanup 9');
    expect(screen.getByText(/original tab/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Clear matching records' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Source'), 'web');
    expect(mocks.list).not.toHaveBeenCalled();
    const search = screen.getByRole('searchbox', { name: 'Find records' });
    await user.type(search, '小雨{Enter}');
    await screen.findByRole('button', { name: 'Details · ' + operation.id });
    expect(mocks.list.mock.calls[0].slice(0, 2)).toEqual([
      { domain: 'donations', source: 'web', search: '小雨' },
      'operations',
    ]);
    const address = screen.getByLabelText('History address').textContent!;
    expect(address).toContain('mh_local=1');
    expect(decodeURIComponent(address)).not.toContain('小雨');
    expect(mocks.prepare).not.toHaveBeenCalled();
    await user.click(screen.getByRole('tab', { name: 'Clear to group' }));
    await screen.findByRole('button', { name: 'Open 123' });
    expect(mocks.list.mock.calls.at(-1)?.slice(0, 2)).toEqual([
      { domain: 'donations', source: 'web' },
      'groups',
    ]);
    expect(screen.getByLabelText('History address').textContent).not.toContain('mh_local');
    expect(search).toHaveValue('');
    expect(screen.getByText('Cleanup 9')).toBeVisible();
  });
  it('keeps independent detail and legacy domains while repairing a broken link', async () => {
    const { user } = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
      route:
        '/management-operations?mh_actor_id=7&mh_actor_id=8&mh_time_from=bad&mh_domain=legacy.area&mh_detail=' +
        operation.id,
    });
    await screen.findByText('Operation ' + operation.id);
    await user.click(screen.getByRole('button', { name: 'Close details' }));
    expect(screen.getByLabelText('Area')).toHaveValue('legacy.area');
    expect(screen.getByText(/From · Operator ID/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Clear matching records' })).toBeDisabled();
    expect(mocks.list).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Remove these filters only' }));
    await screen.findByRole('button', { name: 'Open 123' });
    expect(mocks.list.mock.calls[0][0]).toEqual({ domain: 'legacy.area' });
    expect(screen.getByRole('button', { name: 'Clear matching records' })).toBeEnabled();
  });
  it('refines a selected group until explicitly leaving, with the same draft in another field', async () => {
    const { user } = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
      route: '/management-operations?mh_source=web&mh_group_key=selected-group&mh_view=operations',
    });
    await user.type(screen.getByRole('searchbox'), '900{Enter}');
    await waitFor(() =>
      expect(mocks.list.mock.calls.at(-1)?.[0]).toEqual({
        group_key: 'selected-group',
        source: 'web',
        search: '900',
      }),
    );
    await user.click(screen.getByText('More filters'));
    const actor = screen.getByLabelText('Operator ID');
    await user.type(actor, 'next');
    await user.click(screen.getByRole('button', { name: 'Leave this group' }));
    await waitFor(() =>
      expect(mocks.list.mock.calls.at(-1)?.[0]).toEqual({ source: 'web', search: '900' }),
    );
    expect(actor).toHaveValue('next');
    await user.click(screen.getByRole('tab', { name: 'Clear to group' }));
    await screen.findByRole('button', { name: 'Open 123' });
    expect(mocks.list.mock.calls.at(-1)?.slice(0, 2)).toEqual([{ source: 'web' }, 'groups']);
    expect(actor).toHaveValue('next');
    expect(screen.getByRole('button', { name: 'Clear matching records' })).toBeDisabled();
  });
  it('supports full names, gives actionable input errors and suggests stored kinds', async () => {
    const { user } = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
    });
    await screen.findByRole('button', { name: 'Open 123' });
    const initial = mocks.list.mock.calls.length;
    const box = screen.getByRole('searchbox');
    const name = '🐳'.repeat(64);
    await user.click(box);
    await user.paste(name + 'a');
    await user.keyboard('{Enter}');
    expect(await screen.findByText('Use at most 256 UTF-8 bytes.')).toBeVisible();
    expect(box).toHaveValue(name + 'a');
    expect(mocks.list).toHaveBeenCalledTimes(initial);
    await user.keyboard('{Backspace}{Enter}');
    await screen.findByRole('button', { name: 'Details · ' + operation.id });
    expect(mocks.list.mock.calls.at(-1)?.[0]).toEqual({ search: name });
    await user.click(screen.getByText('More filters'));
    const kinds = screen.getByLabelText<HTMLInputElement>('Target type').list;
    expect(Array.from(kinds!.options).map((o) => o.value)).toEqual(
      expect.arrayContaining([
        'donation',
        'donations',
        'users',
        'report_case',
        'alerts',
        'charity-models',
        'charity-price-templates',
      ]),
    );
    await user.type(screen.getByLabelText('Action identifier'), 'a+b{Enter}');
    expect(await screen.findByText(/Use the identifier from/)).toBeVisible();
    expect(mocks.list.mock.calls.at(-1)?.[0]).toEqual({ search: name });
  });

  it('marks the actual view when a search requires individual operations', async () => {
    mocks.list.mockResolvedValue(history('operations'));
    const view = await renderWithProviders(<ManagementHistory account="synthetic" />, {
      station: 'admin',
      role: 'admin',
      route: '/management-operations',
    });
    await view.user.type(screen.getByRole('searchbox', { name: 'Find records' }), 'event-1{Enter}');
    await screen.findByRole('button', { name: 'Details · 9007199254740993' });
    expect(screen.getByRole('tab', { name: 'Individual operations' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
});
