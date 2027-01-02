import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { ClientModelField } from './ClientModelField';

const browserChunk = vi.hoisted(() => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release, requested: vi.fn() };
});
vi.mock('./ClientModelBrowser', async (original) => {
  browserChunk.requested();
  await browserChunk.pending;
  return original();
});

it('loads the open source only and keeps the chosen model and search across pages and visits', async () => {
  const calls: URL[] = [];
  const names = Array.from({ length: 12 }, (_, i) => 'embed-' + (i + 1));
  names.push("reader's-v2");
  let failCharity = true;
  let finishPage!: () => void;
  const waiting = new Promise<void>((resolve) => {
    finishPage = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(input, window.location.origin);
      calls.push(url);
      if (url.pathname === '/api/charity/models') {
        expect(url.searchParams.get('allowed_for_me')).toBe('true');
        expect(url.searchParams.get('available_for_me')).toBe('true');
        if (failCharity)
          return Response.json(
            { error: { code: 'internal', message: 'Catalog unavailable' } },
            { status: 500 },
          );
        return Response.json({
          models: [],
          donation_intake: 'open',
          server_now: 1800000000,
          pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
        });
      }
      if (url.pathname === '/api/model-preflight') {
        expect(url.searchParams.get('model')).toBe("mine/reader's-v2");
        return Response.json({
          model: "mine/reader's-v2",
          scope: 'personal',
          found: true,
          has_caller_key: true,
          feature_enabled: true,
          charity_suspended: false,
          model_enabled: true,
          user_level: 1,
          allowed_levels: [],
          level_allowed: true,
          required_milli: 0,
          balance_sufficient: true,
          currently_available: true,
          availability: 'available',
          model_types: ['embeddings', 'responses'],
          usable_types: ['embeddings', 'responses'],
          auto_ignore_unsupported_parameters: true,
          requested_type_supported: true,
        });
      }
      expect(url.pathname).toBe('/api/models');
      expect(url.searchParams.get('connection_state')).toBe('available');
      const q = url.searchParams.get('q') ?? '';
      const filtered = names.filter((name) => ('mine/' + name).includes(q));
      const page = Number(url.searchParams.get('page'));
      const size = Number(url.searchParams.get('page_size'));
      if (page === 2) await waiting;
      return Response.json({
        data: filtered.slice((page - 1) * size, page * size).map((name) => ({
          id: String(names.indexOf(name) + 1),
          provider: 'mine',
          model: name,
          full_name: 'mine/' + name,
          model_types: ['embeddings', 'responses'],
          route_strategy: 'ordered',
          silent_retry: false,
          transport_rule: 'passthrough',
          flatten_tool_calls: false,
          cloudflare_proxy_mode: 'legacy',
          cloudflare_proxy_enabled: false,
          revision: '1',
          binding_revision: '1',
          binding_count: '1',
          created_at: 1700000000,
          updated_at: 1700000000,
        })),
        next_cursor: null,
        pagination: {
          page: String(page),
          page_size: size,
          total_items: String(filtered.length),
          total_pages: String(Math.max(1, Math.ceil(filtered.length / size))),
        },
      });
    }),
  );
  const view = await renderWithProviders(<ClientModelField accountId="1" />, { station: 'user' });
  expect(calls).toHaveLength(0);
  const opener = screen.getByRole('button', { name: 'Choose a model' });
  expect(browserChunk.requested).not.toHaveBeenCalled();
  await view.user.click(opener);
  expect(await screen.findByRole('status')).toHaveTextContent('Loading');
  await view.user.click(screen.getByRole('button', { name: 'Close' }));
  await act(async () => {
    browserChunk.release();
  });
  await waitFor(() => expect(opener).toHaveFocus());
  expect(calls).toHaveLength(0);
  await view.user.click(opener);
  const dialog = within(screen.getByRole('dialog'));
  const error = within(await dialog.findByRole('alert'));
  failCharity = false;
  await view.user.click(error.getByRole('button'));
  await dialog.findByText('No models available');
  expect(calls.map((url) => url.pathname)).toEqual(['/api/charity/models', '/api/charity/models']);
  await view.user.click(dialog.getByRole('tab', { name: 'My models' }));
  expect(await dialog.findByText('mine/embed-10')).toBeVisible();
  await view.user.click(dialog.getByRole('button', { name: 'Next' }));
  const heading = dialog.getByRole('heading', { name: 'Available models' });
  expect(heading).toHaveFocus();
  const search = dialog.getByRole('searchbox', { name: 'Search models' });
  await view.user.type(search, 'mis');
  finishPage();
  const target = "mine/reader's-v2";
  expect(await dialog.findByText(target)).toBeVisible();
  expect(search).toHaveFocus();
  expect(search).toHaveValue('mis');
  await view.user.selectOptions(dialog.getByRole('combobox', { name: 'Items per page' }), '20');
  expect(await dialog.findByText('mine/embed-1')).toBeVisible();
  expect(heading).toHaveFocus();
  await view.user.type(search, 'sing{Enter}');
  await dialog.findByText('No matching models');
  await view.user.clear(search);
  await view.user.type(search, "reader's{Enter}");
  const result = await dialog.findByRole('button', { name: 'Choose ' + target });
  await view.user.click(dialog.getByRole('button', { name: 'Copy ' + target }));
  expect(await navigator.clipboard.readText()).toBe(target);
  expect(screen.getByRole('dialog')).toBeVisible();
  await view.user.click(within(result).getByText(target));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByText(target)).toBeVisible();
  expect(screen.getByText(/preflight/i)).toBeVisible();
  expect(calls.filter((url) => url.pathname === '/api/model-preflight')).toHaveLength(0);
  await view.user.click(screen.getByText('Supported APIs'));
  expect(screen.getByText('/v1/embeddings')).toBeVisible();
  const checks = within(screen.getByRole('region', { name: 'Before you call' }));
  expect(await checks.findByText('A provider key is available')).toBeVisible();
  expect(checks.getByText(/sends no requests to providers/i)).toBeVisible();
  expect(checks.queryByText('Site API key')).toBeNull();
  expect(checks.queryByText(/Create a site API key/)).toBeNull();
  expect(calls.filter((url) => url.pathname === '/api/model-preflight')).toHaveLength(1);
  expect(calls.some((url) => url.pathname.startsWith('/v1/'))).toBe(false);
  expect(screen.queryByText('/v1/chat/completions')).not.toBeInTheDocument();
  const body = screen
    .getByRole('button', { name: 'Copy Example JSON body' })
    .parentElement!.querySelector('code')!;
  expect(JSON.parse(body.textContent!)).toEqual({
    model: target,
    input:
      'How does a comet differ from an asteroid? Give one example of each for a middle school class.',
  });
  const callsBefore = calls.length;
  await view.queryClient.invalidateQueries();
  expect(calls.slice(callsBefore).map((url) => url.pathname)).toEqual(['/api/model-preflight']);
  expect(screen.getByRole('link', { name: 'Open request debugging' })).toHaveAttribute(
    'href',
    "/debug?model=mine%2Freader's-v2&model_type=embeddings",
  );
  const policy = 'Unsupported sampling parameters may be ignored';
  expect(screen.queryByText(policy)).not.toBeInTheDocument();
  await view.user.selectOptions(
    screen.getByRole('combobox', { name: 'Supported APIs' }),
    'responses',
  );
  expect(await screen.findByText(policy)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Open request debugging' })).toHaveAttribute(
    'href',
    "/debug?model=mine%2Freader's-v2&model_type=responses",
  );
  await view.user.click(screen.getByText('Supported APIs'));
  const closedCount = calls.length;
  await view.queryClient.invalidateQueries();
  expect(calls).toHaveLength(closedCount);
  const change = screen.getByRole('button', { name: 'Change model' });
  await view.user.click(change);
  expect(screen.getByRole('tab', { name: 'My models' })).toHaveAttribute('aria-selected', 'true');
  expect(await screen.findByRole('searchbox')).toHaveValue("reader's");
  await view.user.keyboard('{Escape}');
  await waitFor(() => expect(change).toHaveFocus());
});
