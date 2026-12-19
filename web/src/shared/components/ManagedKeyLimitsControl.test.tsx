import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { charityKeys, type ManagedDonationKey } from '@shared/operations/charity';
import { ApiError } from '@shared/query/http';
import { renderWithProviders } from '../../../test/unit/support';
import { ManagedKeyLimitsControl } from './ManagedKeyLimitsControl';

const { patch } = vi.hoisted(() => ({ patch: vi.fn() }));
vi.mock('@shared/operations/charity', async (original) => ({
  ...(await original<typeof import('@shared/operations/charity')>()),
  patchManagedDonationKey: patch,
}));

const item: ManagedDonationKey = {
  id: '11',
  endpoint_key_id: '21',
  key_limits_revision: '5',
  rate_limited_until: null,
  failure_disable_threshold: '10',
  smart_backoff: null,
  binding_count: '0',
  idle: true,
  display_head: 'head',
  display_tail: 'tail',
  safe_source: {
    kind: 'custom',
    base_url: 'https://example.test/v1',
    connector_type: 'openai-compatible',
  },
  physical_enabled: true,
  charity_state: 'available',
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
  streak: { generation: '1', count: '0', failure_disabled: false },
  ended_reason: null,
  safe_note: '',
  max_concurrency: 2,
  max_rpm: 30,
};
const donation = { id: '1', revision: '7', status: 'approved' };
type Authority = { item: ManagedDonationKey; donation: typeof donation };
const authorityKey = [...charityKeys.root('admin'), 'limits-authority'] as const;

function QueryBackedLimits({ load }: { load: () => Promise<Authority> }) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: authorityKey,
    queryFn: load,
    initialData: { item, donation },
    staleTime: Infinity,
    retry: false,
  });
  return (
    <ManagedKeyLimitsControl
      {...query.data}
      role="admin"
      refresh={async () => {
        await client.invalidateQueries({ queryKey: authorityKey }, { throwOnError: true });
        const current = client.getQueryData<Authority>(authorityKey)!;
        return { item: current.item, donationRevision: current.donation.revision };
      }}
    />
  );
}

async function setup(
  refresh = vi.fn().mockResolvedValue({ item, donationRevision: donation.revision }),
  value = item,
) {
  const props = { item: value, donation, role: 'admin' as const, refresh };
  const result = await renderWithProviders(<ManagedKeyLimitsControl {...props} />, {
    station: 'admin',
  });
  result.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
  return { ...result, refresh, props };
}

