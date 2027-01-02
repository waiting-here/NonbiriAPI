import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAdminSession } from '../../admin/data';
import { renderWithProviders } from '../../../test/unit/support';
import en from '../i18n/common/en.json';
import { ModelLimits } from './ModelLimits';

const model = 'upstream/model';
const tokenLimits = { tokens: '90', input_tokens: null, output_tokens: '50' };
const tokenUsage = { tokens: '9', input_tokens: '4', output_tokens: '5' };
const amountLimit = '340282366920938463463374607431768211.455';

function modelView(partial: boolean) {
  const costs = { credits: '12.345', calls: '2' };
  return {
    upstream_model_id: model,
    limits: { ...tokenLimits, credits: amountLimit, calls: null },
    remaining: { ...tokenLimits, credits: '0.001', calls: null },
    used: { ...tokenUsage, ...costs },
    reserved: {
      tokens: '0',
      input_tokens: '0',
      output_tokens: '0',
      credits: '0',
      calls: '0',
    },
    historical_costs_partial: partial,
    unattributed_total_tokens: '0',
    tracking_started_at: 1_800_000_000,
  };
}

function AdminQuotaEditor() {
  const session = useAdminSession();
  return session.data ? (
    <ModelLimits role="admin" donationId="7" keyId="8" accountId="fixture-admin" />
  ) : null;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function editor(
  partial: boolean,
  write: (body: Record<string, unknown>, key: string) => Response,
  reloadList?: () => Response | Promise<Response> | undefined,
  reloadModel?: () => Response | Promise<Response> | undefined,
  credits = amountLimit,
) {
  let revision = 1;
  const view = modelView(partial);
  view.limits.credits = credits;
  const requests: { body: Record<string, unknown>; key: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input), 'https://example.test');
      if (url.pathname === '/admin/api/session')
        return json({ admin: { username: 'fixture-admin' } });
      if (url.pathname !== '/admin/api/donations/7/keys/8/model-limits')
        throw new Error('Unexpected request ' + url.pathname);
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        const key = new Headers(init.headers).get('Idempotency-Key')!;
        requests.push({ body, key });
        const response = write(body, key);
        if (response.status === 409) view.limits.tokens = '80';
        revision++;
        return response;
      }
      if (revision > 1) {
        const result = url.searchParams.has('upstream_model_id') ? reloadModel?.() : reloadList?.();
        if (result) return result;
      }
      return json({
        donation_id: '7',
        key_id: '8',
        donation_revision: String(revision),
        data: [view],
        next_cursor: null,
        pagination: { page: '1', page_size: 10, total_items: '1', total_pages: '1' },
      });
    }),
  );
  const { user } = await renderWithProviders(<AdminQuotaEditor />, {
    station: 'admin',
    role: 'admin',
  });
  await user.click(await screen.findByText('Per-model quotas', { exact: true }));
  await user.click(await screen.findByRole('button', { name: 'Configure' }));
  const save = screen.getByRole('button', { name: 'Save model quotas' });
  await waitFor(() => expect(screen.getByLabelText('Total tokens')).toBeEnabled());
  return { user, requests, save };
}

afterEach(() => vi.unstubAllGlobals());

it('refreshes hidden model rules only on return and preserves the draft after a cumulative save', async () => {
  const copy = en.common.modelLimits;
  const { user, requests, save } = await editor(false, () =>
    json({ donation_id: '7', key_id: '8', donation_revision: '2' }),
  );
  const fetchMock = vi.mocked(fetch);
  const original = fetchMock.getMockImplementation()!;
  const reads: string[] = [];
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'https://example.test');
    if (url.pathname === '/admin/api/time-zones') return json({ version: 'test', zones: ['UTC'] });
    if (url.pathname === '/admin/api/donations/7/keys/8/recurring-limits') {
      reads.push(url.searchParams.get('upstream_model_id') ?? '');
      return json({
        donation_id: '7',
        key_id: '8',
        donation_revision: String(requests.length + 1),
        server_now: 1_800_000_000,
        rules: [],
      });
    }
    return original(input, init);
  });
  const toggle = (name: string) => user.click(screen.getByRole('button', { name }));
  await toggle(copy.recurring);
  await user.click(await screen.findByRole('button', { name: 'Add recurring rule' }));
  const limit = await screen.findByLabelText('Limit', { selector: 'input' });
  fireEvent.change(limit, { target: { value: '18426' } });
  expect(reads).toEqual([model]);
  await toggle(copy.cumulative);
  fireEvent.change(screen.getByLabelText('Total tokens'), { target: { value: '81' } });
  await user.click(save);
  await screen.findByText(copy.saved);
  expect(reads).toEqual([model]);
  await toggle(copy.recurring);
  await waitFor(() => expect(reads).toEqual([model, model]));
  expect(screen.getByLabelText('Limit', { selector: 'input' })).toHaveValue('18426');
  expect(requests).toHaveLength(1);
});

