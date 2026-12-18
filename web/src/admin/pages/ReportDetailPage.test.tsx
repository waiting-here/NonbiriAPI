import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes, useLocation } from 'react-router';
import { renderWithProviders } from '../../../test/unit/support';
import { ReportDetailPage } from './ReportDetailPage';
import { ApiError } from '@shared/query/http';
import type { NumberedReportDetail, NumberedReportPage } from '../features/operations/reportPages';
import type {
  ReportCaseSummary,
  ReportDonationMatch,
  ReportTarget,
} from '../features/operations/reports';

const mocks = vi.hoisted(() => ({
  useAdminSession: vi.fn(),
  useReportDetailPage: vi.fn(),
  useReportTargetsPage: vi.fn(),
  useReportTargetDonationsPage: vi.fn(),
  approveReport: vi.fn(),
}));
vi.mock('../features/operations/reports', async (original) => ({
  ...(await original<typeof import('../features/operations/reports')>()),
  approveReport: mocks.approveReport,
}));

vi.mock('../data', async (loadOriginal) => ({
  ...(await loadOriginal<typeof import('../data')>()),
  useAdminSession: mocks.useAdminSession,
}));

vi.mock('../features/operations/reportPages', async (loadOriginal) => ({
  ...(await loadOriginal<typeof import('../features/operations/reportPages')>()),
  useReportDetailPage: mocks.useReportDetailPage,
  useReportTargetsPage: mocks.useReportTargetsPage,
  useReportTargetDonationsPage: mocks.useReportTargetDonationsPage,
}));

const caseId = `rpc_${'A'.repeat(22)}`;
const targetId = `rpt_${'A'.repeat(22)}`;
const summary: ReportCaseSummary = {
  id: caseId,
  status: 'approved',
  progress_state: 'complete',
  connector_type: 'openai-compatible',
  canonical_base_url: 'https://api.example.test/v1',
  material_version: '1',
  target_version: '1',
  deadline: 2,
  counts: {
    materials: '1',
    targets: '1',
    distinct_owners: '1',
    processed: '1',
    deleted: '0',
    released: '0',
  },
  retry: null,
  created_at: 1,
  terminal_at: 2,
};
const target: ReportTarget = {
  id: targetId,
  target_seq: '7',
  state: 'released',
  endpoint_key_id: null,
  key_ref: 'A'.repeat(43),
  owner: null,
  endpoint: {
    connector_type: 'openai-compatible',
    canonical_base_url: 'https://api.example.test/v1',
    display_head: 'head',
    display_tail: 'tail',
  },
  discovered_version: '1',
  decided_version: '2',
  donation_match_count: '1',
  created_at: 1,
  updated_at: 2,
};
const donation: ReportDonationMatch = {
  donation_id: '7',
  donation_key_id: '8',
  donation_status: 'deleted',
  key_state: 'ended',
  expires_at: 10,
  ended_reason: 'account_deleted',
  ended_at: 11,
};
const detail: NumberedReportDetail = {
  ...summary,
  materials: { data: [], next_cursor: null },
  materials_pagination: { page: '2', page_size: 50, total_items: '51', total_pages: '2' },
  decision: null,
};
const targets: NumberedReportPage<ReportTarget> = {
  data: [target],
  next_cursor: null,
  pagination: { page: '3', page_size: 10, total_items: '21', total_pages: '3' },
};
const donations: NumberedReportPage<ReportDonationMatch> = {
  data: [donation],
  next_cursor: null,
  pagination: { page: '4', page_size: 100, total_items: '301', total_pages: '4' },
};

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

