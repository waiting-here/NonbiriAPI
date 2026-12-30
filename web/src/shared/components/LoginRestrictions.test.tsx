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

async function showReasons(...replies: Response[]) {
  window.history.replaceState(null, '', '/access-denied');
  const cursors: (string | null)[] = [];
  const pages = [page('First note', 'more'), ...replies];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    cursors.push(new URL(String(input), 'https://example.test').searchParams.get('cursor'));
    return pages.shift() ?? page('Other sign-in');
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
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('access restriction pages', () => {
  it('retires earlier reasons when a later page reports that access is restored', async () => {
    const { cursors } = await showReasons(Response.json({ restricted: false, items: [] }));
    expect(await screen.findByText(/The current restriction has ended/)).toBeVisible();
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
      expect(await screen.findByText(/sign in with Discord again/)).toBeVisible();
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
});
