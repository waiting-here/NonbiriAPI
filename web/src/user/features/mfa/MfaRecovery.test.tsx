import { useState } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import {
  beginManagementSessionRequest,
  noteManagementSessionSuccess,
} from '@shared/charityManagement';
import { captureSessionChallenge } from '@shared/query/sessionChallenge';
import { apiFetch } from '@shared/query/http';
import { coreRawRequest } from '../core/request';
import { MfaRecovery } from './MfaRecovery';

const envelope = JSON.parse(
  readFileSync(resolve(process.cwd(), '../internal/auth/testdata/user_envelope.json'), 'utf8'),
);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const check = 'b'.repeat(43);
const required = () =>
  json({ error: { code: 'mfa_required', message: 'Verify authenticator.' } }, 403);
const status = { enrolled: true, required: false, verified: false, verified_until: null };

function Draft({ core = false }: { core?: boolean }) {
  const [draft, setDraft] = useState('');
  return (
    <>
      <label>
        Draft
        <input value={draft} onChange={(event) => setDraft(event.target.value)} />
      </label>
      <button
        onClick={() => {
          void (
            core
              ? coreRawRequest('/api/draft', { method: 'POST', json: { draft } })
              : apiFetch('/api/draft', { method: 'POST', json: { draft } })
          ).catch(() => undefined);
        }}
      >
        Save draft
      </button>
    </>
  );
}
async function setup(core = false, route = '/', content = <Draft core={core} />) {
  const view = await renderWithProviders(<span />, { station: 'user', route });
  act(() => {
    noteManagementSessionSuccess(
      view.queryClient,
      'steward',
      envelope,
      beginManagementSessionRequest(view.queryClient, 'steward'),
    );
    view.queryClient.setQueryData(['user', 'session'], { ...envelope, mfaSession: check });
  });
  view.rerender(<MfaRecovery>{content}</MfaRecovery>);
  return view;
}

