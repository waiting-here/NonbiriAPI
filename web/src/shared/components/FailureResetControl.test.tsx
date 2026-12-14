import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { FailureResetControl } from './FailureResetControl';
import { DonationDiscoveryControl } from './DonationDiscoveryControl';
import type { FailureResetRef, FailureSelection } from '@shared/operations/failureReset';
import { OwnerFailureReset } from '../../user/features/economy/OwnerFailureReset';

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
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
          <DonationDiscoveryControl role="admin" target={{ donation_id: null }} />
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
  it('selects everything before batching, and continues an unknown response with the same body and key', async () => {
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
        return json({
          results: body.items.map((item: FailureResetRef) => ({
            donation_id: item.donation_id,
            key_id: item.key_id,
            status: 'reset',
            revision,
          })),
          counts: {
            processed: String(body.items.length),
            reset: String(body.items.length),
            skipped: '0',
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
    await view.user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Reset failure count',
      }),
    );
    await screen.findByRole('button', { name: 'Continue' });
    expect(calls.map((call) => call.path.endsWith('/selection'))).toEqual([true, true, false]);
    expect(calls[0].key).toBeNull();
    expect(calls[0].body.selection).toEqual({ view: 'donations', status: 'approved' });
    await view.user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('Finished · 101 selected · 101 reset · 0 skipped');
    expect(calls[3]).toEqual(calls[2]);
    expect(calls[4].key).not.toBe(calls[2].key);
    expect(calls[4].body.items![0].expected_revision).toBe('107');
  });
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
    await screen.findByText('Finished · 2 selected · 0 reset · 2 skipped');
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
    await screen.findByText('Failures cleared: 1 · Already clear: 1');
    expect(screen.getByText(/Already clear; counters reset/)).toBeVisible();
    expect(screen.getByText('No eligible approved service', { exact: false })).toBeVisible();
    expect(screen.getByText('Consecutive failures cleared (10)', { exact: false })).toBeVisible();
    expect(screen.getByText(/Manual pause retained/)).toBeVisible();
    expect(screen.getByText(/Rate-limit wait retained until/)).toBeVisible();
    expect(screen.getByText(/Smart backoff retained until/)).toBeVisible();
  });
});