beforeEach(() => {
  mocks.useAdminSession.mockReturnValue({
    data: { admin: { username: 'operator' } },
    error: null,
    isPending: false,
  });
  mocks.useReportDetailPage.mockReturnValue({
    data: detail,
    error: null,
    isPending: false,
    isFetching: false,
    refetch: vi.fn(),
  });
  mocks.useReportTargetsPage.mockReturnValue({
    data: targets,
    error: null,
    isPending: false,
    isFetching: false,
    refetch: vi.fn(),
  });
  mocks.useReportTargetDonationsPage.mockReturnValue({
    data: donations,
    error: null,
    isPending: false,
    isFetching: false,
    refetch: vi.fn(),
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('ReportDetailPage numbered nested pagination', () => {
  it('approves through one consequence dialog while retaining the authoritative versions', async () => {
    mocks.useReportDetailPage.mockReturnValue({
      data: { ...detail, status: 'pending_review' },
      error: null,
      isPending: false,
      isFetching: false,
      refetch: vi.fn(),
    });
    mocks.approveReport.mockResolvedValue({ ...summary, status: 'approved_processing' });
    const view = await renderWithProviders(
      <Routes>
        <Route path="/reports/:caseId" element={<ReportDetailPage />} />
      </Routes>,
      { station: 'admin', role: 'admin', route: `/reports/${caseId}` },
    );
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'operator' } });
    const reason = screen.getByRole('textbox', { name: 'Reason' });
    expect(reason).toBeRequired();
    await view.user.type(reason, 'Reviewed the evidence');
    await view.user.click(screen.getByRole('button', { name: 'Approve deletion' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    expect(within(dialog).getByText('Reviewed the evidence')).toBeInTheDocument();
    expect(mocks.approveReport).not.toHaveBeenCalled();
    await view.user.click(within(dialog).getByRole('button', { name: 'Approve deletion' }));
    await waitFor(() => expect(mocks.approveReport).toHaveBeenCalledTimes(1));
    expect(mocks.approveReport.mock.calls[0].slice(0, 2)).toEqual([
      caseId,
      {
        expected_material_version: detail.material_version,
        expected_target_version: detail.target_version,
        reason: 'Reviewed the evidence',
        confirmation: true,
      },
    ]);
  });
  it('keeps a deep-linked nested page while the first session read is pending', async () => {
    mocks.useAdminSession.mockReturnValue({ data: undefined, error: null, isPending: true });
    const content = () => (
      <Routes>
        <Route
          path="/reports/:caseId"
          element={
            <>
              <ReportDetailPage />
              <LocationProbe />
            </>
          }
        />
      </Routes>
    );
    const view = await renderWithProviders(content(), {
      station: 'admin',
      role: 'admin',
      route: `/reports/${caseId}?materials_page=2&materials_page_size=50&lineage_target=${targetId}&lineage_page=4&lineage_page_size=100`,
    });
    expect(mocks.useReportDetailPage).not.toHaveBeenCalled();
    mocks.useAdminSession.mockReturnValue({
      data: { admin: { username: 'operator' } },
      error: null,
      isPending: false,
    });
    view.rerender(content());
    await waitFor(() =>
      expect(mocks.useReportDetailPage).toHaveBeenCalledWith('operator', caseId, '2', 50, true),
    );
    expect(mocks.useReportTargetDonationsPage).toHaveBeenCalledWith(
      'operator',
      caseId,
      targetId,
      '4',
      100,
      true,
    );
    expect(screen.getByTestId('location')).toHaveTextContent('materials_page=2');
    await view.user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).not.toContain('lineage_'),
    );
    expect(screen.getByTestId('location')).toHaveTextContent('materials_page=2');
  });

  it('immediately hides cached materials and review controls when a nested query loses authority', async () => {
    mocks.useReportTargetsPage.mockReturnValue({
      data: targets,
      error: new ApiError('forbidden', 'Denied', 403),
      isPending: false,
      isFetching: false,
      refetch: vi.fn(),
    });
    await renderWithProviders(
      <Routes>
        <Route path="/reports/:caseId" element={<ReportDetailPage />} />
      </Routes>,
      { station: 'admin', role: 'admin', route: `/reports/${caseId}` },
    );
    expect(screen.queryByText(summary.canonical_base_url)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /approve deletion/i })).not.toBeInTheDocument();
  });

  it('restores a denied report only after an explicit retry reads fresh authority', async () => {
    const data = { ...detail, status: 'pending_review' as const };
    mocks.useReportDetailPage.mockReturnValue({
      data,
      error: null,
      isPending: false,
      isFetching: false,
      refetch: vi.fn().mockResolvedValue({ data, error: null }),
    });
    let targetError: ApiError | null = null;
    let release!: () => void;
    const restored = new Promise<void>((resolve) => {
      release = resolve;
    });
    const refetch = vi
      .fn()
      .mockResolvedValueOnce({ error: new ApiError('unavailable', 'Offline', 503) })
      .mockImplementationOnce(async () => {
        await restored;
        targetError = null;
        return { data: targets, error: null };
      });
    mocks.useReportTargetsPage.mockImplementation(() => ({
      data: targets,
      error: targetError,
      isPending: false,
      isFetching: false,
      refetch,
    }));
    const content = () => (
      <Routes>
        <Route path="/reports/:caseId" element={<ReportDetailPage />} />
      </Routes>
    );
    const view = await renderWithProviders(content(), {
      station: 'admin',
      role: 'admin',
      route: `/reports/${caseId}`,
    });
    const session = { admin: { username: 'operator' } };
    view.queryClient.setQueryData(['admin', 'session'], session);
    await view.user.type(screen.getByRole('textbox', { name: 'Reason' }), 'Private review draft');
    targetError = new ApiError('forbidden', 'Denied', 403);
    view.rerender(content());
    expect(screen.queryByText(summary.canonical_base_url)).not.toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(summary.canonical_base_url)).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Reason' })).not.toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.queryByText(summary.canonical_base_url)).not.toBeInTheDocument();
    await act(async () => release());
    expect(await screen.findByRole('textbox', { name: 'Reason' })).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Approve deletion' })).toBeVisible();
    expect(view.queryClient.getQueryData(['admin', 'session'])).toEqual(session);
  });

  it('keeps materials, targets, and lineage query identities separate', async () => {
    const view = await renderWithProviders(
      <Routes>
        <Route
          path="/reports/:caseId"
          element={
            <>
              <ReportDetailPage />
              <LocationProbe />
            </>
          }
        />
      </Routes>,
      {
        station: 'admin',
        role: 'admin',
        route: `/reports/${caseId}?materials_page=2&materials_page_size=50&targets_page=3&targets_page_size=10&lineage_target=${targetId}&lineage_page=4&lineage_page_size=100`,
      },
    );
    expect(mocks.useReportDetailPage).toHaveBeenCalledWith('operator', caseId, '2', 50, true);
    expect(mocks.useReportTargetsPage).toHaveBeenCalledWith('operator', caseId, '3', 10, true);
    expect(mocks.useReportTargetDonationsPage).toHaveBeenCalledWith(
      'operator',
      caseId,
      targetId,
      '4',
      100,
      true,
    );
    expect(screen.getAllByRole('combobox')).toHaveLength(3);
    expect(document.querySelectorAll('[aria-busy="false"]')).toHaveLength(3);
    const opening = screen.getByRole('button', { name: /open lineage/i });
    await view.user.click(opening);
    expect(screen.getByRole('heading', { name: 'Donation lineage' })).toHaveFocus();
    expect(screen.getByTestId('location')).toHaveTextContent(
      `materials_page=2&materials_page_size=50&targets_page=3&targets_page_size=10&lineage_target=${targetId}&lineage_page=4&lineage_page_size=100`,
    );
    await view.user.click(screen.getByRole('button', { name: 'Close' }));
    expect(opening).toHaveFocus();
    expect(screen.getByTestId('location')).not.toHaveTextContent('lineage_');
    await view.user.click(opening);
    expect(screen.getByRole('heading', { name: 'Donation lineage' })).toHaveFocus();
    expect(screen.getByTestId('location')).toHaveTextContent(
      // Closing removes the deep link. A new visit uses the saved list preference.
      'lineage_page=1&lineage_page_size=20',
    );
  });

  it('opens a different lineage at the first page and returns to its button', async () => {
    const otherId = `rpt_${'B'.repeat(21)}g`;
    const view = await renderWithProviders(
      <Routes>
        <Route
          path="/reports/:caseId"
          element={
            <>
              <ReportDetailPage />
              <LocationProbe />
            </>
          }
        />
      </Routes>,
      {
        station: 'admin',
        role: 'admin',
        route: `/reports/${caseId}?lineage_target=${otherId}&lineage_page=4&lineage_page_size=100`,
      },
    );
    const opening = screen.getByRole('button', { name: /open lineage/i });
    await view.user.click(opening);
    expect(screen.getByTestId('location')).toHaveTextContent(
      `lineage_target=${targetId}&lineage_page=1&lineage_page_size=100`,
    );
    await view.user.click(screen.getByRole('button', { name: 'Close' }));
    expect(opening).toHaveFocus();
  });

  it('keeps only the pending page status in each list during a page turn', async () => {
    for (const [read, data] of [
      [mocks.useReportDetailPage, detail],
      [mocks.useReportTargetsPage, targets],
      [mocks.useReportTargetDonationsPage, donations],
    ] as const) {
      read.mockReturnValue({
        data,
        isPending: false,
        isFetching: true,
        isPlaceholderData: true,
        error: null,
        refetch: vi.fn(),
      });
    }
    await renderWithProviders(
      <Routes>
        <Route path="/reports/:caseId" element={<ReportDetailPage />} />
      </Routes>,
      {
        station: 'admin',
        role: 'admin',
        route: `/reports/${caseId}?lineage_target=${targetId}&lineage_page=3`,
      },
    );
    for (const name of ['Materials', 'Targets', 'Donation lineage']) {
      const list = within(screen.getByRole('group', { name }));
      expect(list.getByRole('status')).toBeVisible();
      expect(list.queryByRole('combobox')).not.toBeInTheDocument();
      expect(list.queryByRole('button')).not.toBeInTheDocument();
    }
  });

  it('restores a lineage target from the URL even when the target page has no matching row', async () => {
    mocks.useReportTargetsPage.mockReturnValue({
      data: { ...targets, data: [] },
      error: null,
      isPending: false,
      isFetching: false,
      refetch: vi.fn(),
    });
    await renderWithProviders(
      <Routes>
        <Route
          path="/reports/:caseId"
          element={
            <>
              <ReportDetailPage />
              <LocationProbe />
            </>
          }
        />
      </Routes>,
      {
        station: 'admin',
        role: 'admin',
        route: `/reports/${caseId}?lineage_target=${targetId}&lineage_page=2&lineage_page_size=20`,
      },
    );
    expect(screen.getAllByText(new RegExp(targetId)).length).toBeGreaterThan(0);
    expect(mocks.useReportTargetDonationsPage).toHaveBeenCalledWith(
      'operator',
      caseId,
      targetId,
      '2',
      20,
      true,
    );
  });
});
