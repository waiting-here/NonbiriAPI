import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { DonationDiscoveryControl } from './DonationDiscoveryControl';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const checking = {
  state: 'checking',
  revision: '9',
  result: null,
  safe_class: 'none',
  count: null,
  observed_at: 1800000000,
};
const accepted = () => json({ operation_id: 'op_' + 'A'.repeat(22), evidence: checking }, 202);
const locked = () => json({ error: { code: 'resource_locked', message: 'Unavailable' } }, 423);

async function fetchOne(responses: Response[]) {
  const fetch = vi.fn(async () => {
    const response = responses.shift();
    if (!response) throw new Error('Unexpected extra request');
    return response;
  });
  vi.stubGlobal('fetch', fetch);
  const view = await renderWithProviders(
    <DonationDiscoveryControl role="admin" target={{ donation_id: '7', key_id: '11' }} />,
    { station: 'admin', locale: 'en' },
  );
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
  await view.user.click(screen.getByRole('button', { name: 'Fetch model list' }));
  return { fetch, user: view.user };
}

describe('individual donation model checks', () => {
  it('shows a safe failure and a way to locate the matching diagnostic without expanding a list', async () => {
    const { fetch } = await fetchOne([
      accepted(),
      json({ ...checking, state: 'failed', safe_class: 'auth', message: 'private detail' }),
    ]);
    expect(await screen.findByText(/permission to list models/i)).toBeVisible();
    expect(screen.getByText(/discovery and activity diagnostics/i)).toBeVisible();
    expect(screen.queryByText(/private detail/)).toBeNull();
    expect(screen.queryByText(/Recent results/)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('explains local eligibility without blaming the provider', async () => {
    const { fetch } = await fetchOne([locked()]);
    expect(await screen.findByText(/catalog source/i)).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(/cannot start this check/i);
    expect(screen.queryByText(/discovery and activity diagnostics/i)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('only checks the accepted result after a temporary read restriction', async () => {
    const { fetch, user } = await fetchOne([
      accepted(),
      locked(),
      json({ ...checking, state: 'succeeded', result: 'nonempty', count: '54' }),
    ]);
    const retry = await screen.findByRole('button', { name: 'Check result' });
    expect(screen.getByRole('button', { name: 'Fetch model list' })).toBeDisabled();
    await user.click(retry);
    await waitFor(() => expect(screen.getByText(/Models fetched \(54\)/)).toBeVisible());
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(
      vi.mocked(globalThis.fetch).mock.calls.map(([url]) => String(url).split('/').pop()),
    ).toEqual(['refresh', 'discovery', 'discovery']);
  });
  it('can stop waiting without reporting a skipped submission or sending it again', async () => {
    const { fetch, user } = await fetchOne([accepted(), locked()]);
    await user.click(await screen.findByRole('button', { name: 'Stop waiting' }));
    expect(screen.getByRole('status')).toHaveTextContent(/outcome is unknown/i);
    expect(screen.getByRole('button', { name: 'Fetch model list' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Check result' })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('does not offer result-only polling before acceptance is known', async () => {
    const { fetch } = await fetchOne([json({ error: { code: 'internal' } }, 500)]);
    expect(await screen.findByText(/same request ID/i)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Check result' })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
