import { QueryObserver } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../../test/unit/support';
import { getEndpoint } from '../api';
import { normalizeEndpoint } from '../normalizers';
import { ConnectionOperationNotice } from './OperationNotice';
import { useMetadataOperation } from './useMetadataOperation';
function Edit({
  onSaved,
  onRevision,
}: {
  onSaved: () => void;
  onRevision?: (value: string) => void;
}) {
  const operation = useMetadataOperation(
    '1',
    '/api/endpoints/11',
    'PATCH',
    (signal) => getEndpoint('11', signal),
    onSaved,
    onRevision && ((saved) => onRevision(saved.revision)),
    onRevision && { key: ['detail', '11'], id: '11', decode: normalizeEndpoint },
  );
  return (
    <>
      <button
        type="button"
        onClick={() =>
          void operation
            .mutateAsync({
              native_services: ['responses', 'chat_completions'],
              expected_revision: '1',
            })
            .catch(() => undefined)
        }
      >
        Save
      </button>
      <ConnectionOperationNotice operation={operation} />
    </>
  );
}
describe('metadata unknown-result recovery', () => {
  it.each([
    ['a different endpoint', { id: '12' }],
    ['a skipped revision', { revision: '3' }],
    ['a stale revision', { revision: '1' }],
    ['an incomplete receipt', { base_url: undefined }],
  ])(
    'keeps the original request until the replay also identifies its write, despite %s',
    async (_, mismatch) => {
      const endpoint = JSON.parse(
        readFileSync(
          resolve(process.cwd(), '../internal/resources/testdata/endpoint.json'),
          'utf8',
        ),
      );
      const writes: { body: unknown; key: string | null }[] = [];
      const onSaved = vi.fn();
      const onRevision = vi.fn();
      const read = vi.fn(() => Response.json({ ...endpoint, revision: '3' }));
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(async (_, init) => {
          if (init?.method !== 'PATCH') return read();
          writes.push({ body: init.body, key: new Headers(init.headers).get('Idempotency-Key') });
          return Response.json({
            ...endpoint,
            revision: '2',
            ...(writes.length < 3 ? mismatch : {}),
          });
        }),
      );
      const view = await renderWithProviders(<Edit onSaved={onSaved} onRevision={onRevision} />, {
        station: 'user',
        role: 'level4',
      });
      view.queryClient.setQueryData(['user', 'session'], {
        user: { id: '1', username: 'reader', effective_level: 4 },
      });
      await view.user.click(screen.getByRole('button', { name: 'Save' }));
      const retry = await screen.findByRole('button', { name: 'Retry the original action' });
      await waitFor(() => expect(retry).toBeEnabled());
      expect(writes).toHaveLength(2);
      expect(read).not.toHaveBeenCalled();
      expect(onSaved).not.toHaveBeenCalled();
      expect(onRevision).not.toHaveBeenCalled();
      await view.user.click(retry);
      await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
      expect(onRevision.mock.calls).toEqual([['2']]);
      expect(view.queryClient.getQueryData(['detail', '11'])).toMatchObject({
        id: '11',
        revision: '3',
      });
      expect(writes[0]!.key).toBeTruthy();
      expect(writes).toEqual([writes[0], writes[0], writes[0]]);
    },
  );
  it('confirms a successful write while its active resource list is still loading', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ ok: true })),
    );
    const onSaved = vi.fn();
    const view = await renderWithProviders(<Edit onSaved={onSaved} />, {
      station: 'user',
      role: 'level4',
    });
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '1', username: 'reader', effective_level: 4 },
    });
    const key = ['user', 'economy', 'endpoint-choices', '1'];
    view.queryClient.setQueryData(key, []);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchPage = vi.fn(async () => {
      await pending;
      return [];
    });
    const observer = new QueryObserver(view.queryClient, {
      queryKey: key,
      queryFn: fetchPage,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});
    try {
      await view.user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(onSaved).toHaveBeenCalledOnce(), { timeout: 350 });
    } finally {
      release();
      unsubscribe();
    }
  });
  it('replays the original canonical body and key, then rereads authorized metadata with canonical service order', async () => {
    const writes: { body: unknown; key: string | null }[] = [];
    const reads: string[] = [];
    const endpoint = JSON.parse(
      readFileSync(resolve(process.cwd(), '../internal/resources/testdata/endpoint.json'), 'utf8'),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          writes.push({
            body: JSON.parse(String(init.body)),
            key: new Headers(init.headers).get('Idempotency-Key'),
          });
          if (writes.length < 3) throw new TypeError('Failed to fetch');
          return new Response(JSON.stringify({ ok: true }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }
        reads.push(String(input));
        return new Response(
          JSON.stringify({
            ...endpoint,
            native_services: ['chat_completions', 'responses'],
            revision: '2',
          }),
          { headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );
    const onSaved = vi.fn();
    const view = await renderWithProviders(<Edit onSaved={onSaved} />, {
      station: 'user',
      role: 'level4',
    });
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '1', username: 'reader', effective_level: 4 },
    });
    const candidates = ['user', 'economy', 'endpoint-choices', '1', 'keys', '11'];
    view.queryClient.setQueryData(candidates, { data: [] });
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    const retryRequest = await screen.findByRole('button', { name: 'Retry the original action' });
    expect(screen.queryByRole('button', { name: 'Check saved result' })).toBeNull();
    expect(writes).toHaveLength(2);
    await view.user.click(retryRequest);
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(writes).toHaveLength(3);
    expect(
      writes.every(
        (row) =>
          row.key === writes[0]!.key &&
          JSON.stringify(row.body) === JSON.stringify(writes[0]!.body),
      ),
    ).toBe(true);
    expect(writes[0]?.key).toBeTruthy();
    expect(reads).toHaveLength(1);
    expect(reads[0]).toContain('/api/endpoints/11');
    expect(view.queryClient.getQueryState(candidates)?.isInvalidated).toBe(true);
  });
});
