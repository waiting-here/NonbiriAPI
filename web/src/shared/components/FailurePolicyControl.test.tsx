import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { FailurePolicyControl } from './FailurePolicyControl';
import { validFailureThreshold } from '@shared/operations/failurePolicy';

describe('key failure policy', () => {
  it('accepts only canonical full-range U128 strings', () => {
    for (const value of ['0', '10', '340282366920938463463374607431768211455'])
      expect(validFailureThreshold(value)).toBe(true);
    for (const value of ['', '01', '-1', '1.0', ' 1', '340282366920938463463374607431768211456'])
      expect(validFailureThreshold(value)).toBe(false);
  });
  for (const role of ['owner', 'admin', 'steward'] as const) {
    it(`warns before and after zero is saved by ${role}, without a confirmation step`, async () => {
      const calls: { url: string; method: string; body: unknown }[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, options) => {
          calls.push({
            url: String(input),
            method: options.method,
            body: JSON.parse(options.body),
          });
          return new Response(
            JSON.stringify({
              donation_id: '1',
              donation_key_id: '2',
              failure_disable_threshold: '0',
              smart_backoff: null,
              failure_streak: '12',
              failure_disabled: false,
              revision: '8',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }),
      );
      const props = {
        role,
        donationID: '1',
        keyID: '2',
        revision: '7',
        threshold: '10',
        refresh: async () => '8',
      };
      const view = await renderWithProviders(<FailurePolicyControl {...props} />, {
        station: role === 'admin' ? 'admin' : 'user',
        locale: 'en',
      });
      view.queryClient.setQueryData(
        role === 'admin' ? ['admin', 'session'] : ['user', 'session'],
        role === 'admin'
          ? { admin: { username: 'fixture' } }
          : { user: { id: '3', username: 'fixture', effective_level: role === 'owner' ? 1 : 5 } },
      );
      const field = screen.getByLabelText('Consecutive failure disable threshold');
      await view.user.clear(field);
      await view.user.type(field, '0');
      expect(screen.getByText(/Never disable automatically for errors/)).toHaveClass(
        'failure-policy-warning',
      );
      await view.user.click(screen.getByRole('button', { name: 'Save failure policy' }));
      await screen.findByText('Failure policy saved and recalculated.');
      expect(calls).toEqual([
        {
          url: `${role === 'admin' ? '/admin/api' : role === 'steward' ? '/api/steward' : '/api'}/donations/1/keys/2/failure-policy`,
          method: 'PATCH',
          body: { expected_revision: '7', failure_disable_threshold: '0' },
        },
      ]);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      view.rerender(<FailurePolicyControl {...props} threshold="0" revision="8" />);
      await view.user.clear(field);
      await view.user.type(field, '10');
      expect(screen.queryByText('Failure policy saved and recalculated.')).not.toBeInTheDocument();
      expect(screen.getByText(/Never disable automatically for errors/)).toBeInTheDocument();
    });
  }
  const policy = {
    role: 'owner' as const,
    donationID: '1',
    keyID: '2',
    revision: '7',
    threshold: '10',
    refresh: async () => '8',
  };
  const input = () =>
    screen.getByRole('textbox', { name: 'Consecutive failure disable threshold' });
  const button = (name: string) => screen.getByRole('button', { name });
  const saveButton = () => button('Save failure policy');
  const setup = async (props: React.ComponentProps<typeof FailurePolicyControl>) => {
    const view = await renderWithProviders(<FailurePolicyControl {...props} />, {
      station: 'user',
      locale: 'en',
    });
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '3', username: 'fixture', effective_level: 1 },
    });
    const put = async (value: string) => {
      await view.user.clear(input());
      if (value) await view.user.type(input(), value);
    };
    return { ...view, put };
  };
  it('keeps the recorded threshold and last input distinct when sharing ends', async () => {
    const { put, rerender } = await setup(policy);
    await put('23');
    rerender(<FailurePolicyControl {...policy} ended threshold="0" revision="8" />);
    expect(screen.getByText('The disable threshold was 0 when sharing ended.')).toBeVisible();
    expect(screen.getByText('Automatic disabling after repeated errors was off.')).toBeVisible();
    expect(screen.getByText('Sharing ended. Your last entry was 23.')).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<FailurePolicyControl {...policy} keyID="6" />);
    expect(input()).toHaveValue('10');
    expect(screen.queryByText(/last entry/)).toBeNull();
  });

  it('follows a fresh read until edited and drops a matching draft before the next read', async () => {
    const { put, rerender } = await setup(policy);
    const update = (revision: string, threshold: string) =>
      rerender(<FailurePolicyControl {...policy} threshold={threshold} revision={revision} />);
    update('8', '16');
    expect(input()).toHaveValue('16');
    expect(saveButton()).toBeDisabled();
    await put('13');
    update('9', '16');
    expect(input()).toHaveValue('13');
    expect(saveButton()).toBeEnabled();
    update('10', '13');
    expect(saveButton()).toBeDisabled();
    update('11', '0');
    expect(input()).toHaveValue('0');
    expect(saveButton()).toBeDisabled();
    await put('33');
    rerender(<FailurePolicyControl {...policy} keyID="5" threshold="17" />);
    expect(input()).toHaveValue('17');
    expect(saveButton()).toBeDisabled();
  });

  it('requires a fresh choice each time the same threshold changes and sends only the reviewed edit', async () => {
    const calls: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_path, options) => {
        calls.push(JSON.parse(String(options.body)));
        return new Response(
          JSON.stringify({
            donation_id: '1',
            donation_key_id: '2',
            failure_disable_threshold: '12',
            smart_backoff: null,
            failure_streak: '2',
            failure_disabled: false,
            revision: '10',
          }),
          { headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );
    const props = { ...policy, refresh: async () => '10' };
    const { put, rerender, user } = await setup(props);
    await put('12');
    rerender(<FailurePolicyControl {...props} revision="8" threshold="0" />);
    expect(input()).toHaveValue('12');
    expect(saveButton()).toBeDisabled();
    for (const v of ['10', '0', '12'])
      expect(screen.getByText(v, { selector: 'dd' })).toBeVisible();
    await user.click(button('Keep my edits'));
    expect(input()).toHaveFocus();
    expect(saveButton()).toBeEnabled();
    rerender(<FailurePolicyControl {...props} revision="9" threshold="17" />);
    expect(saveButton()).toBeDisabled();
    await user.click(button('Use saved value'));
    expect(input()).toHaveValue('17');
    expect(saveButton()).toBeDisabled();
    expect(calls).toEqual([]);
    await put('12');
    await user.click(saveButton());
    await screen.findByText('Failure policy saved and recalculated.');
    expect(calls).toEqual([{ expected_revision: '9', failure_disable_threshold: '12' }]);
    rerender(<FailurePolicyControl {...props} revision="11" threshold="19" />);
    expect(input()).toHaveValue('19');
    expect(saveButton()).toBeDisabled();
    expect(screen.queryByText('Failure policy saved and recalculated.')).toBeNull();
  });

  it('never retries over an intervening write, even when the lost response left the requested value', async () => {
    const refresh = vi.fn().mockResolvedValueOnce('7').mockResolvedValue('8');
    const request = vi.fn(async () => {
      throw new TypeError('lost');
    });
    vi.stubGlobal('fetch', request);
    const { put, user, rerender } = await setup({ ...policy, refresh });
    await put('21');
    await user.click(saveButton());
    const retry = await screen.findByRole('button', { name: 'Retry this save' });
    await user.click(retry);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    rerender(<FailurePolicyControl {...policy} refresh={refresh} threshold="21" revision="8" />);
    await screen.findByText('Your input matches the latest settings. Nothing to save.');
    expect(saveButton()).toBeDisabled();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('keeps the exact intent over a failed comparison and only retries after a fresh read', async () => {
    const refresh = vi
      .fn()
      .mockResolvedValueOnce('7')
      .mockRejectedValueOnce(new Error('read failed'))
      .mockResolvedValue('7');
    const request = vi.fn(async () => {
      throw new TypeError('lost');
    });
    vi.stubGlobal('fetch', request);
    const { put, user } = await setup({ ...policy, refresh });
    await put('21');
    await user.click(saveButton());
    await user.click(await screen.findByRole('button', { name: 'Retry this save' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(input()).toBeDisabled();
    expect(request).toHaveBeenCalledTimes(1);
    await user.click(button('Check again'));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(3));
    expect(request).toHaveBeenCalledTimes(1);
    expect(input()).toHaveValue('21');
  });

  it('retries an unknown threshold save with the same request and idempotency key', async () => {
    const requests: { body: unknown; key: string | null }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_path, options) => {
        const body = JSON.parse(String(options?.body));
        requests.push({ body, key: new Headers(options?.headers).get('Idempotency-Key') });
        if (requests.length === 1) throw new TypeError('response lost');
        return new Response(
          JSON.stringify({
            donation_id: '1',
            donation_key_id: '2',
            failure_disable_threshold: '11',
            smart_backoff: null,
            failure_streak: '3',
            failure_disabled: false,
            revision: '8',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );
    const view = await renderWithProviders(
      <FailurePolicyControl
        role="owner"
        donationID="1"
        keyID="2"
        revision="7"
        threshold="10"
        refresh={async () => (requests.length === 1 ? '7' : '8')}
      />,
      { station: 'user', locale: 'en' },
    );
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '3', username: 'fixture', effective_level: 1 },
    });
    const threshold = screen.getByLabelText('Consecutive failure disable threshold');
    await view.user.clear(threshold);
    await view.user.type(threshold, '11');
    await view.user.click(screen.getByRole('button', { name: 'Save failure policy' }));
    await waitFor(() => expect(threshold).toBeDisabled());
    await view.user.click(await screen.findByRole('button', { name: 'Retry this save' }));
    await screen.findByText('Failure policy saved and recalculated.');
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[0].body).toEqual({
      expected_revision: '7',
      failure_disable_threshold: '11',
    });
    expect(requests[0].key).toMatch(/^[A-Za-z0-9_-]{22,128}$/);
  });

  it('only rereads after a confirmed save whose refresh failed', async () => {
    const refresh = vi
      .fn()
      .mockRejectedValueOnce(new Error('read unavailable'))
      .mockResolvedValue('8');
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            donation_id: '1',
            donation_key_id: '2',
            failure_disable_threshold: '11',
            smart_backoff: null,
            failure_streak: '3',
            failure_disabled: false,
            revision: '8',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const view = await renderWithProviders(
      <FailurePolicyControl
        role="admin"
        donationID="1"
        keyID="2"
        revision="7"
        threshold="10"
        refresh={refresh}
      />,
      { station: 'admin', locale: 'en' },
    );
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    const threshold = screen.getByLabelText('Consecutive failure disable threshold');
    await view.user.clear(threshold);
    await view.user.type(threshold, '11');
    await view.user.click(screen.getByRole('button', { name: 'Save failure policy' }));
    await screen.findByText('Saved, but the latest version could not be loaded.');
    await view.user.click(screen.getAllByRole('button', { name: 'Check again' })[0]);
    await screen.findByText('Failure policy saved and recalculated.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(threshold).toHaveValue('11');
  });
});
