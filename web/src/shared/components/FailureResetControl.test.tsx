import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { FailureResetControl } from './FailureResetControl';
import { DonationDiscoveryControl } from './DonationDiscoveryControl';
import type { FailureResetRef, FailureSelection } from '@shared/operations/failureReset';
import { OwnerFailureReset } from '../../user/features/economy/OwnerFailureReset';

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const expectSummary = (text: string) =>
  waitFor(() => expect(screen.getByRole('status').textContent).toBe(text));
describe('failure reset controls', () => {
  it.each(['discovery', 'reset'] as const)(
    'protects the active %s batch when leaving',
    async (kind) => {
      let release!: (response: Response) => void;
      const request = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const fetch = vi.fn(() => request);
      vi.stubGlobal('fetch', fetch);
      const view = await renderWithProviders(
        kind === 'discovery' ? (
          <DonationDiscoveryControl
            role="admin"
            accountId="admin:fixture"
            target={{ donation_id: null }}
          />
        ) : (
          <FailureResetControl role="admin" selection={{ view: 'donations' }} choices={[]} />
        ),
        { station: 'admin', locale: 'en' },
      );
      view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
      if (kind === 'discovery') {
        await view.user.click(
          screen.getByRole('button', { name: 'Fetch models for all available donation keys' }),
        );
        await view.user.click(screen.getByRole('button', { name: 'Start fetching' }));
      } else {
        await view.user.click(screen.getByText('Reset failure count'));
        await view.user.click(screen.getByRole('button', { name: 'Reset all matching keys' }));
      }
      const leaving = () => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      };
      await waitFor(() => expect(leaving()).toBe(true));
      release(json({ items: [], next_cursor: null }));
      await waitFor(() => expect(leaving()).toBe(false));
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['collapse', 'other action'])(
    'holds a late reset list for review after the operator moves to %s',
    async (destination) => {
      let release!: (response: Response) => void;
      const request = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const fetch = vi.fn(() => request);
      vi.stubGlobal('fetch', fetch);
      const view = await renderWithProviders(
        <>
          <button type="button">Filter</button>
          <FailureResetControl role="admin" selection={{ view: 'donations' }} choices={[]} />
        </>,
        { station: 'admin', locale: 'en' },
      );
      view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
      const toggle = screen.getByText('Reset failure count');
      await view.user.click(toggle);
      await view.user.click(screen.getByRole('button', { name: 'Reset all matching keys' }));
      const filter = screen.getByRole('button', { name: 'Filter' });
      await view.user.click(destination === 'collapse' ? toggle : filter);
      release(
        json({
          items: [{ donation_id: '9', key_id: '12', expected_revision: '7' }],
          next_cursor: null,
        }),
      );
      await screen.findByText(/list is ready/);
      expect(screen.queryByRole('alertdialog')).toBeNull();
      if (destination === 'collapse') await view.user.click(toggle);
      else expect(filter).toHaveFocus();
      await view.user.click(screen.getByRole('button', { name: 'Continue' }));
      const dialog = within(await screen.findByRole('alertdialog'));
      expect(dialog.getByText('Donation 9 · key 12')).toBeVisible();
      await view.user.click(dialog.getByRole('button', { name: 'Cancel' }));
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  it('pauses selection before confirmation and finishes on the last pending reset', async () => {
    let answer!: (response: Response) => void;
    const fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const view = await renderWithProviders(
      <FailureResetControl role="admin" selection={{ view: 'donations' }} choices={[]} />,
      { station: 'admin', locale: 'en' },
    );
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    await view.user.click(screen.getByText('Reset failure count'));
    await view.user.click(screen.getByRole('button', { name: 'Reset all matching keys' }));
    const pause = async () => {
      const button = await screen.findByRole('button', { name: 'Pause' });
      await view.user.click(button);
      expect(button).toBeDisabled();
      expect(screen.getByRole('status')).toHaveTextContent(/Pausing/);
    };
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await pause();
    answer(
      json({
        items: [{ donation_id: '9', key_id: '12', expected_revision: '7' }],
        next_cursor: null,
      }),
    );
    const resume = await screen.findByRole('button', { name: 'Continue' });
    expect(screen.getByText(/confirm before resetting/)).toBeVisible();
    await view.user.click(resume);
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('Donation 9 · key 12')).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(1);
    await view.user.click(dialog.getByRole('button', { name: 'Reset failure count' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await pause();
    answer(
      json({
        results: [{ donation_id: '9', key_id: '12', status: 'reset', revision: '8' }],
        counts: { processed: '1', reset: '1', skipped: '0' },
      }),
    );
    await expectSummary('Finished · 1 selected · 1 reset · 0 skipped');
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each([false, true])(
    'checks all 101 keys before retrying the original batch, last skipped = %s',
    async (skipLast) => {
      const calls: {
        path: string;
        body: { items?: FailureResetRef[]; selection?: FailureSelection; cursor?: string | null };
        key: string | null;
      }[] = [];
      let fail = true;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input, options) => {
          const path = new URL(String(input), 'http://localhost').pathname;
          const body = JSON.parse(options.body);
          const key = new Headers(options.headers).get('Idempotency-Key');
          calls.push({ path, body, key });
          if (path.endsWith('/selection')) {
            const start = body.cursor ? 101 : 1;
            return json({
              items: Array.from({ length: start === 1 ? 100 : 1 }, (_, i) => ({
                donation_id: '1',
                key_id: String(start + i),
                expected_revision: '7',
              })),
              next_cursor: start === 1 ? 'next' : null,
            });
          }
          if (fail) {
            fail = false;
            return json({ error: { code: 'internal', message: 'Retry this request' } }, 500);
          }
          const revision = String(
            BigInt(body.items[0].expected_revision) + BigInt(body.items.length),
          );
          const conflict = skipLast && body.items[0].key_id === '101';
          return json({
            results: body.items.map((item: FailureResetRef) => ({
              donation_id: item.donation_id,
              key_id: item.key_id,
              status: conflict ? 'conflict' : 'reset',
              revision,
            })),
            counts: {
              processed: String(body.items.length),
              reset: conflict ? '0' : String(body.items.length),
              skipped: conflict ? '1' : '0',
            },
          });
        }),
      );
      const view = await renderWithProviders(
        <FailureResetControl
          role="admin"
          selection={{ view: 'donations', status: 'approved' }}
          choices={[]}
        />,
        { station: 'admin', locale: 'en' },
      );
      view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
      await view.user.click(screen.getByText('Reset failure count'));
      await view.user.click(screen.getByRole('button', { name: 'Reset all matching keys' }));
      const dialog = within(await screen.findByRole('alertdialog'));
      await view.user.click(dialog.getByRole('button', { name: '6' }));
      expect(dialog.getByText('Donation 1 · key 101')).toBeVisible();
      expect(calls).toHaveLength(2);
      await view.user.click(dialog.getByRole('button', { name: 'Reset failure count' }));
      await screen.findByRole('button', { name: 'Continue' });
      expect(screen.getByText(/Unconfirmed reset results \(100\)/)).toBeVisible();
      expect(calls.map((call) => call.path.endsWith('/selection'))).toEqual([true, true, false]);
      expect(calls[0].key).toBeNull();
      expect(calls[0].body.selection).toEqual({ view: 'donations', status: 'approved' });
      await view.user.click(screen.getByRole('button', { name: 'Continue' }));
      await expectSummary(
        skipLast
          ? 'Finished · 101 selected · 100 reset · 1 skipped'
          : 'Finished · 101 selected · 101 reset · 0 skipped',
      );
      if (skipLast) {
        const filter = screen.getByRole('button', { name: /Show skipped only/ });
        await view.user.click(filter);
        expect(filter).toHaveAttribute('aria-pressed', 'true');
        expect(
          screen.getByText(/Donation 1 · key 101 · Changed during selection or reset/),
        ).toBeVisible();
        expect(screen.queryByText(/Donation 1 · key 1 ·/)).toBeNull();
        await view.user.click(filter);
        expect(filter).toHaveAttribute('aria-pressed', 'false');
        expect(screen.getByText(/Donation 1 · key 1 ·/)).toBeVisible();
      } else {
        await view.user.click(screen.getByRole('button', { name: '6' }));
        expect(screen.getByText(/Donation 1 · key 101 ·/)).toBeVisible();
      }
      expect(calls).toHaveLength(5);
      expect(calls[3]).toEqual(calls[2]);
      expect(calls[4].key).not.toBe(calls[2].key);
      expect(calls[4].body.items![0].expected_revision).toBe('107');
    },
  );
  it('changes the failure selection only on this page and removes keys known to have ended', async () => {
    const one = (id: string, failed: boolean, eligible = true) => ({
      id,
      label: 'Key ' + id,
      failed,
      eligible,
      target: { donation_id: '1', key_id: id, expected_revision: '7' },
    });
    const panel = (choices: ReturnType<typeof one>[]) => (
      <FailureResetControl
        role="admin"
        selection={{ view: 'donation_keys', donation_id: '1' }}
        choices={choices}
      />
    );
    const view = await renderWithProviders(panel([one('1', true)]), {
      station: 'admin',
      locale: 'en',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    await view.user.click(screen.getByText('Reset failure count'));
    await view.user.click(screen.getByLabelText('Key 1'));
    view.rerender(panel([one('2', false), one('3', true)]));
    await view.user.click(screen.getByLabelText('Key 2'));
    await view.user.click(screen.getByRole('button', { name: /failures on this page/i }));
    expect(screen.getByLabelText('Key 2')).not.toBeChecked();
    expect(screen.getByLabelText('Key 3')).toBeChecked();
    expect(screen.getByRole('button', { name: 'Reset selected (2)' })).toBeEnabled();
    view.rerender(panel([one('3', true, false), one('4', false)]));
    expect(screen.getByLabelText('Key 3')).toBeDisabled();
    expect(screen.getByLabelText('Key 3')).not.toBeChecked();
    await view.user.click(screen.getByRole('button', { name: 'Select this page' }));
    await view.user.click(screen.getByRole('button', { name: 'Reset selected (2)' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('Donation 1 · key 1')).toBeVisible();
    expect(dialog.getByText('Donation 1 · key 4')).toBeVisible();
    expect(dialog.queryByText('Donation 1 · key 3')).toBeNull();
    await view.user.click(dialog.getByRole('button', { name: 'Cancel' }));
    view.rerender(panel([one('1', true)]));
    expect(screen.getByLabelText('Key 1')).toBeChecked();
  });

  it.each([true, false])(
    'excludes known conflicts from confirmation (all conflicted: %s)',
    async (allConflicted) => {
      const choices = [['1', '7'], ['1', '8'], ...(allConflicted ? [] : [['2', '9']])].map(
        ([donation, revision], index) => ({
          id: String(index + 1),
          label: 'Key ' + String(index + 1),
          target: { donation_id: donation, key_id: String(index + 1), expected_revision: revision },
        }),
      );
      const writes = vi.fn();
      vi.stubGlobal('fetch', writes);
      const view = await renderWithProviders(
        <FailureResetControl role="admin" selection={{ view: 'donations' }} choices={choices} />,
        { station: 'admin', locale: 'en' },
      );
      view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
      await view.user.click(screen.getByText('Reset failure count'));
      await view.user.click(screen.getByRole('button', { name: 'Select this page' }));
      await view.user.click(
        screen.getByRole('button', { name: 'Reset selected (' + choices.length + ')' }),
      );
      if (allConflicted) {
        await expectSummary('Finished · 2 selected · 0 reset · 2 skipped');
        expect(screen.queryByRole('alertdialog')).toBeNull();
      } else {
        const dialog = within(await screen.findByRole('alertdialog'));
        expect(dialog.getByText(/Keys to reset \(1\)/)).toBeVisible();
        expect(dialog.getAllByText(/Changed during selection or reset/)).toHaveLength(2);
        expect(dialog.getByText('Donation 2 · key 3')).toBeVisible();
        await view.user.click(dialog.getByRole('button', { name: 'Cancel' }));
      }
      expect(writes).not.toHaveBeenCalled();
    },
  );

  it('retains checked references when pages change and shows per-item conflicts', async () => {
    const writes: FailureResetRef[][] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input, options) => {
        const { items } = JSON.parse(options.body);
        writes.push(items);
        return json({
          results: items.map((item: FailureResetRef) => ({
            donation_id: item.donation_id,
            key_id: item.key_id,
            status: 'conflict',
            revision: '9',
          })),
          counts: { processed: String(items.length), reset: '0', skipped: String(items.length) },
        });
      }),
    );
    const first = {
      id: '1',
      label: 'First key',
      target: { donation_id: '1', key_id: '1', expected_revision: '7' },
    };
    const second = {
      id: '2',
      label: 'Second key',
      target: { donation_id: '1', key_id: '2', expected_revision: '7' },
    };
    const props = {
      role: 'admin' as const,
      selection: { view: 'donation_keys' as const, donation_id: '1' },
    };
    const view = await renderWithProviders(<FailureResetControl {...props} choices={[first]} />, {
      station: 'admin',
      locale: 'en',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    await view.user.click(screen.getByText('Reset failure count'));
    await view.user.click(screen.getByLabelText('First key'));
    view.rerender(<FailureResetControl {...props} choices={[second]} />);
    await view.user.click(screen.getByLabelText('Second key'));
    await view.user.click(screen.getByRole('button', { name: 'Reset selected (2)' }));
    await view.user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Reset failure count',
      }),
    );
    await expectSummary('Finished · 2 selected · 0 reset · 2 skipped');
    expect(writes).toEqual([[first.target, second.target]]);
    expect(screen.getAllByText(/Changed during selection or reset/)).toHaveLength(2);
  });
  it('retries an owner reset with its original revision after the page refreshes', async () => {
    const calls: { body: { expected_revision: string }; key: string | null }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input, options) => {
        calls.push({
          body: JSON.parse(options.body),
          key: new Headers(options.headers).get('Idempotency-Key'),
        });
        return calls.length === 1
          ? json({ error: { code: 'internal', message: 'Response lost' } }, 500)
          : json({ donation_id: '1', key_id: '2', revision: '8', failure_streak: '0' });
      }),
    );
    const view = await renderWithProviders(
      <OwnerFailureReset donationID="1" keyID="2" revision="7" disabled={false} />,
      { station: 'user', locale: 'en' },
    );
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '3', username: 'fixture', effective_level: 1 },
    });
    await view.user.click(screen.getByRole('button', { name: 'Reset the entire donated key' }));
    await screen.findByRole('button', { name: 'Continue' });
    view.rerender(<OwnerFailureReset donationID="1" keyID="2" revision="8" disabled={false} />);
    await view.user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('Failure count reset.');
    expect(calls[1]).toEqual(calls[0]);
  });
  it.each(['discovery', 'reset'] as const)(
    'asks to check the account without offering to continue a stale %s batch',
    async (kind) => {
      const request = vi.fn(async () =>
        json({ error: { code: 'account_changed', message: 'Account changed' } }, 409),
      );
      vi.stubGlobal('fetch', request);
      const view = await renderWithProviders(
        kind === 'discovery' ? (
          <DonationDiscoveryControl role="steward" accountId="3" target={{ donation_id: null }} />
        ) : (
          <FailureResetControl role="steward" selection={{ view: 'donations' }} choices={[]} />
        ),
        { station: 'user', locale: 'en' },
      );
      view.queryClient.setQueryData(['user', 'session'], {
        user: { id: '3', username: 'fixture', effective_level: 6 },
      });
      const refresh = vi.spyOn(view.queryClient, 'invalidateQueries');
      if (kind === 'discovery') {
        await view.user.click(
          screen.getByRole('button', { name: 'Fetch models for all available donation keys' }),
        );
        await view.user.click(screen.getByRole('button', { name: 'Start fetching' }));
      } else {
        await view.user.click(screen.getByText('Reset failure count'));
        await view.user.click(screen.getByRole('button', { name: 'Reset all matching keys' }));
      }
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Reload to check who’s signed in.',
      );
      expect(screen.queryByRole('button')).toBeNull();
      expect(request).toHaveBeenCalledOnce();
      expect(refresh).not.toHaveBeenCalled();
    },
  );
  it.each(['discovery', 'reset'] as const)(
    'refreshes only the session when a steward loses the %s grant',
    async (kind) => {
      const revoked = vi.fn();
      const request = vi.fn(async () =>
        json({ error: { code: 'steward_permission_denied', message: 'Permission denied' } }, 403),
      );
      vi.stubGlobal('fetch', request);
      const view = await renderWithProviders(
        kind === 'discovery' ? (
          <DonationDiscoveryControl
            role="steward"
            accountId="3"
            target={{ donation_id: null }}
            onCapabilityLoss={revoked}
          />
        ) : (
          <FailureResetControl
            role="steward"
            selection={{ view: 'donations' }}
            choices={[]}
            onCapabilityLoss={revoked}
          />
        ),
        { station: 'user', locale: 'en' },
      );
      view.queryClient.setQueryData(['user', 'session'], {
        user: { id: '3', username: 'fixture', effective_level: 5 },
      });
      const refresh = vi.spyOn(view.queryClient, 'invalidateQueries');
      if (kind === 'discovery') {
        await view.user.click(
          screen.getByRole('button', { name: 'Fetch models for all available donation keys' }),
        );
        await view.user.click(screen.getByRole('button', { name: 'Start fetching' }));
      } else {
        await view.user.click(screen.getByText('Reset failure count'));
        await view.user.click(screen.getByRole('button', { name: 'Reset all matching keys' }));
      }
      expect(await screen.findByRole('alert')).toHaveTextContent(
        kind === 'discovery'
          ? 'Refresh donated model catalogs'
          : 'Manage donated keys and failure policies',
      );
      if (kind === 'discovery') expect(screen.getByRole('button')).toBeDisabled();
      else expect(screen.queryByRole('button')).toBeNull();
      expect(request).toHaveBeenCalledOnce();
      expect(revoked).not.toHaveBeenCalled();
      expect(refresh).toHaveBeenCalledOnce();
      expect(refresh).toHaveBeenCalledWith({ queryKey: ['user', 'session'], exact: true });
    },
  );
  it('clears an operation when a management request loses its current role', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ error: { code: 'forbidden', message: 'Access denied' } }, 403)),
    );
    const revoked = vi.fn();
    const view = await renderWithProviders(
      <FailureResetControl
        role="steward"
        selection={{ view: 'donations' }}
        choices={[]}
        onCapabilityLoss={revoked}
      />,
      { station: 'user', locale: 'en' },
    );
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '3', username: 'fixture', effective_level: 6 },
    });
    await view.user.click(screen.getByText('Reset failure count'));
    await view.user.click(screen.getByRole('button', { name: 'Reset all matching keys' }));
    await waitFor(() => expect(revoked).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
  });
  it('distinguishes cleared failures from already-clear counters and preserves service waits', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input, options) => {
        const { items } = JSON.parse(options.body);
        return json({
          results: items.map((item: FailureResetRef, index: number) => ({
            donation_id: item.donation_id,
            key_id: item.key_id,
            revision: '10',
            status: index === 2 ? 'no_service' : 'reset',
            outcome: index === 0 ? 'recovered' : index === 1 ? 'already_clear' : 'no_service',
            services:
              index === 0
                ? [
                    {
                      use_id: '8',
                      native_service: 'chat_completions',
                      status: 'reset',
                      failure_streak_before: '10',
                      failure_disabled_before: true,
                      retry_after_until: 2000000000,
                      backoff_retry_at: 2000000060,
                      manually_disabled: true,
                    },
                  ]
                : [],
          })),
          counts: { processed: '3', reset: '2', skipped: '1' },
        });
      }),
    );
    const choices = Array.from({ length: 3 }, (_, i) => ({
      id: String(i + 1),
      label: 'Key ' + (i + 1),
      target: { donation_id: '1', key_id: String(i + 1), expected_revision: '7' },
    }));
    const view = await renderWithProviders(
      <FailureResetControl
        role="admin"
        selection={{ view: 'donation_keys', donation_id: '1' }}
        choices={choices}
      />,
      { station: 'admin', locale: 'en' },
    );
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    await view.user.click(screen.getByText('Reset failure count'));
    await view.user.click(screen.getByRole('button', { name: 'Select this page' }));
    await view.user.click(screen.getByRole('button', { name: 'Reset selected (3)' }));
    await view.user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Reset failure count',
      }),
    );
    const cleared = await screen.findByText(/Failures cleared: 1/);
    expect(cleared.parentElement).toHaveTextContent('Failures cleared: 1 · Already clear: 1');
    expect(screen.getByText(/Already clear; counters reset/)).toBeVisible();
    expect(screen.getByText('No eligible approved service', { exact: false })).toBeVisible();
    expect(screen.getByText('Consecutive failures cleared (10)', { exact: false })).toBeVisible();
    expect(screen.getByText(/Manual pause retained/)).toBeVisible();
    expect(screen.getByText(/Rate-limit wait retained until/)).toBeVisible();
    expect(screen.getByText(/Smart backoff retained until/)).toBeVisible();
  });
});
