import { creditFund } from '../../../test/fixtures/creditFund';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { adminPageKeys } from '../features/operations/adminPages';
import type { ActivitiesConfig, Period, Pool } from '../features/operations/economy';
import { ActivitiesPage } from './ActivitiesPage';

vi.mock('../features/attendance/AttendanceManagement', () => ({
  AttendanceManagement: () => null,
}));

const previousPeriod: Period = {
  id: `thu_${'A'.repeat(22)}`,
  period_key: '2026-09-10',
  opens_at: Date.parse('2026-09-10T00:00:00+08:00') / 1_000,
  closes_at: Date.parse('2026-09-11T00:00:00+08:00') / 1_000,
  state: 'configuration_error',
  revision: '9',
  literature: 'Previous announcement',
  entry: '1',
  per_user_limit: 2,
  pumps_bp: { platform: 100, welfare: 200, next_pool: 300 },
  current_pool_id: `pol_${'A'.repeat(22)}`,
  next_pool_id: `pol_${'B'.repeat(21)}A`,
  settlement: null,
  created_at: 1_700_000_000,
  terminal_at: null,
};

const scheduled: Period = {
  ...previousPeriod,
  state: 'configured',
  period_key: '2026-09-17',
  opens_at: Date.parse('2026-09-17T00:00:00+08:00') / 1_000,
  closes_at: Date.parse('2026-09-18T00:00:00+08:00') / 1_000,
};

const welfarePool: Pool = {
  id: `pol_${'C'.repeat(21)}A`,
  pool_type: 'welfare',
  period_id: null,
  period_date: null,
  state: 'open',
  revision: '3',
  balance: '50',
  created_at: 1_700_000_000,
  closed_at: null,
};

function installActivities(
  initialPeriod: Period | null,
  rejectWrite = false,
  pool?: Pool,
  clock: () => number | null = () => Date.now(),
) {
  let period = initialPeriod;
  let config: ActivitiesConfig = {
    revision: '4',
    master_enabled: false,
    loan_enabled: false,
    loan_tiers: ['10000', '100000', '1000000'],
    loan_a: '0.9',
    loan_b: '1.3',
    welfare: { enabled: false, threshold: '1', cap: '2' },
    thursday: { enabled: false },
  };
  const writes: Record<string, unknown>[] = [];
  const reply = (body: unknown) =>
    new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json' },
    });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      const method = init?.method ?? 'GET';
      if (
        method === 'GET' &&
        url.pathname === '/admin/api/time-context' &&
        url.search === '?clock=1'
      )
        return reply({ mode: 'site', offset_minutes: -210, server_now_ms: clock() });
      if (method === 'GET' && url.pathname === '/admin/api/session')
        return reply({ admin: { username: 'fixture-admin' } });
      if (method === 'GET' && url.pathname === '/admin/api/activities/config') return reply(config);
      if (method === 'PATCH' && url.pathname === '/admin/api/activities/config') {
        const body = JSON.parse(String(init?.body));
        writes.push(body);
        const { expected_revision, ...fields } = body;
        if (expected_revision !== config.revision) return new Response(null, { status: 409 });
        config = { ...fields, revision: String(Number(config.revision) + 1) };
        return reply(config);
      }
      if (method === 'GET' && url.pathname === '/admin/api/activities/thursday')
        return reply({ period: period?.state === 'settled' ? null : period });
      if (method === 'GET' && url.pathname === '/admin/api/pools')
        return reply({
          data: pool ? [pool] : [],
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: pool ? '1' : '0', total_pages: '1' },
        });
      if (method === 'GET' && url.pathname === '/admin/api/credit-fund') return reply(creditFund);
      if (method === 'PUT' && url.pathname === '/admin/api/activities/thursday/next') {
        const body = JSON.parse(String(init?.body)) as Pick<
          Period,
          'period_key' | 'opens_at' | 'entry' | 'literature' | 'per_user_limit' | 'pumps_bp'
        >;
        writes.push(body);
        if (rejectWrite)
          return new Response(
            JSON.stringify({
              error: { code: 'conflict', message: 'revision changed', source: 'platform' },
            }),
            { status: 409, headers: { 'content-type': 'application/json' } },
          );
        config = { ...config, revision: String(Number(config.revision) + 1) };
        period = {
          ...previousPeriod,
          period_key: body.period_key,
          opens_at: body.opens_at,
          closes_at: body.opens_at + 86_400,
          entry: body.entry,
          literature: body.literature,
          per_user_limit: body.per_user_limit,
          pumps_bp: body.pumps_bp,
          state: 'configured',
          revision: '1',
        };
        return reply(period);
      }
      throw new Error(`Unexpected activity request: ${method} ${url.pathname}`);
    }),
  );
  return writes;
}

async function renderActivities() {
  const view = await renderWithProviders(<ActivitiesPage />, {
    station: 'admin',
    role: 'admin',
    route: '/activities',
  });
  const entry = await screen.findByLabelText('Entry (credits)');
  return { ...view, entry };
}

// Each endpoint can wrap independently on small screens.
const scheduledWindow = (range: string) => (_text: string, element: Element | null) =>
  element?.textContent === range;

