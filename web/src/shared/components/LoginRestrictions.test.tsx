import { onlineManager } from '@tanstack/react-query';
import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { LoginRestrictions } from './AutomaticRestrictions';

function page(reason: string, cursor?: string) {
  return Response.json({
    restricted: true,
    items: [{ kind: 'blacklist_note', reason, started_at: 1, ends_at: null }],
    next_cursor: cursor,
  });
}

function failure(status: number, code: string) {
  return Response.json({ error: { code, message: 'Request failed' } }, { status });
}

async function showReasons(...replies: (Response | Error | Promise<Response>)[]) {
  window.history.replaceState(null, '', '/access-denied');
  const cursors: (string | null)[] = [];
  const pages = [page('First note', 'more'), ...replies];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    cursors.push(new URL(String(input), 'https://example.test').searchParams.get('cursor'));
    const reply = pages.shift();
    if (reply instanceof Error) throw reply;
    return reply ?? page('Other sign-in');
  });
  const { user } = await renderWithProviders(<LoginRestrictions />, {
    station: 'user',
    role: 'anonymous',
  });
  const more = await screen.findByRole('button', { name: 'Load more notes' });
  expect(
    screen.getByRole('region', { name: 'Current access restriction reasons' }),
  ).toHaveTextContent('First note');
  await user.click(more);
  return { user, cursors };
}

afterEach(() => {
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('access restriction pages', () => {
  it('keeps an unrelated forbidden page intact without looking up a sign-in grant', async () => {
    window.history.replaceState(null, '', '/models');
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await renderWithProviders(<LoginRestrictions fallback={<h1>Unrelated page</h1>} />, {
      station: 'user',
      role: 'anonymous',
    });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Unrelated page');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('retires earlier reasons when a later page reports that access is restored', async () => {
    const { cursors } = await showReasons(Response.json({ restricted: false, items: [] }));
    expect(await screen.findByText(/The current restriction has ended/)).toHaveFocus();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sign-in status');
    expect(screen.queryByText('Access not allowed')).not.toBeInTheDocument();
    expect(screen.queryByText('First note')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(cursors).toEqual([null, 'more']);
  });

  it.each([
    [400, 'invalid_request'],
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [409, 'account_changed'],
  ] as const)(
    'requests a new sign-in on %s and never follows a different grant on reconnect',
    async (status, code) => {
      const { cursors } = await showReasons(failure(status, code));
      expect(await screen.findByText(/sign in with Discord again/)).toHaveFocus();
      expect(screen.queryByText('First note')).not.toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      await act(async () => {
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
      });
      expect(cursors).toEqual([null, 'more']);
      expect(screen.queryByText('Other sign-in')).not.toBeInTheDocument();
    },
  );

  it('retries a failed continuation in place and focuses the first new note', async () => {
    const { user, cursors } = await showReasons(
      failure(503, 'service_unavailable'),
      page('Next note', 'last'),
      page('Last note'),
    );
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(retry).toHaveFocus();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Access not allowed');
    expect(screen.getByText('First note')).toBeVisible();
    await user.keyboard('{Enter}');
    expect(await screen.findByText('Next note')).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 3 })[1]).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Load more notes' }));
    expect(await screen.findByText('Last note')).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 3 })[2]).toHaveFocus();
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(cursors).toEqual([null, 'more', 'more', 'last']);
  });

  it('offers a manual retry even when the browser has already signaled a disconnect', async () => {
    const { user, cursors } = await showReasons(
      page('Second note', 'last'),
      new TypeError('offline'),
      page('Last note'),
    );
    await screen.findByText('Second note');
    onlineManager.setOnline(false);
    await user.click(screen.getByRole('button', { name: 'Load more notes' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    await act(async () => onlineManager.setOnline(true));
    expect(cursors).toEqual([null, 'more', 'last']);
    await user.click(retry);
    expect(await screen.findByText('Last note')).toBeVisible();
    expect(cursors).toEqual([null, 'more', 'last', 'last']);
  });

  it('discards withdrawn reasons and reloads from the beginning when a decision changes', async () => {
    const { user, cursors } = await showReasons(
      failure(409, 'refresh_required'),
      page('Current decision'),
    );
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.queryByText('First note')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sign-in status');
    expect(retry).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText('Current decision')).toBeVisible();
    expect(screen.getByRole('heading', { level: 3 })).toHaveFocus();
    expect(screen.queryByText('First note')).not.toBeInTheDocument();
    expect(cursors).toEqual([null, 'more', null]);
  });

  it('loads only one fresh page when restarting after several pages and repeated input', async () => {
    let resume!: (response: Response) => void;
    const next = new Promise<Response>((resolve) => {
      resume = resolve;
    });
    const { user, cursors } = await showReasons(
      page('Second note', 'last'),
      failure(409, 'refresh_required'),
      next,
      page('Next decision'),
    );
    await screen.findByText('Second note');
    await user.click(screen.getByRole('button', { name: 'Load more notes' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    await user.click(retry);
    await user.keyboard('{Enter}');
    expect(cursors).toEqual([null, 'more', 'last', null]);
    expect(screen.getByRole('status')).toBeVisible();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sign-in status');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    resume(page('Revised decision', 'revised'));
    expect(await screen.findByText('Revised decision')).toBeVisible();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Access not allowed');
    expect(screen.getByRole('heading', { level: 3 })).toHaveFocus();
    expect(cursors).toEqual([null, 'more', 'last', null]);
    await user.click(screen.getByRole('button', { name: 'Load more notes' }));
    expect(await screen.findByText('Next decision')).toBeVisible();
    expect(cursors).toEqual([null, 'more', 'last', null, 'revised']);
  });

  it('stops showing earlier reasons if the grant changes before a retry', async () => {
    const { user, cursors } = await showReasons(
      failure(429, 'rate_limited'),
      failure(400, 'invalid_request'),
    );
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/sign in with Discord again/)).toBeVisible();
    expect(screen.queryByText('First note')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(cursors).toEqual([null, 'more', 'more']);
  });
});
