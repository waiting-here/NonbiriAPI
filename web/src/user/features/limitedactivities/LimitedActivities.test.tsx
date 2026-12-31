import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { limitedActivity, activityExchange } from '../../../../test/fixtures/limitedActivities';
import { PictureBookPage, LimitedActivitiesSection } from './LimitedActivities';
function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
const session = {
  user: {
    id: '1',
    username: 'fixture-user',
    avatar: null,
    avatar_url: null,
    guild_nick: null,
    guild_avatar_url: null,
    lang: 'en',
    is_banned: false,
    banned_until: null,
    charity_suspended_until: null,
    endpoint_limit: null,
    effective_endpoint_limit: '10',
    rpm_limit: null,
    effective_rpm_limit: '60',
    concurrency_limit: null,
    effective_concurrency_limit: '5',
    global_rpm_limit: null,
    effective_global_rpm_limit: '60',
    light_rpm_limit: null,
    effective_light_rpm_limit: '30',
    light_concurrency_limit: null,
    effective_light_concurrency_limit: '15',
    balance: '0',
    game_balance: '0',
    donation_credit: '0',
    effective_level: 1,
    level_display_name: 'Lv1',
    game_profile_public: false,
    charity_profile_public: false,
    automatic_restrictions: [],
    created_at: 1_700_000_000,
    updated_at: 1_700_000_001,
    usage: {
      total_requests: '0',
      total_uncached_input_tokens: '0',
      total_cache_write_input_tokens: '0',
      total_cache_read_input_tokens: '0',
      total_output_tokens: '0',
      total_prompt_tokens: '0',
      total_completion_tokens: '0',
      total_unknown_usage_requests: '0',
    },
  },
};
describe('limited activity user experience', () => {
  it('opens a hidden activity directly and reuses an uncertain exchange', async () => {
    const writes: { key: string | null; body: string }[] = [];
    let finishWalletRead!: (response: Response) => void;
    const finalWalletRead = new Promise<Response>((resolve) => {
      finishWalletRead = resolve;
    });
    const currentWallet = { general: '8000', sketch_paper: '2', sketch_brush: '0' };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path.endsWith('/session')) return reply(session);
        if (path.endsWith('/wallet')) {
          if (writes.length === 2) return finalWalletRead;
          if (writes.length === 1) return reply(currentWallet);
          return reply({ general: '10000', sketch_paper: '0', sketch_brush: '0' });
        }
        if (path.endsWith('/exchange')) {
          writes.push({
            key: new Headers(init?.headers).get('Idempotency-Key'),
            body: String(init?.body),
          });
          if (writes.length === 1) throw new TypeError('connection lost');
          return reply(activityExchange());
        }
        const detail = limitedActivity();
        if (writes.length) {
          detail.revision = '2';
          detail.module_config.paper_price = '2750.5';
          detail.status = 'paused';
          detail.paused = true;
        }
        return reply(detail);
      }),
    );
    const rendered = await renderWithProviders(<PictureBookPage />, {
      station: 'user',
      role: 'user',
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Confirm exchange' })).toBeEnabled(),
    );
    await rendered.user.click(screen.getByRole('button', { name: 'Confirm exchange' }));
    await screen.findByText(/waiting for the last exchange/i);
    await screen.findByText('8,000');
    expect(JSON.parse(writes[0].body)).toEqual({
      asset: 'sketch_paper',
      quantity: '1',
      expected_unit_price: '1000',
    });
    expect(document.querySelector('.limited-exchange-cost')).toHaveTextContent('1,000');
    expect(document.querySelector('.limited-exchange-cost')).not.toHaveTextContent('2,750.5');
    expect(screen.getByLabelText('Quantity')).toBeDisabled();
    await rendered.user.click(screen.getByRole('button', { name: 'Retry the same exchange' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(screen.getByText('8,000')).toBeVisible();
    expect(screen.queryByText('9,000')).toBeNull();
    finishWalletRead(reply(currentWallet));
    expect(await screen.findByText(/^Exchanged /)).toHaveTextContent(
      'Exchanged 1 Sketch paper · General credits charged 1,000',
    );
    expect(writes[0]).toEqual(writes[1]);
  });
  it('keeps both the selected item and full quantity through a price conflict', async () => {
    const writes: { key: string | null; body: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path.endsWith('/session')) return reply(session);
        if (path.endsWith('/wallet'))
          return reply({ general: '30000', sketch_paper: '0', sketch_brush: '0' });
        if (path.endsWith('/exchange')) {
          writes.push({
            key: new Headers(init?.headers).get('Idempotency-Key'),
            body: String(init?.body),
          });
          if (writes.length === 1)
            return reply({ error: { code: 'conflict', message: 'Stale price' } }, 409);
          const success = activityExchange();
          Object.assign(success.receipt, {
            asset: 'sketch_brush',
            quantity: '2',
            unit_price: '12000',
            cost: '24000',
            config_revision: '2',
          });
          return reply(success);
        }
        const detail = limitedActivity();
        if (writes.length) {
          detail.revision = '2';
          detail.module_config.brush_price = '12000';
        }
        return reply(detail);
      }),
    );
    const rendered = await renderWithProviders(<PictureBookPage />, {
      station: 'user',
      role: 'user',
    });
    const quantity = await screen.findByLabelText('Quantity');
    const submit = screen.getByRole('button', { name: 'Confirm exchange' });
    await rendered.user.selectOptions(screen.getByRole('combobox'), 'sketch_brush');
    await rendered.user.clear(quantity);
    const oversized = '1'.repeat(40);
    await rendered.user.paste(oversized);
    expect(quantity).toHaveValue(oversized);
    expect(submit).toBeDisabled();
    await rendered.user.clear(quantity);
    await rendered.user.type(quantity, '2');
    await rendered.user.click(submit);
    expect(await screen.findByText(/price changed/i)).toBeVisible();
    expect(screen.queryByText('Stale price')).not.toBeInTheDocument();
    expect(quantity).toHaveValue('2');
    expect(screen.getByRole('combobox')).toHaveValue('sketch_brush');
    expect(document.querySelector('.limited-exchange-cost')).toHaveTextContent('24,000');
    expect(writes).toHaveLength(1);
    await rendered.user.click(submit);
    expect(await screen.findByText(/^Exchanged /)).toHaveTextContent('24,000');
    expect(writes.map(({ body }) => JSON.parse(body))).toEqual([
      { asset: 'sketch_brush', quantity: '2', expected_unit_price: '10000' },
      { asset: 'sketch_brush', quantity: '2', expected_unit_price: '12000' },
    ]);
    expect(writes[0].key).not.toEqual(writes[1].key);
  });
  it('uses the public directory and shows no entry when it is hidden', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith('/session') ? reply(session) : reply([]),
      ),
    );
    await renderWithProviders(<LimitedActivitiesSection />, { station: 'user', role: 'user' });
    await screen.findByText('No limited-time activities are listed.');
    expect(screen.queryByRole('link', { name: 'View activity' })).toBeNull();
  });
});

it('shows the scheduled opening window and the next step without offering premature entry', async () => {
  const activity = {
    ...limitedActivity(),
    status: 'scheduled',
    starts_at: 1900000000,
    ends_at: 1900003600,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/session') ? reply(session) : reply([activity]),
    ),
  );
  await renderWithProviders(<LimitedActivitiesSection />, { station: 'user', role: 'user' });
  await screen.findByText('Not started');
  expect(
    screen.getByText('You can enter when it opens. Check the start time.'),
  ).toBeInTheDocument();
  const schedule = screen.getByText(/Schedule:/).closest('p')!;
  const boundaries = Array.from(schedule.querySelectorAll('time'));
  expect(boundaries.map((el) => el.dateTime)).toEqual(
    [activity.starts_at, activity.ends_at].map((at) => new Date(at * 1000).toISOString()),
  );
  for (const boundary of boundaries) expect(boundary).toHaveTextContent(/UTC/);
  expect(screen.getByRole('link', { name: /View activity: Picture book/ })).toHaveAttribute(
    'href',
    '/activities/picture-book',
  );
  expect(screen.queryByRole('button', { name: 'Confirm exchange' })).not.toBeInTheDocument();
});