afterEach(() => vi.unstubAllGlobals());
describe('account MFA recovery', () => {
  it.each([false, true])(
    'keeps inputs and does not replay failed writes, core=%s',
    async (core) => {
      let writes = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string, init?: RequestInit) => {
          if (input.startsWith('/api/auth/mfa'))
            expect(new Headers(init?.headers).get('X-MFA-Session')).toBe(check);
          if (input === '/api/draft') {
            writes++;
            return required();
          }
          if (input.endsWith('/verify'))
            return json({ ...status, verified: true, verified_until: 1800000000 });
          if (input === '/api/session') {
            const response = json(envelope);
            response.headers.set('X-MFA-Session', check);
            return response;
          }
          return json(status);
        }),
      );
      const view = await setup(core);
      await view.user.type(screen.getByLabelText('Draft'), 'Keep this draft');
      const original = screen.getByLabelText('Draft');
      await view.user.click(screen.getByRole('button', { name: 'Save draft' }));
      await screen.findByRole('alertdialog', { name: 'Verify your authenticator' });
      expect(screen.getByLabelText('Draft')).toBe(original);
      await view.user.type(await screen.findByLabelText('Authenticator code'), '123456');
      await view.user.click(screen.getByRole('button', { name: 'Verify and continue' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(screen.getByLabelText('Draft')).toHaveValue('Keep this draft');
      expect(writes).toBe(1);
      await screen.findByText(
        'Verification complete. Review your input and submit the action again.',
      );
    },
  );

  it.each([
    { status: 403, code: 'discord_access_frozen', core: false },
    { status: 503, code: 'discord_access_unavailable', core: true },
  ])(
    'refreshes the session once on $code without replaying a write',
    async ({ status, code, core }) => {
      const request = vi.fn(async () => json({ error: { code, message: 'Unavailable' } }, status));
      vi.stubGlobal('fetch', request);
      const view = await setup(core);
      const refresh = vi.spyOn(view.queryClient, 'refetchQueries');
      await view.user.click(screen.getByRole('button', { name: 'Save draft' }));
      await waitFor(() =>
        expect(refresh).toHaveBeenCalledWith(
          { queryKey: ['user', 'session'], exact: true },
          { cancelRefetch: false },
        ),
      );
      expect(request).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    },
  );

  it.each([false, true])(
    'stops after an account mismatch without replaying the request, core=%s',
    async (core) => {
      const request = vi.fn(async () =>
        json({ error: { code: 'account_changed', message: 'Check the current account.' } }, 409),
      );
      vi.stubGlobal('fetch', request);
      const view = await setup(core);
      await view.user.click(screen.getByRole('button', { name: 'Save draft' }));
      await screen.findByRole('heading', { name: 'Your account changed' });
      expect(screen.queryByLabelText('Draft')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /reload/i })).toBeEnabled();
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['/privacy', '/terms', '/maintenance', '/registration-closed'])(
    'removes the old account without interrupting public reading on %s',
    async (route) => {
      const { queryClient } = await setup(false, route, <h1>Public information</h1>);
      const heading = screen.getByText('Public information');
      const changed = captureSessionChallenge('/api/me', envelope.user.id);
      act(() => changed(409, 'account_changed'));
      expect(queryClient.getQueryData(['user', 'session'])).toBeNull();
      expect(screen.getByText('Public information')).toBe(heading);
    },
  );

  it.each(['/activities', '/report'])(
    'stops account actions after a switch on %s',
    async (route) => {
      await setup(false, route);
      const changed = captureSessionChallenge('/api/me', envelope.user.id);
      act(() => changed(409, 'account_changed'));
      expect(screen.queryByLabelText('Draft')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /reload/i })).toBeEnabled();
    },
  );

  it.each([
    [401, 'unauthorized', true],
    [401, 'unknown', false],
    [401, undefined, false],
    [503, 'unauthorized', false],
  ] as const)(
    'only closes a checked login after an explicit profile denial, %i %s',
    async (status, code, close) => {
      const { queryClient } = await setup();
      const key = ['user', 'session'];
      const saved = queryClient.getQueryData(key);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          code
            ? json({ error: { code, message: 'No access.' } }, status)
            : new Response(null, { status }),
        ),
      );
      await act(async () => {
        await expect(
          apiFetch('/api/me', { headers: { 'X-Expected-User-ID': envelope.user.id } }),
        ).rejects.toMatchObject({ status });
      });
      expect(queryClient.getQueryData(key)).toBe(close ? null : saved);
    },
  );

  it.each([
    ['GET', false],
    ['HEAD', true],
    ['PATCH', true],
  ] as const)(
    'does not treat an ordinary profile request as a login check (%s)',
    async (method, checked) => {
      const { queryClient } = await setup();
      const key = ['user', 'session'];
      const saved = queryClient.getQueryData(key);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          json({ error: { code: 'unauthorized', message: 'Not signed in.' } }, 401),
        ),
      );
      await act(async () => {
        await expect(
          apiFetch('/api/me', {
            method,
            headers: checked ? { 'X-Expected-User-ID': envelope.user.id } : undefined,
          }),
        ).rejects.toMatchObject({ status: 401 });
      });
      expect(queryClient.getQueryData(key)).toBe(saved);
    },
  );

  it.each(['/api/events', '/api/games', '/api/games/blackjack/state'])(
    'clears the current account after a confirmed login denial from %s',
    async (path) => {
      const { queryClient } = await setup();
      const key = ['user', 'session'];
      const saved = queryClient.getQueryData(key);
      queryClient.setQueryData(['user', 'activities'], { private: true });
      act(() => {
        captureSessionChallenge('/api/draft')(401, 'unauthorized');
        captureSessionChallenge('/api/debug/events')(401, 'unauthorized');
        captureSessionChallenge('/api/games-extra')(401, 'unauthorized');
        captureSessionChallenge('/admin/api/games/config')(401, 'unauthorized');
        captureSessionChallenge(path, '876')(401, 'unauthorized');
        captureSessionChallenge(path, envelope.user.id)(503, 'unauthorized');
        captureSessionChallenge(path)(401, 'http_401');
        captureSessionChallenge(path)(401, undefined);
      });
      expect(queryClient.getQueryData(key)).toBe(saved);
      act(() => {
        captureSessionChallenge(path, path === '/api/events' ? envelope.user.id : undefined)(
          401,
          'unauthorized',
        );
      });
      expect(queryClient.getQueryData(key)).toBeNull();
      expect(queryClient.getQueryData(['user', 'activities'])).toBeUndefined();
    },
  );

  it.each([
    ['/api/events', true],
    ['/api/events', false],
    ['/api/me', true],
    ['/api/me', false],
    ['/api/games/blackjack/state', true],
    ['/api/games/blackjack/state', false],
  ] as const)(
    'ignores a denial from %s after another login, same account=%s',
    async (path, sameAccount) => {
      const { queryClient } = await setup();
      const notify = captureSessionChallenge(
        path,
        path === '/api/events' || path === '/api/me' ? envelope.user.id : undefined,
      );
      const next = sameAccount
        ? { ...envelope, mfaSession: 'c'.repeat(43) }
        : { user: { ...envelope.user, id: '876', username: 'next-fixture' }, mfaSession: check };
      act(() => {
        noteManagementSessionSuccess(
          queryClient,
          'steward',
          next,
          beginManagementSessionRequest(queryClient, 'steward'),
        );
        queryClient.setQueryData(['user', 'session'], next);
        notify(401, 'unauthorized');
      });
      expect(queryClient.getQueryData(['user', 'session'])).toEqual(next);
    },
  );

  it.each([
    ['mfa_required', false],
    ['account_changed', false],
    ['mfa_required', true],
    ['account_changed', true],
  ] as const)(
    'ignores a late %s from the previous login, same account=%s',
    async (code, sameAccount) => {
      let resolveResponse!: (value: Response) => void;
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise<Response>((done) => {
              resolveResponse = done;
            }),
        ),
      );
      const view = await setup();
      await view.user.click(screen.getByRole('button', { name: 'Save draft' }));
      act(() => {
        const next = sameAccount
          ? { ...envelope, mfaSession: 'c'.repeat(43) }
          : { user: { ...envelope.user, id: '876', username: 'next-fixture' }, mfaSession: check };
        noteManagementSessionSuccess(
          view.queryClient,
          'steward',
          next,
          beginManagementSessionRequest(view.queryClient, 'steward'),
        );
        view.queryClient.setQueryData(['user', 'session'], next);
      });
      await act(async () => {
        resolveResponse(code === 'mfa_required' ? required() : json({ error: { code } }, 409));
      });
      expect(screen.getByLabelText('Draft')).toBeInTheDocument();
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    },
  );
});
