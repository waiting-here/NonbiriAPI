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
  reloadList?: () => Response | Promise<Response>,
) {
  let revision = 1;
  const view = modelView(partial);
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
      if (revision > 1 && reloadList && !url.searchParams.has('upstream_model_id'))
        return reloadList();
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
    }
    expect(requests).toHaveLength(1);
  },
);