it.each([
  [401, 'unauthorized'],
  [403, 'forbidden'],
] as const)(
  'stops the quota editor and reports a station refusal at list load (%s)',
  async (status, code) => {
    const lost = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => json({ error: { code, message: 'Access lost.' } }, status)),
    );
    const view = await renderWithProviders(
      <ModelLimits role="steward" donationId="7" keyId="8" accountId="3" onCapabilityLoss={lost} />,
      { station: 'user', locale: 'en' },
    );
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '3', username: 'fixture', effective_level: 5 },
    });
    await view.user.click(screen.getByText('Per-model quotas', { exact: true }));
    await waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
    if (status === 401) expect(view.queryClient.getQueryData(['user', 'session'])).toBeNull();
  },
);

it.each(['list', 'detail', 'save'] as const)(
  'stops the quota editor on permission loss during %s',
  async (phase) => {
    const calls: string[] = [];
    const lost = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input), 'https://example.test');
        if (url.pathname !== '/api/steward/donations/7/keys/8/model-limits')
          throw new Error('Unexpected request ' + url.pathname);
        const kind =
          init?.method === 'PUT'
            ? 'save'
            : url.searchParams.has('upstream_model_id')
              ? 'detail'
              : 'list';
        calls.push(kind);
        if (kind === phase)
          return json(
            { error: { code: 'steward_permission_denied', message: 'Permission denied.' } },
            403,
          );
        return json({
          donation_id: '7',
          key_id: '8',
          donation_revision: '1',
          data: [modelView(false)],
          next_cursor: null,
          pagination: { page: '1', page_size: 10, total_items: '1', total_pages: '1' },
        });
      }),
    );
    const view = await renderWithProviders(
      <ModelLimits role="steward" donationId="7" keyId="8" accountId="3" onCapabilityLoss={lost} />,
      { station: 'user', locale: 'en' },
    );
    const recheck = vi.spyOn(view.queryClient, 'invalidateQueries');
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '3', username: 'fixture', effective_level: 5 },
    });
    await view.user.click(screen.getByText('Per-model quotas', { exact: true }));
    if (phase !== 'list')
      await view.user.click(await screen.findByRole('button', { name: 'Configure' }));
    if (phase === 'save') {
      const total = await screen.findByLabelText('Total tokens');
      await waitFor(() => expect(total).toBeEnabled());
      fireEvent.change(total, { target: { value: '0' } });
      await view.user.click(screen.getByRole('button', { name: 'Save model quotas' }));
    }
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'View and edit recurring and per-model quotas',
    );
    expect(lost).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /retry|save model quotas/i })).toBeNull();
    expect(calls).toEqual(
      phase === 'list'
        ? ['list']
        : phase === 'detail'
          ? ['list', 'detail']
          : ['list', 'detail', 'save'],
    );
    expect(view.queryClient.getQueryState(['user', 'session'])?.isInvalidated).toBe(true);
    expect(
      recheck.mock.calls.filter(([options]) => options?.queryKey?.[1] === 'session'),
    ).toHaveLength(1);
  },
);

