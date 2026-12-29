import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { CharityModelScope } from './CharityModelScope';
import { DonationManualCandidates } from './DonationManualCandidates';

function response(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
const candidate = {
  upstream_model_id: 'model-one',
  display_name: 'model-one',
  source: 'manual',
  verified: false,
  manual_entry_id: '31',
  manual_entry_revision: '1',
};
function page() {
  const metadata = { page: '1', page_size: 20, total_items: '1', total_pages: '1' };
  return {
    data: [],
    next_cursor: null,
    pagination: { ...metadata, total_items: '0' },
    candidates: [candidate],
    candidates_pagination: metadata,
    manual_catalog_revision: '5',
  };
}

describe('manual donation candidates', () => {
  it('retries an unconfirmed original request with the same scope, names and operation key', async () => {
    const writes: { body: unknown; key: string | null; url: URL }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input), 'https://example.test');
        expect(url.searchParams.get('charity_model_id')).toBe('21');
        if ((init?.method ?? 'GET') === 'GET') return response(page());
        writes.push({
          body: JSON.parse(String(init?.body)),
          key: new Headers(init?.headers).get('Idempotency-Key'),
          url,
        });
        if (writes.length === 1)
          return response({ error: { code: 'server_error', message: 'Temporary failure' } }, 500);
        return response({ entries: [candidate], manual_catalog_revision: '6' });
      }),
    );
    const view = await renderWithProviders(
      <CharityModelScope modelID="21">
        <DonationManualCandidates role="steward" accountId="7" donationId="11" keyId="9" />
      </CharityModelScope>,
      { station: 'user', role: 'level5' },
    );
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '7', username: 'fixture-steward', effective_level: 5 },
    });
    await screen.findByText('model-one');
    await view.user.type(
      screen.getByLabelText('Add model names manually'),
      'model-two\nmodel-three',
    );
    await view.user.click(screen.getByRole('button', { name: 'Add candidates' }));
    await screen.findByRole('button', { name: 'Retry the original action' });
    expect(screen.getByLabelText('Add model names manually')).toBeDisabled();
    await view.user.click(screen.getByRole('button', { name: 'Retry the original action' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[0].body).toEqual({
      entries: ['model-two', 'model-three'],
      expected_manual_catalog_revision: '5',
    });
    expect(writes[1].body).toEqual(writes[0].body);
    expect(writes[1].key).toBe(writes[0].key);
    expect(writes[0].url.pathname).toBe('/api/steward/donations/11/keys/9/models/manual');
    expect(await screen.findByRole('status')).toHaveTextContent('Candidate changes saved.');
    await waitFor(() => expect(screen.getByLabelText('Add model names manually')).toHaveValue(''));
    await view.user.type(screen.getByLabelText('Add model names manually'), 'another-model');
    expect(screen.queryByText('Candidate changes saved.')).not.toBeInTheDocument();
    expect(writes).toHaveLength(2);
  });

  it.each([200, 409, 503])('only reloads a failed list after a %i add response', async (code) => {
    let reads = 0;
    const versions: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (_input, init) => {
        if ((init?.method ?? 'GET') === 'GET') {
          reads += 1;
          if (reads === 2)
            return response({ error: { code: 'server_error', message: 'List unavailable.' } }, 503);
          return response({ ...page(), manual_catalog_revision: reads === 1 ? '5' : '6' });
        }
        versions.push(JSON.parse(String(init?.body)).expected_manual_catalog_revision);
        if (versions.length === 1 && code !== 200)
          return response(
            {
              error: { code: code === 409 ? 'conflict' : 'server_error', message: 'Check state.' },
            },
            code,
          );
        return response({ entries: [candidate], manual_catalog_revision: '6' });
      }),
    );
    const view = await renderWithProviders(
      <DonationManualCandidates role="admin" accountId="fixture-admin" donationId="11" keyId="9" />,
      { station: 'admin', role: 'admin' },
    );
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await screen.findByText('model-one');
    const input = screen.getByLabelText('Add model names manually');
    const add = screen.getByRole('button', { name: 'Add candidates' });
    await view.user.type(input, 'model-two');
    await view.user.click(add);
    await screen.findAllByRole('button', { name: 'Retry' });
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1));
    expect(input).toBeDisabled();
    expect(add).toBeDisabled();
    expect(screen.getByRole('button', { name: /Remove manual candidate/ })).toBeDisabled();
    expect(input).toHaveValue(code === 200 ? '' : 'model-two');
    if (code === 200)
      expect(screen.getByRole('status')).toHaveTextContent('Your change went through');
    if (code === 409) expect(screen.getByText(/Your input has been kept/)).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull());
    expect(reads).toBe(3);
    expect(versions).toEqual(['5']);
    expect(input).toHaveValue(code === 200 ? '' : 'model-two');
    if (code === 200) {
      expect(screen.getByRole('status')).toHaveTextContent('Candidate changes saved.');
      expect(input).toBeEnabled();
      expect(add).toBeDisabled();
      return;
    }
    if (code === 409) {
      expect(add).toBeEnabled();
      await view.user.click(add);
    } else {
      expect(input).toBeDisabled();
      await view.user.click(screen.getByRole('button', { name: 'Retry the original action' }));
    }
    await waitFor(() => expect(input).toHaveValue(''));
    expect(versions).toEqual(['5', code === 409 ? '6' : '5']);
    expect(reads).toBe(4);
  });

  it('keeps an unrelated draft when removal conflicts with a binding', async () => {
    let writes = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (_input, init) => {
        if ((init?.method ?? 'GET') === 'GET') return response(page());
        writes += 1;
        return response({ error: { code: 'conflict', message: 'Check state.' } }, 409);
      }),
    );
    const view = await renderWithProviders(
      <DonationManualCandidates role="admin" accountId="fixture-admin" donationId="11" keyId="9" />,
      { station: 'admin', role: 'admin' },
    );
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await screen.findByText('model-one');
    const input = screen.getByLabelText('Add model names manually');
    await view.user.type(input, 'draft');
    await view.user.click(screen.getByRole('button', { name: /Remove manual candidate/ }));
    expect(await screen.findByText(/If a binding still relies/)).toBeVisible();
    expect(input).toHaveValue('draft');
    expect(writes).toBe(1);
  });

  it('updates the catalog revision across searches after adding and removing a candidate', async () => {
    const extra = {
      ...candidate,
      upstream_model_id: 'model-two',
      display_name: 'model-two',
      manual_entry_id: '32',
    };
    let entries = [candidate];
    let revision = 5;
    const versions: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input), 'https://example.test');
        if ((init?.method ?? 'GET') === 'GET') {
          const term = url.searchParams.get('q') ?? '';
          const rows = entries.filter((entry) => entry.display_name.includes(term));
          const value = page();
          return response({
            ...value,
            candidates: rows,
            candidates_pagination: {
              ...value.candidates_pagination,
              total_items: String(rows.length),
            },
            manual_catalog_revision: String(revision),
          });
        }
        const body = JSON.parse(String(init?.body));
        versions.push(body.expected_manual_catalog_revision);
        if (body.expected_manual_catalog_revision !== String(revision))
          return response({ error: { code: 'conflict', message: 'Stale revision.' } }, 409);
        entries = init?.method === 'DELETE' ? [candidate] : [candidate, extra];
        return response({ entries, manual_catalog_revision: String(++revision) });
      }),
    );
    const view = await renderWithProviders(
      <DonationManualCandidates role="steward" accountId="7" donationId="11" keyId="9" />,
      { station: 'user', role: 'level5' },
    );
    // Returning to an earlier filter would normally reuse its still-fresh result.
    view.queryClient.setQueryDefaults(['user'], { staleTime: 30_000 });
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '7', username: 'fixture-steward', effective_level: 5 },
    });
    await screen.findByText('model-one');
    const search = screen.getByRole('searchbox', { name: 'Search candidate names' });
    const empty = 'No candidates match this search.';
    await view.user.type(search, 'two{Enter}');
    await screen.findByText(empty);
    await view.user.type(screen.getByLabelText('Add model names manually'), 'model-two');
    await view.user.click(screen.getByRole('button', { name: 'Add candidates' }));
    await screen.findByRole('button', { name: /Remove manual candidate model-two/ });
    await view.user.clear(search);
    await view.user.type(search, '{Enter}');
    await screen.findByText('model-one');
    const remove = await screen.findByRole('button', { name: /Remove manual candidate model-two/ });
    await waitFor(() => expect(remove).toBeEnabled());
    await view.user.click(remove);
    await waitFor(() => expect(screen.queryByText('model-two')).toBeNull());
    await view.user.type(search, 'two{Enter}');
    expect(await screen.findByText(empty)).toBeVisible();
    expect(versions).toEqual(['5', '6']);
  });

  it('keeps terminal candidates readable without exposing metadata writes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => response(page())),
    );
    await renderWithProviders(
      <DonationManualCandidates
        role="admin"
        accountId="fixture-admin"
        donationId="11"
        keyId="9"
        editable={false}
      />,
      { station: 'admin', role: 'admin' },
    );
    expect(await screen.findByText('model-one')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add candidates' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Remove manual candidate/ }),
    ).not.toBeInTheDocument();
  });
});
