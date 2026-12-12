import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { DonationKeyCatalogFold } from './DonationKeyCatalogFold';
import { DonationUsesPanel } from './DonationUsesPanel';
import type { DonationKeyCatalogPage } from '@shared/operations/donationKeyCatalog';

const mocks = vi.hoisted(() => ({
  getUses: vi.fn(),
  reviewDonation: vi.fn(),
}));

vi.mock('@shared/operations/donationUses', async (original) => ({
  ...(await original<typeof import('@shared/operations/donationUses')>()),
  getDonationUses: mocks.getUses,
}));

vi.mock('@shared/operations/charity', async (original) => ({
  ...(await original<typeof import('@shared/operations/charity')>()),
  reviewPendingDonation: mocks.reviewDonation,
}));

function makeUseRow(id: string, keyId: string, head: string) {
  const ver = {
    credential_id: keyId,
    credential_version: '1',
    grant_revision: '1',
    status: 'pending' as const,
    review_note: '',
    reviewed_at: null,
    expected_review_revision: 'rev-' + id,
    discovery_source_id: '10',
    discovery_source_revision: '1',
    display_head: head,
    display_tail: '9999',
    review: { required: false, revision: null, material_available: true },
    discovery: null,
  };
  return {
    id,
    donation_id: '42',
    donation_key_id: keyId,
    endpoint_key_id: null,
    native_service: 'chat_completions' as const,
    enabled: true,
    discovery_enabled: true,
    revision: '1',
    approved: null,
    pending: ver,
    latest: ver,
    health: null,
    capabilities: {
      can_review: true,
      can_manage: false,
      can_reset_failures: false,
      can_discover: false,
      can_bind: false,
      unavailable_reason: null,
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Pending donation per-key model catalog viewer', () => {
  it('keeps same-named models on distinct revisions and labels the last successful result', async () => {
    const sources = ['2', '1'].map((revision, i) => ({
      scope: i ? 'approved' : 'pending',
      discovery_source_id: '501',
      discovery_source_revision: revision,
      discovery_state: i ? 'succeeded' : 'failed',
      discovered_count: 1,
    }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          sources,
          data: sources.map((s, i) => ({
            model_id: 'shared-model',
            display_name: 'shared-model',
            discovery_source_id: s.discovery_source_id,
            discovery_source_revision: s.discovery_source_revision,
            in_pending_discovery: i === 0,
            in_approved_discovery: i === 1,
            in_donor_manual: true,
            in_charity_manual: false,
          })),
          pagination: { page: '1', page_size: 20, total_items: '2', total_pages: '1' },
        }),
      ),
    );
    const view = await renderWithProviders(
      <DonationKeyCatalogFold role="admin" accountId="1" donationId="42" keyId="11" />,
      { station: 'admin', locale: 'zh', role: 'admin' },
    );
    await view.user.click(screen.getByText('查看该密钥涉及模型'));
    expect(await screen.findByText(/已保留上次的 1 个模型/)).toBeVisible();
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows[1]).toHaveTextContent(/shared-model.*#501 · v2.*本次待审拉取/);
    expect(rows[2]).toHaveTextContent(/shared-model.*#501 · v1.*已批入口拉取/);
  });
  it('loads lazily per key in dual-key review details without blocking outer review actions, and distinguishes all origin badges without marking manual-only models as verified', async () => {
    mocks.getUses.mockResolvedValue({
      data: [makeUseRow('101', '11', 'sk-keyA'), makeUseRow('102', '22', 'sk-keyB')],
      pagination: { page: '1', page_size: 100, total_items: '2', total_pages: '1' },
    });
    const catalogUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = new URL(String(input), 'http://admin.test');
        catalogUrls.push(url.pathname + url.search);
        if (url.pathname === '/admin/api/donations/42/keys/11/catalog') {
          const payload: DonationKeyCatalogPage = {
            sources: [
              {
                scope: 'pending',
                discovery_source_id: '501',
                discovery_source_revision: '3',
                discovery_state: 'succeeded',
                discovered_count: 2,
              },
              {
                scope: 'approved',
                discovery_source_id: '502',
                discovery_source_revision: '1',
                discovery_state: 'succeeded',
                discovered_count: 0,
              },
            ],
            data: [
              {
                model_id: 'anthropic/claude-opus-4-6-very-long-upstream-identifier',
                display_name: 'Claude Opus 4.6',
                in_pending_discovery: true,
                in_approved_discovery: false,
                in_donor_manual: true,
                in_charity_manual: false,
                discovery_source_id: '501',
              },
              {
                model_id: 'custom/donor-only-unverified',
                display_name: 'custom/donor-only-unverified',
                in_pending_discovery: false,
                in_approved_discovery: false,
                in_donor_manual: true,
                in_charity_manual: true,
              },
            ],
            pagination: { page: '1', page_size: 20, total_items: '2', total_pages: '1' },
          };
          return Response.json(payload);
        }
        if (url.pathname === '/admin/api/donations/42/keys/22/catalog') {
          const payload: DonationKeyCatalogPage = {
            sources: [
              {
                scope: 'pending',
                discovery_source_id: '601',
                discovery_source_revision: '1',
                discovery_state: 'failed',
              },
            ],
            data: [
              {
                model_id: 'deepseek/deepseek-r1-manual',
                display_name: 'DeepSeek R1 Manual',
                in_pending_discovery: false,
                in_approved_discovery: false,
                in_donor_manual: true,
                in_charity_manual: false,
              },
            ],
            pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
          };
          return Response.json(payload);
        }
        throw new Error('Unexpected fetch: ' + url.pathname);
      }),
    );

    const view = await renderWithProviders(
      <DonationUsesPanel role="admin" accountId="1" donationId="42" donationRevision="1" />,
      { station: 'admin', locale: 'zh', role: 'admin' },
    );

    // Outer review buttons stay immediately enabled; zero catalog calls before opening folds.
    expect(screen.getByRole('button', { name: '通过待审内容' })).toBeEnabled();
    expect(catalogUrls).toEqual([]);

    await view.user.click(screen.getByText('查看审核材料'));
    expect(await screen.findByText('sk-keyA…9999')).toBeVisible();
    expect(screen.getByText('sk-keyB…9999')).toBeVisible();
    expect(catalogUrls).toEqual([]);

    const folds = screen.getAllByText('查看该密钥涉及模型');
    expect(folds).toHaveLength(2);

    // Expand Key A's model catalog only
    await view.user.click(folds[0]!);
    await waitFor(() =>
      expect(catalogUrls).toEqual(['/admin/api/donations/42/keys/11/catalog?page=1&page_size=20']),
    );
    expect(await screen.findByText('已获取 2 个模型')).toBeVisible();
    expect(screen.getByText('已获取列表，没有可用的模型。')).toBeVisible();
    expect(screen.getByText(/本次待审版本 #501/)).toBeVisible();
    expect(screen.getByText(/既有已批版本 #502/)).toBeVisible();

    const tables = screen.getAllByRole('table', { name: '查看该密钥涉及模型' });
    const rowsA = within(tables[0]!).getAllByRole('row');
    expect(rowsA[1]).toHaveTextContent('anthropic/claude-opus-4-6-very-long-upstream-identifier');
    expect(rowsA[1]).toHaveTextContent('Claude Opus 4.6');
    expect(rowsA[1]).toHaveTextContent('#501');
    expect(rowsA[1]).toHaveTextContent('本次待审拉取');
    expect(rowsA[1]).toHaveTextContent('捐赠者手动添加');

    // Manual-only row must NOT have any discovery/verified badge!
    expect(rowsA[2]).toHaveTextContent('custom/donor-only-unverified');
    expect(rowsA[2]).toHaveTextContent('捐赠者手动添加');
    expect(rowsA[2]).toHaveTextContent('公益手动候选');
    expect(rowsA[2]).not.toHaveTextContent('本次待审拉取');
    expect(rowsA[2]).not.toHaveTextContent('已批入口拉取');

    // Expand Key B's model catalog: failed discovery still shows manual models!
    await view.user.click(folds[1]!);
    expect(await screen.findByText('最近拉取失败')).toBeVisible();
    expect(screen.getByText('手动登记的模型仍正常列出。')).toBeVisible();
    expect(screen.getByText('deepseek/deepseek-r1-manual')).toBeVisible();
    expect(screen.queryByText('sk-keyA-secret')).not.toBeInTheDocument();
  });

  it('lets a review-only steward read the steward catalog endpoint with search, pagination, and unknown/checking states', async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = new URL(String(input), 'http://user.test');
        requests.push(url.pathname + url.search);
        const q = url.searchParams.get('q') ?? '';
        const page = url.searchParams.get('page') ?? '1';
        const payload: DonationKeyCatalogPage = {
          sources: [
            {
              scope: 'pending',
              discovery_source_id: '77',
              discovery_source_revision: '1',
              discovery_state: q ? 'checking' : 'unknown',
            },
          ],
          data: q
            ? [
                {
                  model_id: 'openai/gpt-5.4-mini',
                  display_name: 'GPT-5.4 Mini',
                  in_pending_discovery: false,
                  in_approved_discovery: true,
                  in_donor_manual: false,
                  in_charity_manual: false,
                },
              ]
            : Array.from({ length: 20 }, (_, idx) => ({
                model_id: `vendor/model-p${page}-${idx + 1}`,
                display_name: `vendor/model-p${page}-${idx + 1}`,
                in_pending_discovery: true,
                in_approved_discovery: false,
                in_donor_manual: false,
                in_charity_manual: false,
              })),
          pagination: {
            page,
            page_size: 20,
            total_items: q ? '1' : '25',
            total_pages: q ? '1' : '2',
          },
        };
        return Response.json(payload);
      }),
    );

    const view = await renderWithProviders(
      <DonationKeyCatalogFold role="steward" accountId="9" donationId="88" keyId="33" />,
      { station: 'user', locale: 'en', role: 'level5' },
    );

    expect(requests).toEqual([]);
    await view.user.click(screen.getByText('View models for this key'));
    expect(await screen.findByText('Not fetched yet')).toBeVisible();
    expect(screen.getByText('vendor/model-p1-1')).toBeVisible();
    expect(requests.at(-1)).toBe('/api/steward/donations/88/keys/33/catalog?page=1&page_size=20');

    await view.user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('vendor/model-p2-1')).toBeVisible();
    expect(requests.at(-1)).toBe('/api/steward/donations/88/keys/33/catalog?page=2&page_size=20');

    const searchInput = screen.getByRole('searchbox', { name: 'Search models' });
    await view.user.type(searchInput, 'gpt-5.4');
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('openai/gpt-5.4-mini')).toBeVisible();
    expect(screen.getByText('Fetching')).toBeVisible();
    expect(screen.getByText('Approved discovery')).toBeVisible();
    expect(requests.at(-1)).toBe(
      '/api/steward/donations/88/keys/33/catalog?page=1&page_size=20&q=gpt-5.4',
    );
  });
});