it('replays the same token edit and keeps the other four budgets on a fresh model', async () => {
  let attempt = 0;
  const { user, requests, save } = await editor(false, () =>
    ++attempt === 1
      ? json({}, 503)
      : json({
          donation_id: '7',
          key_id: '8',
          donation_revision: '2',
        }),
  );
  expect(screen.queryByText(/records still available/)).not.toBeInTheDocument();
  expect(screen.getByLabelText('Credits')).toHaveValue(amountLimit);
  const total = screen.getByLabelText('Total tokens');
  fireEvent.change(total, { target: { value: '0' } });
  await user.click(save);
  await user.click(await screen.findByRole('button', { name: 'Retry the same save' }));
  await screen.findByText('Model quotas saved.');
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[0]?.key).toBeTruthy();
  expect(requests[0]?.body).toEqual({
    ...tokenLimits,
    tokens: '0',
    credits: amountLimit,
    calls: null,
    expected_revision: '1',
    upstream_model_id: model,
  });
});

it('preserves the edited field, adopts unrelated concurrent edits, and clears a credit limit explicitly', async () => {
  let attempt = 0;
  const { user, requests, save } = await editor(true, () =>
    ++attempt === 1
      ? json({ error: { code: 'conflict' } }, 409)
      : json({
          donation_id: '7',
          key_id: '8',
          donation_revision: '3',
        }),
  );
  const credit = screen.getByLabelText('Credits');
  expect(credit).toHaveValue(amountLimit);
  expect(screen.getByText(/records still available/)).toBeVisible();
  await user.clear(credit);
  await user.click(save);
  const reapply = await screen.findByRole('button', {
    name: 'Apply my edits to the latest settings',
  });
  await waitFor(() => expect(reapply).toBeEnabled());
  await user.click(reapply);
  await waitFor(() => expect(save).toBeEnabled());
  expect(screen.getByLabelText('Total tokens')).toHaveValue('80');
  expect(credit).toHaveValue('');
  await user.click(save);
  await screen.findByText('Model quotas saved.');
  expect(requests[1]?.body).toEqual({
    ...tokenLimits,
    tokens: '80',
    credits: null,
    calls: null,
    upstream_model_id: model,
    expected_revision: '2',
  });
});

it('shows pending model searches, preserves spacing and checks the byte limit before sending', async () => {
  const received: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'https://example.test');
      if (url.pathname === '/admin/api/session')
        return json({ admin: { username: 'fixture-admin' } });
      expect(url.pathname).toBe('/admin/api/donations/7/keys/8/model-limits');
      received.push(url.searchParams.get('q') ?? '');
      return json({
        donation_id: '7',
        key_id: '8',
        donation_revision: '1',
        data: [],
        next_cursor: null,
        pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
      });
    }),
  );
  const { user } = await renderWithProviders(<AdminQuotaEditor />, {
    station: 'admin',
    role: 'admin',
  });
  const copy = en.common;
  const labels = copy.modelLimits;
  await user.click(await screen.findByText(labels.title));
  expect(await screen.findByText(labels.emptyHelp)).toBeVisible();
  const field = screen.getByLabelText(labels.model);
  const search = screen.getByRole('button', { name: labels.searchAction });
  const fit = ' ' + '蓝'.repeat(682) + ' ';
  fireEvent.change(field, { target: { value: fit } });
  expect(field).toHaveAccessibleDescription(copy.searchNotApplied);
  expect(screen.getByText(copy.searchNotApplied)).toHaveAttribute('role', 'status');
  expect(received).toEqual(['']);
  await user.click(search);
  expect(await screen.findByText(labels.filteredHelp)).toBeVisible();
  expect(screen.queryByText(labels.emptyHelp)).toBeNull();
  expect(screen.queryByText(copy.searchNotApplied)).toBeNull();
  expect(received).toEqual(['', fit]);
  fireEvent.change(field, { target: { value: fit + 'x' } });
  expect(search).toBeDisabled();
  expect(field).toHaveAccessibleDescription(copy.searchTooManyBytes.replace('{{limit}}', '2048'));
  expect(field).toHaveValue(fit + 'x');
  fireEvent.submit(search.closest('form')!);
  expect(received).toEqual(['', fit]);
  await user.click(screen.getByRole('button', { name: copy.resetFilter }));
  expect(field).toHaveValue('');
  expect(search).toBeEnabled();
  expect(await screen.findByText(labels.emptyHelp)).toBeVisible();
  expect(received.every((value) => value === '' || value === fit)).toBe(true);
});

