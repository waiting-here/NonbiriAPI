import { act, screen, waitFor } from '@testing-library/react';
import { ApiError } from '@shared/query/http';
import { beforeEach, expect, it, vi } from 'vitest';
import { useLocation, useNavigate } from 'react-router';
import { renderWithProviders } from '../../../test/unit/support';
import { TaskScans } from './TaskScans';
import { type TaskScan, type TaskResults, type Request } from './api';

const api = vi.hoisted(() => ({
  recentTasks: vi.fn(),
  taskResults: vi.fn(),
  createTask: vi.fn(),
  cancelTask: vi.fn(),
}));
vi.mock('./api', async (load) => ({
  ...(await load<typeof import('./api')>()),
  riskAPI: () => api,
}));
const scan: TaskScan = {
  id: 'scn_AAAAAAAAAAAAAAAAAAAAAA',
  state: 'completed',
  reason: '',
  from: 1800000000,
  to: 1800086400,
  kind: 'client_hits',
  call_kind: 'total',
  status: 'completed',
  signal: '',
  filter_revision: 1,
  coverage: 'complete',
  changed: false,
  truncated_reason: '',
  scanned_candidates: '257',
  model: '',
  candidates: '257',
  scanned: '257',
  matched: 119,
  rule_count: 2,
  created_at: 1800086400,
  updated_at: 1800086410,
  expires_at: 1800172800,
};
function pageResult(page: string, size: 10 | 20 | 50 | 100): TaskResults<Request> {
  const actual = Math.min(Number(page), Math.ceil(119 / size));
  const count = Math.min(size, 119 - (actual - 1) * size);
  return {
    scan,
    coverage: 'complete',
    page: String(actual),
    page_size: size,
    total_items: '119',
    total_pages: String(Math.ceil(119 / size)),
    items: Array.from(
      { length: count },
      (_, i) => ({ log_id: String((actual - 1) * size + i + 1) }) as Request,
    ),
  };
}
function View() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="location">{location.search}</output>
      <button onClick={() => navigate(-1)}>Browser back</button>
      <TaskScans<Request>
        kind="client_hits"
        canManage
        role="admin"
        scopeKey="synthetic-operator"
        filters={{ lookback_hours: 24, kind: 'total' }}
        renderRows={(items) =>
          items.map((item) => <div key={item.log_id}>Result {item.log_id}</div>)
        }
      />
    </>
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  api.recentTasks.mockResolvedValue([scan]);
  api.taskResults.mockImplementation(
    (_id: string, _kind: string, page: string, size: 10 | 20 | 50 | 100) =>
      Promise.resolve(pageResult(page, size)),
  );
  api.createTask.mockResolvedValue(scan);
  api.cancelTask.mockResolvedValue({ ...scan, state: 'cancelled' });
});
it('restores the selected scan and supports previous, next, sizes, numbered pages and browser back', async () => {
  const view = await renderWithProviders(<View />, {
    station: 'admin',
    role: 'admin',
    route: '/?audit_tab=clients&audit_scan=' + scan.id + '&audit_page=2&audit_size=20',
  });
  expect(await screen.findByText('119 items')).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '2' })).toHaveAttribute('aria-current', 'page'),
  );
  expect(screen.getByText('Result 21')).toBeVisible();
  await view.user.click(screen.getByRole('button', { name: 'Previous' }));
  expect(await screen.findByText('119 items')).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '1' })).toHaveAttribute('aria-current', 'page'),
  );
  expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
  await view.user.click(screen.getByRole('button', { name: 'Next' }));
  await screen.findByText('Result 21');
  await view.user.click(screen.getByRole('button', { name: '6' }));
  expect(await screen.findByText('119 items')).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '6' })).toHaveAttribute('aria-current', 'page'),
  );
  expect(screen.getByText('Result 119')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  await view.user.selectOptions(screen.getByLabelText('Items per page'), '50');
  expect(await screen.findByText('119 items')).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '1' })).toHaveAttribute('aria-current', 'page'),
  );
  expect(screen.getByTestId('location')).toHaveTextContent('audit_size=50');
  await view.user.click(screen.getByRole('button', { name: 'Browser back' }));
  expect(await screen.findByText('119 items')).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '6' })).toHaveAttribute('aria-current', 'page'),
  );
  expect(api.createTask).not.toHaveBeenCalled();
});
it('retains committed results while stopping a provisional scan', async () => {
  const active = { ...scan, state: 'running' as const };
  api.recentTasks.mockResolvedValue([
    active,
    { ...active, id: 'scn_BBBBBBBBBBBBBBBBBBBBBQ', kind: 'users' },
  ]);
  api.taskResults.mockImplementation(
    (_id: string, _kind: string, page: string, size: 10 | 20 | 50 | 100) =>
      Promise.resolve({ ...pageResult(page, size), scan: active }),
  );
  const view = await renderWithProviders(<View />, {
    station: 'admin',
    route: '/?audit_scan=' + scan.id,
  });
  await act(async () => {
    view.queryClient.setQueryData(['admin', 'session'], {
      admin: { username: 'synthetic-operator' },
    });
  });
  expect(await screen.findByText(/The search is running/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Start new scan' })).toBeDisabled();
  await view.user.click(screen.getByRole('button', { name: 'Stop scan' }));
  await waitFor(() =>
    expect(api.cancelTask).toHaveBeenCalledWith(scan.id, expect.any(AbortSignal)),
  );
  expect(api.cancelTask.mock.calls[0][1].aborted).toBe(false);
  expect(screen.getByText('Result 1')).toBeVisible();
});
it.each([
  ['detail', 404, 'not_found'],
  ['detail', 429, 'rate_limited'],
  ['list', 429, 'rate_limited'],
] as const)('does not keep polling a rejected %s read (%i)', async (path, status, code) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const active = { ...scan, state: 'running' as const, status: 'running' as const };
    const checking = path === 'list' ? api.recentTasks : api.taskResults;
    checking
      .mockResolvedValueOnce(path === 'list' ? [active] : { ...pageResult('1', 20), scan: active })
      .mockRejectedValueOnce(new ApiError(code, 'Status unavailable', status));
    const view = await renderWithProviders(<View />, {
      station: 'admin',
      route: '/?audit_scan=' + scan.id,
    });
    await screen.findByText('Result 1');
    await act(() => vi.advanceTimersByTimeAsync(2500));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    if (status === 404) {
      expect(screen.queryByText('Result 1')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Stop scan' })).not.toBeInTheDocument();
    } else {
      expect(screen.getByText('Result 1')).toBeVisible();
      expect(screen.getByText(/previous results/i)).toBeVisible();
    }
    await act(() => vi.advanceTimersByTimeAsync(8000));
    expect(checking).toHaveBeenCalledTimes(2);
    await view.user.click(retry);
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(checking).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Result 1')).toBeVisible();
    expect(api.createTask).not.toHaveBeenCalled();
    expect(api.cancelTask).not.toHaveBeenCalled();
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('retries the same creation token after an uncertain failure', async () => {
  api.recentTasks.mockResolvedValue([]);
  api.createTask.mockRejectedValueOnce(new ApiError('network_error', 'Connection interrupted', 0));
  const view = await renderWithProviders(<View />, { station: 'admin' });
  await act(async () => {
    view.queryClient.setQueryData(['admin', 'session'], {
      admin: { username: 'synthetic-operator' },
    });
  });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start new scan' })).toBeEnabled());
  await view.user.click(screen.getByRole('button', { name: 'Start new scan' }));
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByRole('button', { name: 'Start new scan' })).toBeDisabled();
  await view.user.click(retry);
  await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(2));
  expect(api.createTask.mock.calls[0][0]).toEqual(api.createTask.mock.calls[1][0]);
  expect(await screen.findByText('Result 1')).toBeVisible();
  expect(screen.getByTestId('location')).toHaveTextContent('audit_scan=' + scan.id);
});

it('does not select a late scan response after the administrator session is lost', async () => {
  api.recentTasks.mockResolvedValue([]);
  let complete!: (value: TaskScan) => void;
  api.createTask.mockImplementationOnce(
    () =>
      new Promise<TaskScan>((resolve) => {
        complete = resolve;
      }),
  );
  const view = await renderWithProviders(<View />, { station: 'admin' });
  await act(async () => {
    view.queryClient.setQueryData(['admin', 'session'], {
      admin: { username: 'synthetic-operator' },
    });
  });
  await view.user.click(await screen.findByRole('button', { name: 'Start new scan' }));
  await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(1));
  const signal = api.createTask.mock.calls[0][1] as AbortSignal;
  await act(async () => {
    view.queryClient.setQueryData(['admin', 'session'], null);
  });
  expect(signal.aborted).toBe(true);
  await act(async () => {
    complete(scan);
  });
  expect(screen.getByTestId('location')).not.toHaveTextContent('audit_scan');
  expect(screen.queryByText('Result 1')).not.toBeInTheDocument();
  expect(api.taskResults).not.toHaveBeenCalled();
});