describe('automatic activity schedules', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-11T12:00:00Z'));
  });

  it('updates the loan example with exact thousandth precision without submitting', async () => {
    const writes = installActivities(null);
    const view = await renderActivities();
    const disclosure = await screen.findByText('Cyber loan amounts and ratios');
    await view.user.click(disclosure);
    const panel = disclosure.closest('details')!;
    expect(panel).toHaveTextContent('Receive 9,000 game credits');
    expect(panel).toHaveTextContent('Deduct 13,000 general credits');
    const amount = within(panel).getAllByRole('textbox')[2];
    fireEvent.change(amount, { target: { value: '10001' } });
    fireEvent.change(screen.getByLabelText('Disbursement ratio'), { target: { value: '0.333' } });
    fireEvent.change(screen.getByLabelText('Repayment ratio'), { target: { value: '1.111' } });
    expect(panel).toHaveTextContent('Receive 3,330.333 game credits');
    expect(panel).toHaveTextContent('Deduct 11,111.111 general credits');
    expect(writes).toHaveLength(0);
  });

  it('keeps the entire tier edit and only saves the corrected quantity', async () => {
    const writes = installActivities(null);
    const view = await renderActivities();
    await view.user.click(await screen.findByText('Cyber loan amounts and ratios'));
    const third = screen.getByLabelText('Tier 3');
    const save = () => screen.getByRole('button', { name: 'Save activity settings' });
    await view.user.clear(third);
    await view.user.paste('12345678901234');
    expect(third).toHaveValue('12345678901234');
    expect(third).toHaveAttribute('aria-invalid', 'true');
    expect(third).toHaveAccessibleDescription(/whole number/);
    expect(save()).toBeDisabled();
    expect(writes).toHaveLength(0);
    await view.user.keyboard('{Backspace}');
    expect(third).toHaveValue('1234567890123');
    expect(third).not.toHaveAttribute('aria-invalid', 'true');
    expect(save()).toBeEnabled();
    await view.user.click(save());
    await screen.findByText('Activity settings saved.');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ loan_tiers: ['10000', '100000', '1234567890123'] });
  });

  it('pinpoints malformed tiers, order and repayment limits without losing another edit', async () => {
    const writes = installActivities(null);
    const view = await renderActivities();
    await view.user.click(await screen.findByText('Cyber loan amounts and ratios'));
    const third = screen.getByLabelText('Tier 3');
    const ratio = screen.getByLabelText('Repayment ratio');
    const disbursement = screen.getByLabelText('Disbursement ratio');
    const edit = (input: HTMLElement, value: string) =>
      fireEvent.change(input, { target: { value } });
    const save = () => screen.getByRole('button', { name: 'Save activity settings' });
    for (const invalid of ['', '0', '01', '0.2', '9999999999999', '9'.repeat(10000)]) {
      edit(third, invalid);
      expect(third).toHaveAccessibleDescription(/whole number/);
      expect(save()).toBeDisabled();
    }
    edit(third, '100000');
    expect(third).toHaveAccessibleDescription(/greater than tier 2/i);
    edit(third, '3000000000001');
    edit(ratio, '3.000');
    expect(third).toHaveAccessibleDescription(/3,000,000,000,000/);
    expect(save()).toBeDisabled();
    edit(third, '3000000000000');
    expect(save()).toBeEnabled();
    edit(disbursement, '1.0');
    expect(disbursement).toHaveAttribute('aria-invalid', 'true');
    edit(ratio, '1.0000');
    expect(ratio).toHaveAttribute('aria-invalid', 'true');
    edit(ratio, '3000000000000.001');
    expect(ratio).toHaveAccessibleDescription(/Lower the ratio/);
    expect(save()).toBeDisabled();
    edit(disbursement, '0.001');
    edit(ratio, '3.00');
    expect(save()).toBeEnabled();
    expect(writes).toHaveLength(0);
    await view.user.click(save());
    await screen.findByText('Activity settings saved.');
    expect(writes[0]).toMatchObject({
      loan_tiers: ['10000', '100000', '3000000000000'],
      loan_a: '0.001',
      loan_b: '3',
    });
  });

  it.each([null, previousPeriod])(
    'creates the next Thursday from the activity revision with prior state %j',
    async (initial) => {
      const writes = installActivities(initial);
      const view = await renderActivities();
      await waitFor(() => expect(view.entry).toBeEnabled());
      expect(screen.getByRole('heading', { name: 'Create next period' })).toBeVisible();
      expect(
        screen.getByText(scheduledWindow('2026-09-17 00:00 — 2026-09-18 00:00')),
      ).toBeVisible();
      expect(screen.queryByLabelText('Period key')).not.toBeInTheDocument();
      expect(document.querySelector('input[type="datetime-local"]')).toBeNull();
      await view.user.clear(view.entry);
      await view.user.type(view.entry, '2');
      await view.user.clear(screen.getByLabelText('Literature'));
      await view.user.type(screen.getByLabelText('Literature'), 'Next announcement');
      await view.user.click(screen.getByRole('button', { name: 'Save and schedule' }));
      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]).toEqual(
        expect.objectContaining({
          expected_revision: '4',
          period_key: '2026-09-17',
          opens_at: Date.parse('2026-09-17T00:00:00+08:00') / 1_000,
          entry: '2',
          literature: 'Next announcement',
        }),
      );
      expect(writes[0]).not.toHaveProperty('expected_period_id');
      await screen.findByRole('heading', { name: 'Update configured next period' });
    },
  );

  it('accepts trailing zeroes at input while comparing and saving exact milli-units', async () => {
    const writes = installActivities(null);
    const view = await renderActivities();
    const threshold = await screen.findByLabelText('Welfare threshold (credits)');
    fireEvent.change(threshold, { target: { value: '1.000' } });
    expect(
      screen.queryByRole('button', { name: 'Save activity settings' }),
    ).not.toBeInTheDocument();
    fireEvent.change(threshold, { target: { value: '0.010' } });
    await view.user.click(screen.getByRole('button', { name: 'Save activity settings' }));
    await waitFor(() => expect(writes[0]).toMatchObject({ welfare: { threshold: '0.01' } }));
    await screen.findByText('Activity settings saved.');
    fireEvent.change(view.entry, { target: { value: '1.00' } });
    await view.user.click(screen.getByRole('button', { name: 'Save and schedule' }));
    await waitFor(() => expect(writes[1]).toMatchObject({ entry: '1' }));
  });

  it('distinguishes the current ratios from an older draft until review', async () => {
    const writes = installActivities(null);
    const view = await renderActivities();
    await view.user.click(await screen.findByText('Cyber loan amounts and ratios'));
    const third = screen.getByLabelText('Tier 3');
    fireEvent.change(third, { target: { value: '3000000000001' } });
    const panel = third.closest('details')!;
    expect(panel).toHaveTextContent('3,900,000,000,001.3');
    act(() => {
      view.queryClient.setQueryData<ActivitiesConfig>(
        adminPageKeys.activitiesConfig('fixture-admin'),
        (old) => old && { ...old, revision: '5', loan_b: '3' },
      );
    });
    await screen.findByRole('button', { name: 'Review latest settings' });
    expect(panel).not.toHaveTextContent('3,900,000,000,001.3');
    expect(screen.getByText('Changed since you started editing')).toBeVisible();
    expect(screen.getByText('× 3', { exact: true })).toBeVisible();
    expect(third).toHaveValue('3000000000001');
    await view.user.click(screen.getByRole('button', { name: 'Review latest settings' }));
    expect(third).toHaveAccessibleDescription(/3,000,000,000,000/);
    expect(screen.getByLabelText('Repayment ratio')).toHaveValue('3');
    expect(screen.getByRole('button', { name: 'Save activity settings' })).toBeDisabled();
    expect(writes).toHaveLength(0);
  });

  it.each(['PATCH', 'PUT'])(
    'checks the original %s without resubmitting after a lost reply and an unavailable receipt',
    async (method) => {
      const writes = installActivities(null);
      const installed = globalThis.fetch;
      const checks: { key: string | null; body: unknown; path: string }[] = [];
      const keys: (string | null)[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(
            input instanceof Request ? input.url : String(input),
            location.origin,
          );
          if (url.pathname.endsWith('/status') && init?.method === 'POST') {
            checks.push({
              key: new Headers(init.headers).get('Idempotency-Key'),
              body: JSON.parse(String(init.body)),
              path: url.pathname,
            });
            if (checks.length === 1) throw new TypeError('Check failed');
            return Response.json({ status: 'applied' });
          }
          if (init?.method !== method) return installed(input, init);
          keys.push(new Headers(init.headers).get('Idempotency-Key'));
          await installed(input, init);
          return new Response(
            JSON.stringify({
              error: { code: 'service_unavailable', message: 'Reply interrupted' },
            }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          );
        }),
      );
      const view = await renderActivities();
      const settings = method === 'PATCH';
      const input = settings ? await screen.findByLabelText('Welfare cap (credits)') : view.entry;
      await waitFor(() => expect(input).toBeEnabled());
      fireEvent.change(input, { target: { value: '7' } });
      if (!settings)
        fireEvent.change(screen.getByLabelText('Literature'), {
          target: { value: 'First period' },
        });
      const name = settings ? 'Save activity settings' : 'Save and schedule';
      await view.user.click(screen.getByRole('button', { name }));
      const action = await screen.findByRole('button', { name: 'Check again' });
      expect(screen.getByText(/could not be checked/)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Review and retry' })).toBeNull();
      expect(screen.queryByRole('button', { name: /Review latest/ })).toBeNull();
      if (settings) {
        expect(screen.queryByRole('button', { name })).toBeNull();
        expect(screen.getByText('Original settings → submitted values')).toBeVisible();
      }
      expect(input).toBeDisabled();
      expect(keys).toHaveLength(1);
      await view.user.click(action);
      await screen.findByText(
        settings
          ? 'Activity settings saved.'
          : 'Schedule saved. Activity switches and other settings are unchanged.',
      );
      expect(keys[0]).toBeTruthy();
      expect(keys).toHaveLength(1);
      const expected = {
        key: keys[0],
        body: writes[0],
        path: settings
          ? '/admin/api/activities/config/status'
          : '/admin/api/activities/thursday/next/status',
      };
      expect(checks).toEqual([expected, expected]);
      expect(writes).toHaveLength(1);
    },
  );

  it.each([
    ['PATCH', false],
    ['PATCH', true],
    ['PUT', false],
    ['PUT', true],
  ] as const)(
    'keeps saved values during a failed %s refresh (reply lost: %s)',
    async (method, lost) => {
      const settings = method === 'PATCH';
      const writes = installActivities(null);
      const installed = globalThis.fetch;
      let missing = true;
      let checks = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input instanceof Request ? input.url : input);
          if (lost && init?.method === method) {
            await installed(input, init);
            throw new TypeError('Write response lost');
          }
          if (url.endsWith('/status')) {
            checks++;
            return Response.json({ status: 'applied' });
          }
          if (
            url.endsWith(settings ? '/activities/config' : '/activities/thursday') &&
            (init?.method ?? 'GET') === 'GET' &&
            writes.length &&
            missing
          ) {
            return new Response(
              JSON.stringify({
                error: { code: 'service_unavailable', message: 'Refresh interrupted' },
              }),
              { status: 503, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return installed(input, init);
        }),
      );
      const view = await renderActivities();
      const input = settings ? await screen.findByLabelText('Welfare cap (credits)') : view.entry;
      await waitFor(() => expect(input).toBeEnabled());
      fireEvent.change(input, { target: { value: '9.5' } });
      if (!settings)
        fireEvent.change(screen.getByLabelText('Literature'), {
          target: { value: 'Confirmed schedule' },
        });
      await view.user.click(
        screen.getByRole('button', {
          name: settings ? 'Save activity settings' : 'Save and schedule',
        }),
      );
      const action = await screen.findByRole('button', { name: 'Check again' });
      expect(screen.getByText('Saved, but the latest version could not be loaded.')).toBeVisible();
      expect(screen.queryByText(/same operation ID/)).toBeNull();
      expect(writes).toHaveLength(1);
      expect(input).toHaveValue('9.5');
      expect(input).toBeDisabled();
      if (!settings) expect(screen.getByLabelText('Literature')).toHaveValue('Confirmed schedule');
      missing = false;
      await view.user.click(action);
      await screen.findByText(
        settings
          ? 'Activity settings saved.'
          : 'Schedule saved. Activity switches and other settings are unchanged.',
      );
      expect(checks).toBe(lost ? 1 : 0);
      expect(input).toHaveValue('9.5');
      expect(writes).toHaveLength(1);
    },
  );

  it.each([
    { participants: undefined, processed: '1', entries: '3', progress: '1' },
    { participants: '2', processed: '1', entries: '37', progress: '1 / 2' },
    { participants: '0', processed: '0', entries: '0', progress: 'No participants' },
  ])(
    'separates participant progress from $entries entries',
    async ({ participants, processed, entries, progress }) => {
      const writes = installActivities({
        ...previousPeriod,
        state: 'settling',
        per_user_limit: 40,
        settlement: {
          frozen_pool: entries,
          contribution_count: entries,
          eligible_contribution_count: '0',
          ...(participants !== undefined ? { participant_count: participants } : {}),
          processed_count: processed,
          payout_total: '0',
          rollover: '0',
        },
      });
      const view = await renderActivities();
      const displayed = await screen.findByText('Participants processed');
      expect(displayed.nextElementSibling?.textContent).toBe(progress);
      expect(screen.getByText(`${entries} (0 eligible at freeze)`)).toBeVisible();
      await view.user.click(screen.getByRole('button', { name: /resume/i }));
      const confirm = screen.getByRole('alertdialog');
      expect(confirm).toHaveTextContent(`Participants processed · ${progress}`);
      expect(confirm).toHaveTextContent('may pay credits');
      await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
      expect(writes).toHaveLength(0);
    },
  );

  it.each(['resume', 'period', 'settings'] as const)(
    'only retries %s after fresh confirmation and a final receipt check',
    async (kind) => {
      const settlement = {
        frozen_pool: '1.3',
        contribution_count: '3',
        eligible_contribution_count: '2',
        participant_count: '2',
        processed_count: '1',
        payout_total: '0.42',
        rollover: '0',
      };
      const resuming = kind === 'resume';
      const settings = kind === 'settings';
      const frozen: Period = { ...previousPeriod, state: 'settling', settlement };
      const writes = installActivities(resuming ? frozen : null);
      const server = globalThis.fetch;
      const attempts: { key: string | null; body: unknown; path: string }[] = [];
      const checks: typeof attempts = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          if (!init?.method || init.method === 'GET') return server(input, init);
          const url = new URL(
            input instanceof Request ? input.url : String(input),
            location.origin,
          );
          const attempt = {
            key: new Headers(init.headers).get('Idempotency-Key'),
            path: url.pathname.replace(/\/status$/, ''),
            body: JSON.parse(String(init.body)),
          };
          if (url.pathname.endsWith('/status')) {
            checks.push(attempt);
            return Response.json({ status: 'not_recorded' });
          }
          attempts.push(attempt);
          if (attempts.length === 1) throw new TypeError('Write never arrived');
          if (!resuming) return server(input, init);
          Object.assign(frozen, {
            state: 'settled',
            terminal_at: frozen.closes_at + 10,
            revision: '10',
            settlement: { ...settlement, processed_count: '2' },
          });
          return Response.json(frozen);
        }),
      );
      const view = await renderActivities();
      if (resuming) {
        await view.user.click(await screen.findByRole('button', { name: /resume/i }));
        await view.user.click(
          within(screen.getByRole('alertdialog')).getByRole('button', {
            name: 'Resume settlement',
          }),
        );
      } else {
        const field = settings ? await screen.findByLabelText('Welfare cap (credits)') : view.entry;
        await waitFor(() => expect(field).toBeEnabled());
        fireEvent.change(field, { target: { value: '7.25' } });
        await view.user.click(
          screen.getByRole('button', {
            name: settings ? 'Save activity settings' : 'Save and schedule',
          }),
        );
      }
      await view.user.click(await screen.findByRole('button', { name: 'Check again' }));
      const review = await screen.findByRole('button', { name: 'Review and retry' });
      await view.user.click(review);
      expect(attempts).toHaveLength(1);
      expect(attempts[0].key).toBeTruthy();
      expect(checks).toEqual([attempts[0], attempts[0]]);
      const dialog = screen.getByRole('alertdialog');
      expect(dialog).toHaveTextContent(resuming ? frozen.period_key : '7.25');
      if (resuming) expect(dialog).toHaveTextContent('Participants processed · 1 / 2');
      await view.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(attempts).toHaveLength(1);
      await view.user.click(review);
      await view.user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Retry original action',
        }),
      );
      await screen.findByText(
        resuming
          ? `${frozen.period_key} · Settled`
          : settings
            ? 'Activity settings saved.'
            : 'Schedule saved. Activity switches and other settings are unchanged.',
      );
      expect(checks).toEqual([attempts[0], attempts[0], attempts[0]]);
      expect(attempts).toEqual([attempts[0], attempts[0]]);
      expect(writes).toHaveLength(resuming ? 0 : 1);
      if (resuming) {
        expect(screen.getByText('2 / 2')).toBeVisible();
        expect(screen.getByText('3 (2 eligible at freeze)')).toBeVisible();
        expect(screen.queryByRole('button', { name: /resume/i })).toBeNull();
        expect(screen.getByRole('button', { name: 'Save and schedule' })).toBeVisible();
      }
    },
  );

  it.each(['race', 'late', 'check-failed', 'expired'] as const)(
    'does not reinstate a superseded or unverified period draft on retry (%s)',
    async (mode) => {
      const current = { ...scheduled };
      const writes = installActivities(current);
      const server = globalThis.fetch;
      let checks = 0;
      let attempts = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          if (init?.method === 'PUT') {
            attempts++;
            throw new TypeError('No reply');
          }
          if (init?.method === 'POST' && String(input).endsWith('/status')) {
            checks++;
            if (checks === 2) {
              if (mode === 'check-failed') throw new TypeError('No receipt lookup');
              Object.assign(current, { revision: '10', entry: mode === 'late' ? '7' : '2.75' });
            }
            return Response.json({
              status: checks === 3 && mode === 'late' ? 'applied' : 'not_recorded',
            });
          }
          return server(input, init);
        }),
      );
      const view = await renderActivities();
      await waitFor(() => expect(view.entry).toBeEnabled());
      fireEvent.change(view.entry, { target: { value: '7' } });
      await view.user.click(screen.getByRole('button', { name: 'Save and schedule' }));
      await view.user.click(await screen.findByRole('button', { name: 'Review and retry' }));
      if (mode === 'expired') vi.mocked(Date.now).mockReturnValue(Date.now() + 86_400_000);
      await view.user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Retry original action',
        }),
      );
      if (mode === 'race') {
        expect(
          (await screen.findByText('Current settings → your edits')).closest('.period-review'),
        ).toHaveTextContent('2.75 → 7');
        expect(screen.getByRole('button', { name: 'Save and schedule' })).toBeDisabled();
      } else if (mode === 'late') {
        await screen.findByText(
          'Schedule saved. Activity switches and other settings are unchanged.',
        );
        expect(view.entry).toBeEnabled();
      } else {
        await screen.findByText(
          mode === 'expired' ? /retry window has closed/ : /could not be checked/,
        );
        expect(view.entry).toBeDisabled();
      }
      expect(view.entry).toHaveValue('7');
      expect(checks).toBe(mode === 'expired' ? 1 : mode === 'check-failed' ? 2 : 3);
      expect(screen.queryByRole('button', { name: 'Review and retry' })).toBeNull();
      expect(attempts).toBe(1);
      expect(writes).toHaveLength(0);
    },
  );

  it('keeps a welfare edit when an unrelated setting changes in another tab', async () => {
    const writes = installActivities(null);
    const view = await renderActivities();
    const threshold = await screen.findByLabelText('Welfare threshold (credits)');
    fireEvent.change(threshold, { target: { value: '8' } });
    const key = adminPageKeys.activitiesConfig('fixture-admin');
    act(() => {
      view.queryClient.setQueryData<ActivitiesConfig>(
        key,
        (current) =>
          current && { ...current, revision: '5', welfare: { ...current.welfare, cap: '30' } },
      );
    });
    const review = await screen.findByRole('button', { name: 'Review latest settings' });
    await view.user.click(review);
    expect(threshold).toHaveValue('8');
    expect(screen.getByLabelText('Welfare cap (credits)')).toHaveValue('30');
    expect(screen.getByRole('button', { name: 'Save activity settings' })).toBeEnabled();
    expect(writes).toHaveLength(0);
  });
  it('saves the Thursday schedule separately and keeps the pending welfare amount for the next configuration write', async () => {
    const writes = installActivities(null);
    const view = await renderActivities();
    const threshold = await screen.findByLabelText('Welfare threshold (credits)');
    fireEvent.change(threshold, { target: { value: '7.25' } });
    fireEvent.change(view.entry, { target: { value: '3' } });
    await view.user.click(screen.getByRole('button', { name: 'Save and schedule' }));
    await screen.findByRole('heading', { name: 'Update configured next period' });
    expect(writes).toHaveLength(1);
    expect(writes[0]).not.toHaveProperty('welfare');
    expect(threshold).toHaveValue('7.25');
    const save = screen.getByRole('button', { name: 'Save activity settings' });
    await waitFor(() => expect(save).toBeEnabled());
    await view.user.click(save);
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toMatchObject({
      expected_revision: '5',
      welfare: { threshold: '7.25', cap: '2' },
    });
    expect(writes[1]).not.toHaveProperty('period_key');
  });

  it('keeps a period edit until the operator reviews a newer version and preserves untouched server fields', async () => {
    const period = { ...scheduled };
    const writes = installActivities(period);
    const view = await renderActivities();
    await waitFor(() => expect(view.entry).toBeEnabled());
    fireEvent.change(view.entry, { target: { value: '4' } });
    Object.assign(period, { revision: '10', literature: 'Server edit' });
    await act(async () => {
      await view.queryClient.invalidateQueries({
        queryKey: adminPageKeys.thursday('fixture-admin'),
      });
    });
    const save = screen.getByRole('button', { name: 'Save and schedule' });
    await waitFor(() => expect(save).toBeDisabled());
    expect(view.entry).toHaveValue('4');
    expect(writes).toHaveLength(0);
    await view.user.click(screen.getByRole('button', { name: 'Review latest period' }));
    expect(screen.getByLabelText('Literature')).toHaveValue('Server edit');
    expect(view.entry).toHaveValue('4');
    await view.user.click(save);
    await waitFor(() =>
      expect(writes[0]).toMatchObject({
        expected_revision: '10',
        expected_period_id: period.id,
        literature: 'Server edit',
        entry: '4',
      }),
    );
  });

  it.each([true, false])(
    'reviews a new period even if the revision matches the blank form, keep=%s',
    async (keep) => {
      const writes = installActivities(null);
      const view = await renderActivities();
      await waitFor(() => expect(view.entry).toBeEnabled());
      const save = screen.getByRole('button', { name: 'Save and schedule' });
      const literature = screen.getByLabelText('Literature');
      fireEvent.change(view.entry, { target: { value: '7' } });
      fireEvent.change(literature, { target: { value: 'Draft announcement' } });
      const publish = (revision: string, entry: string) =>
        act(async () => {
          view.queryClient.setQueryData(adminPageKeys.thursday('fixture-admin'), {
            period: { ...scheduled, revision, entry },
          });
        });
      await publish('4', '1.5');
      expect(await screen.findByText('A period is already scheduled')).toBeVisible();
      const review = screen.getByText('Current settings → your edits').closest('.period-review')!;
      expect(review).toHaveTextContent('1.5 → 7');
      expect(review).toHaveTextContent('Previous announcement');
      expect(review).toHaveTextContent('Draft announcement');
      expect(save).toBeDisabled();
      if (!keep) {
        await view.user.click(screen.getByRole('button', { name: 'Use current schedule' }));
        expect(view.entry).toHaveValue('1.5');
        expect(literature).toHaveValue('Previous announcement');
        expect(save).toBeDisabled();
        expect(writes).toHaveLength(0);
        return;
      }
      const reviewChanges = () =>
        view.user.click(screen.getByRole('button', { name: 'Review latest period' }));
      await reviewChanges();
      expect(view.entry).toHaveValue('7');
      expect(screen.getByLabelText('Per-user limit')).toHaveValue(2);
      expect(save).toBeEnabled();
      await publish('5', '2.75');
      await waitFor(() => expect(save).toBeDisabled());
      expect(
        screen.getByText('Current settings → your edits').closest('.period-review'),
      ).toHaveTextContent('2.75 → 7');
      await reviewChanges();
      expect(writes).toHaveLength(0);
      await view.user.click(save);
      await waitFor(() =>
        expect(writes[0]).toMatchObject({
          expected_revision: '5',
          expected_period_id: scheduled.id,
          entry: '7',
          literature: 'Draft announcement',
          per_user_limit: 2,
          pumps_bp: scheduled.pumps_bp,
        }),
      );
    },
  );

  it('keeps newer amounts and rates when only formatting changed locally', async () => {
    const period = { ...scheduled };
    const writes = installActivities(period);
    const view = await renderActivities();
    await waitFor(() => expect(view.entry).toBeEnabled());
    const save = screen.getByRole('button', { name: 'Save and schedule' });
    expect(save).toBeDisabled();
    fireEvent.change(view.entry, { target: { value: '1.000' } });
    fireEvent.change(screen.getByLabelText('Platform fee (%)'), { target: { value: '1.00' } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Literature'), {
      target: { value: 'New announcement' },
    });
    Object.assign(period, {
      entry: '2',
      revision: '10',
      pumps_bp: { ...period.pumps_bp, platform: 245 },
    });
    await act(async () => {
      await view.queryClient.invalidateQueries({
        queryKey: adminPageKeys.thursday('fixture-admin'),
      });
    });
    const incoming = await screen.findByText('Latest values to keep');
    expect(incoming.closest('.period-review')).toHaveTextContent('1 → 2');
    expect(incoming.closest('.period-review')).toHaveTextContent('1% → 2.45%');
    await view.user.click(screen.getByRole('button', { name: 'Review latest period' }));
    expect(view.entry).toHaveValue('2');
    await view.user.click(save);
    await waitFor(() =>
      expect(writes[0]).toMatchObject({
        entry: '2',
        literature: 'New announcement',
        pumps_bp: { platform: 245 },
        expected_period_id: period.id,
      }),
    );
  });

  it.each([-180_000, 180_000])(
    'uses Beijing time from the server instead of a %s ms client skew',
    async (skew) => {
      const now = scheduled.opens_at * 1000 + (skew > 0 ? -120000 : 120000);
      vi.mocked(Date.now).mockReturnValue(now + skew);
      const writes = installActivities(null, false, undefined, () => now);
      const view = await renderActivities();
      await waitFor(() => expect(view.entry).toBeEnabled());
      await view.user.type(view.entry, '7');
      await view.user.click(screen.getByRole('button', { name: 'Save and schedule' }));
      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]).toMatchObject({
        period_key: skew > 0 ? '2026-09-17' : '2026-09-24',
        expected_revision: '4',
        entry: '7',
      });
      expect(writes[0]).not.toHaveProperty('master_enabled');
    },
  );

  it('rechecks an intentionally later period without losing changes when the server clock is unavailable', async () => {
    let now: number | null = scheduled.opens_at * 1000 - 9 * 86400000;
    vi.mocked(Date.now).mockReturnValue(scheduled.opens_at * 1000 + 1);
    const writes = installActivities(scheduled, false, undefined, () => now);
    const view = await renderActivities();
    await waitFor(() => expect(view.entry).toBeEnabled());
    fireEvent.change(view.entry, { target: { value: '7' } });
    now = null;
    const save = screen.getByRole('button', { name: 'Save and schedule' });
    await view.user.click(save);
    const error = await screen.findByText(/Cannot verify site time/);
    expect(writes).toHaveLength(0);
    expect(view.entry).toHaveValue('7');
    expect(save).toBeDisabled();
    now = scheduled.opens_at * 1000 - 60000;
    await view.user.click(within(error.parentElement!).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(save).toBeEnabled());
    expect(writes).toHaveLength(0);
    await view.user.click(save);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({
      expected_period_id: scheduled.id,
      period_key: scheduled.period_key,
      entry: '7',
    });
  });

  it('cannot edit a period that opened while the tab was suspended', async () => {
    const writes = installActivities(scheduled);
    const view = await renderActivities();
    await waitFor(() => expect(view.entry).toBeEnabled());
    fireEvent.change(view.entry, { target: { value: '7' } });
    vi.mocked(Date.now).mockReturnValue(scheduled.opens_at * 1000);
    fireEvent.click(screen.getByRole('button', { name: 'Save and schedule' }));
    await screen.findByText('The activity is open or settling; its rules cannot be edited.');
    expect(view.entry).toBeDisabled();
    expect(writes).toHaveLength(0);
  });

  it('keeps an empty or out-of-range per-user limit out of a schedule write', async () => {
    const writes = installActivities(null);
    const view = await renderActivities();
    await waitFor(() => expect(view.entry).toBeEnabled());
    fireEvent.change(view.entry, { target: { value: '2' } });
    const limit = screen.getByLabelText('Per-user limit');
    const save = screen.getByRole('button', { name: 'Save and schedule' });
    for (const value of ['', '0', '1001', '1.5']) {
      fireEvent.change(limit, { target: { value } });
      expect(save).toBeDisabled();
    }
    expect(writes).toHaveLength(0);
    fireEvent.change(limit, { target: { value: '1000' } });
    await view.user.click(save);
    await waitFor(() => expect(writes[0]).toMatchObject({ per_user_limit: 1000 }));
  });

  it('validates multiline text by field and retains it after a rejected save', async () => {
    const writes = installActivities(null, true);
    const view = await renderActivities();
    await waitFor(() => expect(view.entry).toBeEnabled());
    await view.user.type(view.entry, '1');
    const literature = screen.getByLabelText('Literature');
    const save = screen.getByRole('button', { name: 'Save and schedule' });
    expect(save).toBeEnabled();
    fireEvent.change(literature, { target: { value: '界'.repeat(1025) } });
    expect(literature).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Shorten the literature');
    expect(save).toBeDisabled();
    fireEvent.change(literature, { target: { value: 'First line\n\tSecond line' } });
    expect(literature).toHaveAttribute('aria-invalid', 'false');
    await view.user.click(save);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ literature: 'First line\n\tSecond line' });
    expect(literature).toHaveValue('First line\n\tSecond line');
  });

  it('edits natural fee percentages and sends the existing exact integer units', async () => {
    const writes = installActivities(null);
    const view = await renderActivities();
    await waitFor(() => expect(view.entry).toBeEnabled());
    await view.user.clear(view.entry);
    await view.user.type(view.entry, '2');
    await view.user.type(screen.getByLabelText('Literature'), 'Next announcement');
    const fee = screen.getByLabelText('Platform fee (%)');
    await view.user.clear(fee);
    await view.user.type(fee, '0.05');
    expect(fee).toHaveValue('0.05');
    await view.user.click(screen.getByRole('button', { name: 'Save and schedule' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].pumps_bp).toEqual({ platform: 5, welfare: 0, next_pool: 0 });
  });

  it('refreshes a new schedule across the Thursday boundary without losing edits, and allows cancel', async () => {
    vi.mocked(Date.now).mockReturnValue(Date.parse('2026-12-30T15:59:59Z'));
    const writes = installActivities(null);
    const view = await renderActivities();
    await waitFor(() => expect(view.entry).toBeEnabled());
    expect(screen.getByText(scheduledWindow('2026-12-31 00:00 — 2027-01-01 00:00'))).toBeVisible();
    await view.user.type(view.entry, '3');
    await view.user.type(screen.getByLabelText('Literature'), 'Retained draft');
    vi.mocked(Date.now).mockReturnValue(Date.parse('2026-12-30T16:00:00Z'));
    fireEvent.focus(window);
    await screen.findByText(scheduledWindow('2027-01-07 00:00 — 2027-01-08 00:00'));
    expect(screen.getByLabelText('Literature')).toHaveValue('Retained draft');
    expect(screen.getByRole('button', { name: 'Save and schedule' })).toBeDisabled();
    await view.user.click(screen.getByRole('button', { name: 'Discard edits' }));
    expect(view.entry).toHaveValue('');
    expect(screen.getByLabelText('Literature')).toHaveValue('');
    expect(screen.getByText(scheduledWindow('2027-01-07 00:00 — 2027-01-08 00:00'))).toBeVisible();
    expect(writes).toHaveLength(0);
  });

  it('asks for review before moving a suspended draft to another Thursday', async () => {
    vi.mocked(Date.now).mockReturnValue(Date.parse('2026-12-30T15:59:59Z'));
    const writes = installActivities(null);
    const view = await renderActivities();
    await waitFor(() => expect(view.entry).toBeEnabled());
    await view.user.type(view.entry, '1');
    await view.user.type(screen.getByLabelText('Literature'), 'After midnight');
    vi.mocked(Date.now).mockReturnValue(Date.parse('2026-12-30T16:00:00Z'));
    const save = screen.getByRole('button', { name: 'Save and schedule' });
    fireEvent.click(save);
    const warning = await screen.findByText('Review the new date');
    expect(warning.closest('[role="alert"]')).toHaveTextContent(
      '2026-12-31 00:00 → 2027-01-07 00:00',
    );
    expect(writes).toHaveLength(0);
    expect(save).toBeDisabled();
    await view.user.click(screen.getByRole('button', { name: 'Review latest period' }));
    expect(writes).toHaveLength(0);
    await view.user.click(save);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual(
      expect.objectContaining({
        period_key: '2027-01-07',
        opens_at: Date.parse('2027-01-07T00:00:00+08:00') / 1_000,
      }),
    );
  });

  it.each(['open', 'settling'] as const)('keeps a %s period read-only', async (state) => {
    const writes = installActivities({
      ...previousPeriod,
      state,
      settlement:
        state === 'settling'
          ? {
              frozen_pool: '0',
              contribution_count: '0',
              eligible_contribution_count: '0',
              processed_count: '0',
              payout_total: '0',
              rollover: '0',
            }
          : null,
    });
    const view = await renderActivities();
    await screen.findByText('The activity is open or settling; its rules cannot be edited.');
    expect(view.entry).toBeDisabled();
    expect(screen.getByLabelText('Literature')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save and schedule' })).toBeDisabled();
    expect(writes).toHaveLength(0);
  });
});