it.each(['reordered', 'missing', 'typing'])(
  'restores a model action after a failed list refresh (%s)',
  async (scenario) => {
    let reloads = 0;
    let respond!: (response: Response) => void;
    const later = new Promise<Response>((resolve) => {
      respond = resolve;
    });
    const receipt = { donation_id: '7', key_id: '8', donation_revision: '2' };
    const { user, requests, save } = await editor(
      false,
      () => json(receipt),
      () => (++reloads === 1 ? json({}, 503) : later),
    );
    const copy = en.common.modelLimits;
    fireEvent.change(screen.getByLabelText(copy.tokens), { target: { value: '43' } });
    await user.click(save);
    await waitFor(() => expect(reloads).toBe(1));
    await user.click(screen.getByRole('button', { name: copy.back }));
    const retry = await screen.findByRole('button', { name: en.common.retry });
    expect(retry).toHaveFocus();
    await user.click(retry);
    await waitFor(() => expect(reloads).toBe(2));
    const field = screen.getByLabelText(copy.model);
    if (scenario === 'typing') await user.type(field, 'elsewhere');
    const data = [{ ...modelView(false), upstream_model_id: 'upstream/other' }];
    if (scenario !== 'missing') data.push(modelView(false));
    respond(
      json({
        ...receipt,
        data,
        next_cursor: null,
        pagination: {
          page: '1',
          page_size: 10,
          total_items: String(data.length),
          total_pages: '1',
        },
      }),
    );
    const buttons = await screen.findAllByRole('button', { name: copy.edit });
    expect(buttons).toHaveLength(data.length);
    if (scenario === 'typing') {
      expect(field).toHaveFocus();
      expect(field).toHaveValue('elsewhere');
    } else if (scenario === 'missing') {
      expect(screen.getByRole('group', { name: copy.title })).toHaveFocus();
    } else {
      expect(buttons[1]).toHaveFocus();
      await user.click(buttons[1]!);
      expect(await screen.findByText(copy.saved)).toBeVisible();
      expect(screen.queryByRole('alert')).toBeNull();
    }
    expect(requests).toHaveLength(1);
  },
);

it.each(['saved', 'conflict'])(
  'retries only the failed model list without losing the newer draft (%s)',
  async (result) => {
    let lists = 0;
    let details = 0;
    const copy = en.common.modelLimits;
    const { user, requests, save } = await editor(
      false,
      () =>
        result === 'conflict'
          ? json({ error: { code: 'conflict' } }, 409)
          : json({ donation_id: '7', key_id: '8', donation_revision: '2' }),
      () => (++lists <= 2 ? json({}, 503) : undefined),
      () => {
        details++;
        return undefined;
      },
    );
    const field = screen.getByLabelText(copy.tokens);
    fireEvent.change(field, { target: { value: '43' } });
    await user.click(save);
    const retry = await screen.findByRole('button', { name: copy.retryList });
    await waitFor(() => expect(field).toBeEnabled());
    if (result === 'saved') fireEvent.change(field, { target: { value: '41' } });
    expect(retry).toBeVisible();
    await user.click(retry);
    await waitFor(() => expect(lists).toBe(2));
    await waitFor(() => expect(retry).toHaveFocus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(lists).toBe(3));
    await waitFor(() => expect(screen.queryByRole('button', { name: copy.retryList })).toBeNull());
    expect(field).toHaveValue(result === 'saved' ? '41' : '43');
    expect(details).toBe(1);
    expect(requests).toHaveLength(1);
    if (result === 'conflict') {
      expect(screen.getByRole('button', { name: copy.reload })).toBeEnabled();
      expect(screen.getByText(copy.conflict).closest('[role="status"]')).toHaveFocus();
    }
  },
);

