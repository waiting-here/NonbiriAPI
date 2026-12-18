import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@shared/query/http';
import { renderWithProviders } from '../../../test/unit/support';
import type { DonationUse } from '@shared/operations/donationUses';
import { donationUseBatches } from '@shared/operations/useDonationUses';
import { DonationKeyUseControls } from './DonationKeyUseControls';

const mocks = vi.hoisted(() => ({ get: vi.fn(), mutate: vi.fn() }));
vi.mock('@shared/operations/donationUses', async (original) => ({
  ...(await original<typeof import('@shared/operations/donationUses')>()),
  getDonationUses: mocks.get,
  mutateDonationUse: mocks.mutate,
}));
const version = {
  credential_id: '8',
  credential_version: '1',
  grant_revision: '1',
  status: 'approved',
  review_note: '',
  reviewed_at: null,
  expected_review_revision: null,
  discovery_source_id: '51',
  discovery_source_revision: '1',
  display_head: 'head',
  display_tail: 'tail',
  review: { required: false, revision: null, material_available: true },
  discovery: null,
} as const;
const row = (id: string, enabled = true): DonationUse => ({
  id,
  donation_id: '3',
  donation_key_id: '4',
  endpoint_key_id: '5',
  native_service: id === '6' ? 'chat_completions' : 'responses',
  enabled,
  discovery_enabled: false,
  revision: '9',
  approved: version,
  pending: { ...version, status: 'pending' },
  latest: version,
  health: null,
  capabilities: {
    can_review: false,
    can_manage: true,
    can_reset_failures: false,
    can_discover: false,
    can_bind: false,
    unavailable_reason: null,
  },
});
async function setup(rows: DonationUse[]) {
  mocks.get.mockImplementation(async () => ({
    data: rows,
    pagination: { page: '1', page_size: 100, total_items: String(rows.length), total_pages: '1' },
  }));
  mocks.mutate.mockReset().mockResolvedValue({});
  const view = await renderWithProviders(
    <DonationKeyUseControls role="owner" accountId="1" donationId="3" donationKeyId="4" />,
    { station: 'user', role: 'user' },
  );
  view.queryClient.setQueryData(['user', 'session'], {
    user: { id: '1', username: 'owner', effective_level: 1 },
  });
  await screen.findByRole('button', { name: 'Pause sharing' });
  return view;
}
describe('key-wide sharing controls', () => {
  it('keeps a working group usable while another group is offline and retries only the failed read', async () => {
    const ids = ['4', '5', '6', '7', '8', '9', '10'];
    const batches = donationUseBatches(ids);
    let offline = true;
    const paused = new Set<string>();
    const reads: string[][] = [];
    mocks.get.mockImplementation(
      async (_role, _donation, _page, _size, _state, _signal, selected: string[]) => {
        reads.push(selected);
        if (selected.includes('4') && offline)
          throw new ApiError('service_unavailable', 'Retry', 503);
        const data = selected
          .map((id) => ({
            ...row('8' + id, !paused.has('8' + id)),
            donation_key_id: id,
          }))
          .reverse();
        return {
          data,
          pagination: {
            page: '1',
            page_size: 100,
            total_items: String(data.length),
            total_pages: '1',
          },
        };
      },
    );
    mocks.mutate.mockReset().mockImplementation(async (_role, _donation, id, _action, input) => {
      if (input.enabled) paused.delete(id);
      else paused.add(id);
      return {};
    });
    const view = await renderWithProviders(
      <>
        {ids.map((id) => (
          <section aria-label={'Member ' + id} key={id}>
            <DonationKeyUseControls
              role="owner"
              accountId="1"
              donationId="3"
              donationKeyId={id}
              useBatch={batches.get(id)}
            />
          </section>
        ))}
      </>,
      { station: 'user', role: 'user' },
    );
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '1', username: 'owner', effective_level: 1 },
    });
    const member = (id: string) => within(screen.getByRole('region', { name: 'Member ' + id }));
    const retry = await member('5').findByRole('button', { name: 'Retry' });
    expect(member('4').queryByRole('button', { name: 'Pause sharing' })).toBeNull();
    expect(reads).toEqual([
      ['4', '5', '6', '7', '8'],
      ['9', '10'],
    ]);
    await view.user.click(await member('9').findByRole('button', { name: 'Pause sharing' }));
    await waitFor(() =>
      expect(member('9').getByRole('button', { name: 'Resume sharing' })).toBeEnabled(),
    );
    expect(member('10').getByRole('button', { name: 'Pause sharing' })).toBeEnabled();
    expect([...paused]).toEqual(['89']);
    expect(reads).toEqual([
      ['4', '5', '6', '7', '8'],
      ['9', '10'],
      ['9', '10'],
    ]);
    await view.user.click(member('9').getByRole('button', { name: 'Resume sharing' }));
    await waitFor(() =>
      expect(member('9').getByRole('button', { name: 'Pause sharing' })).toBeEnabled(),
    );
    expect([...paused]).toEqual([]);
    expect(reads.at(-1)).toEqual(['9', '10']);
    offline = false;
    await view.user.click(retry);
    await member('4').findByRole('button', { name: 'Pause sharing' });
    expect(member('8').getByRole('button', { name: 'Pause sharing' })).toBeEnabled();
    expect(reads.at(-1)).toEqual(['4', '5', '6', '7', '8']);
    expect(reads).toHaveLength(5);
    expect(mocks.mutate.mock.calls.map((call) => [call[2], call[4].enabled])).toEqual([
      ['89', false],
      ['89', true],
    ]);
  });
  it('pauses only active services and resumes a partially completed action without repeating confirmed writes', async () => {
    const rows = [
      row('6'),
      row('7'),
      { ...row('8', false), native_service: 'embeddings' as const },
    ];
    const view = await setup(rows);
    let lost = true;
    mocks.mutate.mockImplementation(async (_role, _donation, id) => {
      if (id === '7' && lost) {
        lost = false;
        throw new ApiError('network_error', 'Response lost', 0);
      }
      rows.find((entry) => entry.id === id)!.enabled = false;
      return {};
    });
    await view.user.click(screen.getByRole('button', { name: 'Pause sharing' }));
    await screen.findByText('Saved.');
    expect(mocks.mutate.mock.calls.map((call) => call[2])).toEqual(['6', '7', '7']);
    expect(mocks.mutate.mock.calls[0]![4]).toEqual({ expected_revision: '9', enabled: false });
    expect(mocks.mutate.mock.calls[1]!.slice(2, 6)).toEqual(
      mocks.mutate.mock.calls[2]!.slice(2, 6),
    );
    expect(mocks.mutate.mock.calls.some((call) => call[2] === '8')).toBe(false);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
  it('keeps uncertain withdrawal recovery inside the single key confirmation', async () => {
    const view = await setup([row('6')]);
    let attempts = 0;
    mocks.mutate.mockImplementation(async () => {
      if (++attempts < 3) throw new ApiError('network_error', 'Response lost', 0);
      return {};
    });
    await view.user.click(screen.getByRole('button', { name: 'Withdraw pending content' }));
    const dialog = await screen.findByRole('alertdialog');
    await view.user.click(within(dialog).getByRole('button', { name: 'Withdraw pending content' }));
    await view.user.click(
      await within(dialog).findByRole('button', { name: 'Check saved result' }),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(mocks.mutate).toHaveBeenCalledTimes(3);
    expect(mocks.mutate.mock.calls[0]!.slice(2, 6)).toEqual(
      mocks.mutate.mock.calls[2]!.slice(2, 6),
    );
  });
});

it.each(['owner', 'admin', 'steward'] as const)(
  'releases authorized service waits directly for %s without resetting failures',
  async (role) => {
    mocks.mutate.mockReset().mockResolvedValue({});
    const approved = {
      ...row('6'),
      capabilities: { ...row('6').capabilities, can_reset_failures: true },
    };
    mocks.get.mockResolvedValue({
      data: [approved, row('7')],
      pagination: { page: '1', page_size: 100, total_items: '2', total_pages: '1' },
    });
    const view = await renderWithProviders(
      <DonationKeyUseControls role={role} accountId="1" donationId="3" donationKeyId="4" />,
      { station: role === 'admin' ? 'admin' : 'user', role: role === 'admin' ? 'admin' : 'user' },
    );
    view.queryClient.setQueryData(
      role === 'admin' ? ['admin', 'session'] : ['user', 'session'],
      role === 'admin'
        ? { admin: { username: 'fixture' } }
        : { user: { id: '1', username: 'fixture', effective_level: role === 'steward' ? 6 : 1 } },
    );
    await view.user.click(await screen.findByRole('button', { name: 'Release rate limit' }));
    await screen.findByText('Saved.');
    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(mocks.mutate.mock.calls[0]!.slice(0, 5)).toEqual([
      role,
      '3',
      '6',
      'release_rate_limit',
      { expected_revision: '9' },
    ]);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  },
);