describe('activity pool navigation', () => {
  it('sends welfare transfers to the platform without exposing adjustment controls', async () => {
    const writes = installActivities(null, false, welfarePool);
    await renderActivities();
    const link = await screen.findByRole('link', { name: 'Transfer credits' });
    expect(link).toHaveAttribute('href', '/credit-fund#welfare');
    expect(screen.queryByRole('button', { name: 'Adjust balance' })).toBeNull();
    expect(writes).toHaveLength(0);
  });
  it('keeps the welfare estimate while browsing Thursday records and skips stale destinations', async () => {
    const writes = installActivities(null, false, {
      ...welfarePool,
      id: previousPeriod.current_pool_id,
      pool_type: 'thursday',
      period_date: '2026-09-03',
      period_id: previousPeriod.id,
    });
    await renderActivities();
    expect(await screen.findByRole('link', { name: 'Manage welfare pool' })).toHaveAttribute(
      'href',
      '/credit-fund#welfare',
    );
    expect(await screen.findByText('2026-09-03')).toBeVisible();
    const estimate = screen.getByRole('link', { name: 'Manage welfare pool' }).closest('p')!;
    expect(estimate).toHaveTextContent('Estimated payout per claim');
    fireEvent.change(screen.getByLabelText('Welfare cap (credits)'), { target: { value: '' } });
    expect(estimate).not.toHaveTextContent('Estimated payout per claim');
    expect(estimate).toHaveTextContent('Welfare pool');
    expect(within(estimate).getByRole('link', { name: 'Manage welfare pool' })).toHaveAttribute(
      'href',
      '/credit-fund#welfare',
    );
    expect(screen.queryByRole('link', { name: 'Transfer credits' })).toBeNull();
    expect(writes).toHaveLength(0);
  });
});