it('keeps model read failures separate when both refreshes fail', async () => {
  let lists = 0;
  let details = 0;
  const copy = en.common.modelLimits;
  const { user, requests, save } = await editor(
    false,
    () => json({ donation_id: '7', key_id: '8', donation_revision: '2' }),
    () => (++lists === 1 ? json({}, 503) : undefined),
    () => (++details === 1 ? json({}, 503) : undefined),
  );
  fireEvent.change(screen.getByLabelText(copy.tokens), { target: { value: '43' } });
  await user.click(save);
  await screen.findByText(copy.saved);
  const retry = await screen.findByRole('button', { name: copy.retryModel });
  await user.click(await screen.findByRole('button', { name: copy.retryList }));
  await waitFor(() => expect(screen.queryByRole('button', { name: copy.retryList })).toBeNull());
  expect(retry).toBeVisible();
  expect(retry).toHaveFocus();
  expect(details).toBe(1);
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.getByText(copy.saved)).toHaveFocus();
  expect(lists).toBe(2);
  expect(details).toBe(2);
  expect(requests).toHaveLength(1);
});

it('leaves a new quota edit in focus when the list retry finishes', async () => {
  let lists = 0;
  let complete!: (response: Response) => void;
  const later = new Promise<Response>((resolve) => {
    complete = resolve;
  });
  const copy = en.common.modelLimits;
  const receipt = { donation_id: '7', key_id: '8', donation_revision: '2' };
  const { user, requests, save } = await editor(
    false,
    () => json(receipt),
    () => (++lists === 1 ? json({}, 503) : later),
  );
  const field = screen.getByLabelText(copy.tokens);
  fireEvent.change(field, { target: { value: '43' } });
  await user.click(save);
  await user.click(await screen.findByRole('button', { name: copy.retryList }));
  await waitFor(() => expect(lists).toBe(2));
  await user.clear(field);
  await user.type(field, '41');
  complete(
    json({
      ...receipt,
      data: [modelView(false)],
      next_cursor: null,
      pagination: { page: '1', page_size: 10, total_items: '1', total_pages: '1' },
    }),
  );
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(field).toHaveFocus();
  expect(field).toHaveValue('41');
  expect(requests).toHaveLength(1);
});

function refreshedModel(tokens: string | null, calls: string | null) {
  const view = modelView(false);
  return json({
    donation_id: '7',
    key_id: '8',
    donation_revision: '3',
    data: [{ ...view, limits: { ...view.limits, tokens, calls } }],
    next_cursor: null,
    pagination: { page: '1', page_size: 10, total_items: '1', total_pages: '1' },
  });
}

it.each(['70', '80', null])(
  'checks the limits actually reviewed before applying an edit (latest total %s)',
  async (tokens) => {
    let details = 0;
    let writes = 0;
    const copy = en.common.modelLimits;
    const { user, requests, save } = await editor(
      false,
      () =>
        ++writes === 1
          ? json({ error: { code: 'conflict' } }, 409)
          : json({ donation_id: '7', key_id: '8', donation_revision: '4' }),
      undefined,
      () => (++details === 1 ? undefined : refreshedModel(tokens, '6')),
    );
    const total = screen.getByLabelText(copy.tokens);
    fireEvent.change(total, { target: { value: '42' } });
    await user.click(save);
    const review = await screen.findByRole('button', { name: copy.reload });
    await screen.findByText('Current Total tokens limit · 80');
    await user.click(review);
    await waitFor(() => expect(screen.getByLabelText(copy.calls)).toHaveValue('6'));
    if (tokens !== '80') {
      expect(save).toBeDisabled();
      expect(total).toHaveValue('42');
      expect(
        screen.getByText('Current Total tokens limit · ' + (tokens ?? copy.unlimited)),
      ).toBeVisible();
      fireEvent.submit(save.closest('form')!);
      expect(requests).toHaveLength(1);
      await user.click(review);
    }
    await waitFor(() => expect(save).toBeEnabled());
    expect(requests).toHaveLength(1);
    await user.click(save);
    await screen.findByText(copy.saved);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.body).toMatchObject({ tokens: '42', calls: '6', expected_revision: '3' });
  },
);