describe('managed shared key limits', () => {
  it('keeps an unfinished queue limit distinct from clearing a saved cap', async () => {
    patch.mockReset().mockResolvedValue(undefined);
    const { user } = await setup(undefined, {
      ...item,
      concurrency_overflow: 'queue',
      concurrency_queue_limit: 7,
    });
    const save = screen.getByRole('button', { name: 'Save shared limits' });
    const input = screen.getByLabelText('Concurrency queue limit');
    await user.clear(input);
    await user.type(input, '1e');
    expect(save).toBeDisabled();
    expect(input).toHaveValue('1e');
    expect(input).toHaveAccessibleDescription(/2,147,483,647/);
    expect(patch).not.toHaveBeenCalled();
    await user.clear(input);
    await user.click(save);
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]?.[3]).toEqual({
      expected_revision: '7',
      expected_key_limits_revision: '5',
      concurrency_queue_limit: 0,
    });
  });
  it('saves queue-only changes with both revisions and keeps the other mode unchanged', async () => {
    patch.mockReset().mockResolvedValue(undefined);
    const { user } = await setup();
    await user.selectOptions(screen.getByLabelText('When concurrency is full'), 'queue');
    await user.clear(screen.getByLabelText('Concurrency queue limit'));
    await user.type(screen.getByLabelText('Concurrency queue limit'), '9');
    await user.click(screen.getByRole('button', { name: 'Save shared limits' }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]?.[3]).toEqual({
      expected_revision: '7',
      expected_key_limits_revision: '5',
      concurrency_overflow: 'queue',
      concurrency_queue_limit: 9,
    });
  });
  it('keeps an invalid queue draft when reject is selected and omits it from the patch', async () => {
    patch.mockReset().mockResolvedValue(undefined);
    const { user } = await setup();
    const mode = screen.getByLabelText('When concurrency is full');
    await user.selectOptions(mode, 'queue');
    const field = screen.getByLabelText('Concurrency queue limit');
    await user.clear(field);
    await user.type(field, '2147483648');
    const save = screen.getByRole('button', { name: 'Save shared limits' });
    expect(save).toBeDisabled();
    await user.selectOptions(mode, 'reject');
    await user.selectOptions(mode, 'queue');
    expect(screen.getByLabelText('Concurrency queue limit')).toHaveValue('2147483648');
    await user.selectOptions(mode, 'reject');
    const rpm = screen.getByRole('textbox', { name: 'Maximum RPM' });
    await user.clear(rpm);
    await user.type(rpm, '20');
    await user.click(save);
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]?.[3]).toEqual({
      expected_revision: '7',
      expected_key_limits_revision: '5',
      max_rpm: 20,
    });
  });
  it('explains when both editors made the same changes and nothing remains to save', async () => {
    patch.mockReset();
    const { user } = await setup(
      vi.fn().mockResolvedValue({
        item: { ...item, key_limits_revision: '8', max_rpm: 73 },
        donationRevision: '9',
      }),
    );
    fireEvent.change(screen.getByLabelText('Maximum RPM'), { target: { value: '73' } });
    await user.click(screen.getByRole('button', { name: 'Refresh and keep input' }));
    expect(
      await screen.findByText('Your input matches the latest settings. Nothing to save.'),
    ).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Save shared limits' })).toBeDisabled();
    expect(patch).not.toHaveBeenCalled();
  });
  it('keeps the no-change confirmation when the page publishes the just-loaded revision', async () => {
    const next = { ...item, key_limits_revision: '6', max_rpm: 73 };
    const refresh = vi.fn().mockResolvedValue({ item: next, donationRevision: '8' });
    const { user, props, rerender } = await setup(refresh);
    await user.click(screen.getByRole('button', { name: 'Refresh and keep input' }));
    const actual = await screen.findByText(
      'Your input matches the latest settings. Nothing to save.',
    );
    expect(actual).toHaveFocus();
    rerender(
      <ManagedKeyLimitsControl
        {...props}
        item={{ ...next }}
        donation={{ ...donation, revision: '8' }}
      />,
    );
    expect(actual).toHaveFocus();
    expect(screen.getByLabelText('Maximum RPM')).toHaveValue('73');
    rerender(
      <ManagedKeyLimitsControl
        {...props}
        item={{ ...next, key_limits_revision: '7', max_rpm: 80 }}
        donation={{ ...donation, revision: '9' }}
      />,
    );
    expect(actual).not.toBeInTheDocument();
    expect(screen.getByLabelText('Maximum RPM')).toHaveValue('80');
  });
  it('adopts remote RPM and queue without sending them back', async () => {
    patch.mockReset().mockResolvedValue(undefined);
    const fresh = {
      ...item,
      key_limits_revision: '6',
      max_rpm: 73,
      rpm_overflow: 'queue',
      rpm_queue_limit: 14,
    };
    const refresh = vi.fn().mockResolvedValue({ item: fresh, donationRevision: '8' });
    const { user } = await setup(refresh);
    const c = screen.getByLabelText('Maximum concurrency');
    fireEvent.change(c, { target: { value: '06' } });
    await user.click(screen.getByRole('button', { name: 'Refresh and keep input' }));
    expect(c).toHaveValue('06');
    expect(screen.getByLabelText('Maximum RPM')).toHaveValue('73');
    expect(screen.getByLabelText('RPM queue limit')).toHaveValue('14');
    expect(screen.queryByRole('button', { name: 'Use saved value' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save shared limits' }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]?.[3]).toEqual({
      expected_revision: '8',
      expected_key_limits_revision: '6',
      max_concurrency: 6,
    });
  });

  it('keeps a queue decision pending through a second refresh and can take the complete saved group', async () => {
    patch.mockReset().mockResolvedValue(undefined);
    const fresh = {
      ...item,
      key_limits_revision: '6',
      max_concurrency: 8,
      concurrency_overflow: 'queue',
      concurrency_queue_limit: 7,
    };
    const refresh = vi.fn().mockResolvedValue({ item: fresh, donationRevision: '8' });
    const { user } = await setup(refresh);
    const c = screen.getByLabelText('Maximum concurrency'),
      r = screen.getByLabelText('Maximum RPM');
    fireEvent.change(c, { target: { value: '5' } });
    fireEvent.change(r, { target: { value: '44' } });
    const reread = screen.getByRole('button', { name: 'Refresh and keep input' });
    const save = screen.getByRole('button', { name: 'Save shared limits' });
    await user.click(reread);
    const group = await screen.findByRole('group', { name: 'Choose concurrency settings' });
    expect(
      screen.getByText(
        'These settings changed in both versions. Choose which to keep before saving.',
      ),
    ).toHaveFocus();
    await user.tab();
    expect(within(group).getByRole('button', { name: 'Use saved value' })).toHaveFocus();
    expect(group).toHaveTextContent('Queue limit: 7');
    expect(group).toHaveTextContent('Reject request');
    expect(save).toBeDisabled();
    refresh.mockResolvedValue({
      item: { ...fresh, key_limits_revision: '8', concurrency_queue_limit: 9 },
      donationRevision: '9',
    });
    await user.click(reread);
    expect(save).toBeDisabled();
    expect(group).toHaveTextContent('Queue limit: 9');
    expect(c).toHaveValue('5');
    await user.click(within(group).getByRole('button', { name: 'Use saved value' }));
    expect(screen.getByText('Latest settings loaded. Your edits are still here.')).toHaveFocus();
    expect(c).toHaveValue('8');
    expect(screen.getByLabelText('Concurrency queue limit')).toHaveValue('9');
    expect(r).toHaveValue('44');
    expect(patch).not.toHaveBeenCalled();
    await user.click(save);
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]?.[3]).toEqual({
      expected_revision: '9',
      expected_key_limits_revision: '8',
      max_rpm: 44,
    });
  });
  it('uses revisions from an asynchronous query reread without a manual rerender', async () => {
    patch.mockReset().mockResolvedValue(undefined);
    const load = vi.fn(async () => {
      const response = new Response(
        JSON.stringify({
          item: { ...item, key_limits_revision: '6', max_rpm: 40 },
          donation: { ...donation, revision: '8' },
        }),
        { headers: { 'Content-Type': 'application/json' } },
      );
      return (await response.json()) as Authority;
    });
    const view = await renderWithProviders(<QueryBackedLimits load={load} />, { station: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Maximum RPM' }), {
      target: { value: '90' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh and keep input' }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    const choose = await screen.findByRole('button', { name: 'Keep my edits' });
    expect(screen.getByRole('button', { name: 'Save shared limits' })).toBeDisabled();
    fireEvent.click(choose);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save shared limits' })).toBeEnabled(),
    );
    expect(screen.getByRole('textbox', { name: 'Maximum RPM' })).toHaveValue('90');
    fireEvent.click(screen.getByRole('button', { name: 'Save shared limits' }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]?.[3]).toEqual({
      expected_revision: '8',
      expected_key_limits_revision: '6',
      max_rpm: 90,
    });
  });

  it('uses the successful asynchronous reread as the clean baseline for a later save', async () => {
    patch.mockReset().mockResolvedValue(undefined);
    const load = vi.fn<() => Promise<Authority>>().mockResolvedValue({
      item: { ...item, key_limits_revision: '6', max_rpm: 60 },
      donation: { ...donation, revision: '8' },
    });
    const view = await renderWithProviders(<QueryBackedLimits load={load} />, { station: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Maximum RPM' }), {
      target: { value: '60' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save shared limits' }));
    await screen.findByText('Shared limits saved.');
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Maximum RPM' })).toBeEnabled());
    expect(screen.getByRole('textbox', { name: 'Maximum RPM' })).toHaveValue('60');
    expect(screen.getByRole('button', { name: 'Save shared limits' })).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Maximum RPM' }), {
      target: { value: '90' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save shared limits' }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls[1]?.[3]).toEqual({
      expected_revision: '8',
      expected_key_limits_revision: '6',
      max_rpm: 90,
    });
  });

  it('keeps a failed asynchronous reread read only, then retries only the read and adopts its revisions', async () => {
    patch.mockReset().mockResolvedValue(undefined);
    const load = vi
      .fn<() => Promise<Authority>>()
      .mockRejectedValueOnce(new Error('Read unavailable'))
      .mockResolvedValue({
        item: { ...item, key_limits_revision: '6', max_rpm: 60 },
        donation: { ...donation, revision: '8' },
      });
    const view = await renderWithProviders(<QueryBackedLimits load={load} />, { station: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Maximum RPM' }), {
      target: { value: '60' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save shared limits' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByRole('textbox', { name: 'Maximum RPM' })).toBeDisabled();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Maximum RPM' })).toBeEnabled());
    expect(load).toHaveBeenCalledTimes(2);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('textbox', { name: 'Maximum RPM' })).toHaveValue('60');
    expect(screen.getByRole('button', { name: 'Save shared limits' })).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Maximum RPM' }), {
      target: { value: '90' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save shared limits' }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls[1]?.[3]).toEqual({
      expected_revision: '8',
      expected_key_limits_revision: '6',
      max_rpm: 90,
    });
  });

  it('follows authoritative updates while the form is clean without creating a pending edit', async () => {
    patch.mockReset();
    const { props, rerender } = await setup();
    rerender(
      <ManagedKeyLimitsControl
        {...props}
        donation={{ ...donation, revision: '8' }}
        item={{ ...item, key_limits_revision: '6', max_concurrency: 3, max_rpm: 40 }}
      />,
    );
    expect(screen.getByRole('textbox', { name: 'Maximum concurrency' })).toHaveValue('3');
    expect(screen.getByRole('textbox', { name: 'Maximum RPM' })).toHaveValue('40');
    expect(screen.getByRole('button', { name: 'Save shared limits' })).toBeDisabled();
    expect(patch).not.toHaveBeenCalled();
  });

  it('keeps both original revisions and unchanged fields out of a dirty save after a background update', async () => {
    patch.mockReset().mockResolvedValue(undefined);
    const { props, rerender } = await setup();
    fireEvent.change(screen.getByRole('textbox', { name: 'Maximum RPM' }), {
      target: { value: '90' },
    });
    rerender(
      <ManagedKeyLimitsControl
        {...props}
        donation={{ ...donation, revision: '8' }}
        item={{ ...item, key_limits_revision: '6', max_concurrency: 3, max_rpm: 40 }}
      />,
    );
    expect(screen.getByRole('textbox', { name: 'Maximum concurrency' })).toHaveValue('2');
    expect(screen.getByRole('textbox', { name: 'Maximum RPM' })).toHaveValue('90');
    fireEvent.click(screen.getByRole('button', { name: 'Save shared limits' }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]?.[3]).toEqual({
      expected_revision: '7',
      expected_key_limits_revision: '5',
      max_rpm: 90,
    });
  });

  it('submits only changed integer limits with both current revisions', async () => {
    patch.mockReset().mockResolvedValue(undefined);
    await setup();
    fireEvent.change(screen.getByRole('textbox', { name: 'Maximum concurrency' }), {
      target: { value: '4' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save shared limits' }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]?.slice(0, 4)).toEqual([
      'admin',
      '1',
      '11',
      { expected_revision: '7', expected_key_limits_revision: '5', max_concurrency: 4 },
    ]);
  });

  it('preserves a conflict draft across new revisions and requires explicit refresh before saving', async () => {
    patch
      .mockReset()
      .mockRejectedValueOnce(new ApiError('revision_conflict', 'Changed', 409))
      .mockResolvedValue(undefined);
    const { props, rerender, refresh } = await setup();
    fireEvent.change(screen.getByRole('textbox', { name: 'Maximum RPM' }), {
      target: { value: '90' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save shared limits' }));
    await screen.findByText(
      'Settings changed. Refresh to compare your draft with the latest values before saving.',
    );
    rerender(
      <ManagedKeyLimitsControl
        {...props}
        donation={{ ...donation, revision: '8' }}
        item={{ ...item, key_limits_revision: '6', max_rpm: 40 }}
      />,
    );
    expect(screen.getByRole('textbox', { name: 'Maximum RPM' })).toHaveValue('90');
    expect(screen.getByRole('button', { name: 'Save shared limits' })).toBeDisabled();
    refresh.mockResolvedValue({
      item: { ...item, key_limits_revision: '6', max_rpm: 40 },
      donationRevision: '8',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh and keep input' }));
    const choose = await screen.findByRole('button', { name: 'Keep my edits' });
    expect(screen.getByRole('button', { name: 'Save shared limits' })).toBeDisabled();
    fireEvent.click(choose);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save shared limits' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save shared limits' }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls[1]?.[3]).toEqual({
      expected_revision: '8',
      expected_key_limits_revision: '6',
      max_rpm: 90,
    });
  });

  it('retries an unknown result with the identical body and idempotency key', async () => {
    patch
      .mockReset()
      .mockRejectedValueOnce(new ApiError('network_error', 'Failed to fetch', 0))
      .mockResolvedValue(undefined);
    await setup();
    fireEvent.change(screen.getByRole('textbox', { name: 'Maximum concurrency' }), {
      target: { value: '0' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save shared limits' }));
    const retry = await screen.findByRole('button', { name: 'Retry the original action' });
    expect(screen.getByRole('textbox', { name: 'Maximum concurrency' })).toBeDisabled();
    fireEvent.click(retry);
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls[1]?.slice(0, 5)).toEqual(patch.mock.calls[0]?.slice(0, 5));
    expect(patch.mock.calls[1]?.[5]).not.toBe(patch.mock.calls[0]?.[5]);
  });

  it('shows the saved zero limit separately from the current limit after a scope change', async () => {
    patch.mockReset().mockResolvedValue({ revision: '8', result: { max_concurrency: 0 } });
    const load = vi.fn().mockResolvedValue({
      item: { ...item, key_limits_revision: '7', max_concurrency: 12 },
      donation: { ...donation, revision: '9' },
    });
    const view = await renderWithProviders(<QueryBackedLimits load={load} />, { station: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Maximum concurrency' }), {
      target: { value: '0' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save shared limits' }));
    const table = within(await screen.findByRole('table', { name: 'Result of the original save' }));
    expect(await table.findByRole('row', { name: 'Maximum concurrency 0 12' })).toBeVisible();
    expect(table.getByRole('row', { name: 'Donation revision 8 9' })).toBeVisible();
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it('retries only the read after a confirmed save cannot refresh', async () => {
    patch.mockReset().mockResolvedValue(undefined);
    const refresh = vi
      .fn()
      .mockRejectedValueOnce(new Error('Read unavailable'))
      .mockResolvedValue({ item, donationRevision: donation.revision });
    await setup(refresh);
    fireEvent.change(screen.getByRole('textbox', { name: 'Maximum RPM' }), {
      target: { value: '60' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save shared limits' }));
    await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByRole('textbox', { name: 'Maximum RPM' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it('becomes clean after a successful refresh and follows later authoritative settings', async () => {
    patch.mockReset().mockResolvedValue(undefined);
    const { props, rerender } = await setup();
    fireEvent.change(screen.getByRole('textbox', { name: 'Maximum RPM' }), {
      target: { value: '60' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save shared limits' }));
    await screen.findByText('Shared limits saved.');
    rerender(
      <ManagedKeyLimitsControl
        {...props}
        donation={{ ...donation, revision: '8' }}
        item={{ ...item, key_limits_revision: '6', max_rpm: 60 }}
      />,
    );
    expect(screen.getByRole('button', { name: 'Save shared limits' })).toBeDisabled();
    rerender(
      <ManagedKeyLimitsControl
        {...props}
        donation={{ ...donation, revision: '9' }}
        item={{ ...item, key_limits_revision: '7', max_rpm: 70 }}
      />,
    );
    expect(screen.getByRole('textbox', { name: 'Maximum RPM' })).toHaveValue('70');
    expect(screen.getByRole('button', { name: 'Save shared limits' })).toBeDisabled();
  });

  it('rejects fractional and out-of-range input and keeps unknown physical limits read only', async () => {
    patch.mockReset();
    const { props, rerender } = await setup();
    const rpm = screen.getByRole('textbox', { name: 'Maximum RPM' });
    for (const value of ['1.5', '2147483648', '-1', '']) {
      fireEvent.change(rpm, { target: { value } });
      expect(screen.getByRole('button', { name: 'Save shared limits' })).toBeDisabled();
    }
    rerender(
      <ManagedKeyLimitsControl
        {...props}
        item={{ ...item, key_limits_revision: null, max_rpm: null }}
      />,
    );
    expect(screen.getByRole('textbox', { name: 'Maximum RPM' })).toBeDisabled();
    expect(patch).not.toHaveBeenCalled();
  });
});