it('keeps a second field edited during review separate from the first confirmation', async () => {
  let details = 0;
  let complete!: (response: Response) => void;
  const later = new Promise<Response>((resolve) => {
    complete = resolve;
  });
  const copy = en.common.modelLimits;
  const { user, requests, save } = await editor(
    false,
    () => json({ error: { code: 'conflict' } }, 409),
    undefined,
    () => (++details === 1 ? undefined : later),
  );
  const total = screen.getByLabelText(copy.tokens);
  fireEvent.change(total, { target: { value: '43' } });
  await user.click(save);
  const review = await screen.findByRole('button', { name: copy.reload });
  await screen.findByText('Current Total tokens limit · 80');
  await user.click(review);
  await waitFor(() => expect(details).toBe(2));
  const calls = screen.getByLabelText(copy.calls);
  await user.type(calls, '4');
  complete(refreshedModel('80', '6'));
  await screen.findByText('Current Calls limit · 6');
  expect(total).toHaveValue('43');
  expect(calls).toHaveValue('4');
  expect(calls).toHaveFocus();
  expect(save).toBeDisabled();
  expect(requests).toHaveLength(1);
});

it('keeps the fractional zero in an unfinished credit edit without saving a no-op', async () => {
  const { user, requests, save } = await editor(
    false,
    () => json({ donation_id: '7', key_id: '8', donation_revision: '2' }),
    undefined,
    undefined,
    '1',
  );
  const credit = screen.getByLabelText('Credits');
  await user.type(credit, '.0');
  expect(credit).toHaveValue('1.0');
  expect(save).toBeDisabled();
  fireEvent.submit(save.closest('form')!);
  expect(requests).toHaveLength(0);
  await user.keyboard('50');
  expect(credit).toHaveValue('1.050');
  await user.click(save);
  await screen.findByText(en.common.modelLimits.saved);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.body).toMatchObject({ credits: '1.05', expected_revision: '1' });
});

it('keeps typed digits and a blank limit when they match the pre-conflict values', async () => {
  let writes = 0;
  const copy = en.common.modelLimits;
  const { user, requests, save } = await editor(
    false,
    () =>
      ++writes === 1
        ? json({ error: { code: 'conflict' } }, 409)
        : json({ donation_id: '7', key_id: '8', donation_revision: '4' }),
    undefined,
    () => refreshedModel('80', '6'),
  );
  const total = screen.getByLabelText(copy.tokens);
  const calls = screen.getByLabelText(copy.calls);
  fireEvent.change(total, { target: { value: '42' } });
  await user.type(calls, '7');
  await user.click(save);
  await screen.findByText('Current Total tokens limit · 80');
  await screen.findByText('Current Calls limit · 6');
  await user.clear(total);
  await user.type(total, '900');
  expect(total).toHaveValue('900');
  await user.clear(calls);
  expect(calls).toHaveValue('');
  expect(save).toBeDisabled();
  expect(requests).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: copy.reload }));
  await waitFor(() => expect(save).toBeEnabled());
  await user.click(save);
  await screen.findByText(copy.saved);
  expect(requests).toHaveLength(2);
  expect(requests[1]?.body).toMatchObject({ tokens: '900', calls: null, expected_revision: '3' });
});

it('replaces a stale comparison with a local read retry when rechecking fails', async () => {
  let details = 0;
  const copy = en.common.modelLimits;
  const { user, requests, save } = await editor(
    false,
    () => json({ error: { code: 'conflict' } }, 409),
    undefined,
    () => {
      details++;
      if (details === 1) return undefined;
      return details === 2 ? json({}, 503) : refreshedModel('70', null);
    },
  );
  const total = screen.getByLabelText(copy.tokens);
  fireEvent.change(total, { target: { value: '43' } });
  await user.click(save);
  await screen.findByText('Current Total tokens limit · 80');
  await user.click(await screen.findByRole('button', { name: copy.reload }));
  const retry = await screen.findByRole('button', { name: copy.retryModel });
  expect(screen.queryByText('Current Total tokens limit · 80')).toBeNull();
  expect(screen.queryByRole('button', { name: copy.reload })).toBeNull();
  expect(retry.closest('form')).toBe(save.closest('form'));
  expect(screen.getByText(copy.stale)).toBeVisible();
  expect(total).toHaveValue('43');
  expect(save).toBeDisabled();
  expect(retry).toHaveFocus();
  await user.keyboard('{Enter}');
  const fresh = await screen.findByText('Current Total tokens limit · 70');
  expect(fresh.closest('[role="status"]')).toHaveFocus();
  expect(screen.queryByText(copy.stale)).toBeNull();
  expect(total).toHaveValue('43');
  expect(save).toBeDisabled();
  expect(requests).toHaveLength(1);
});
