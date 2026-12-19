import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { limitedActivity } from '../../../test/fixtures/limitedActivities';
import { LimitedActivitiesPage } from './LimitedActivitiesPage';
function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
describe('limited activity configuration', () => {
  it('shows the site offset and preserves original epochs until the schedule is edited', async () => {
    const epoch = Date.parse('2030-01-01T00:00:00Z') / 1000;
    const detail = limitedActivity({ starts_at: epoch, ends_at: epoch + 3600 });
    const writes: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path.endsWith('/session')) return reply({ admin: { username: 'fixture-admin' } });
        if (path.endsWith('/time-context')) return reply({ mode: 'site', offset_minutes: 330 });
        if (init?.method === 'PUT') {
          writes.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return reply(detail);
        }
        return reply(detail);
      }),
    );
    const view = await renderWithProviders(<LimitedActivitiesPage />, {
      station: 'admin',
      route: '/limited-activities?activity=picture-book',
      role: 'admin',
    });
    const opening = await screen.findByLabelText('Opening time');
    await waitFor(() => expect(opening).toHaveValue('2030-01-01T05:30'));
    expect(screen.getByLabelText('Closing time (exclusive)')).toHaveValue('2030-01-01T06:30');
    await view.user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ starts_at: epoch, ends_at: epoch + 3600 });
    await screen.findByText('Settings saved.');

    fireEvent.change(opening, { target: { value: '2030-01-01T06:00' } });
    expect(screen.queryByText('Settings saved.')).not.toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toMatchObject({ starts_at: epoch + 1800, ends_at: epoch + 3600 });
  });

  it('retains the original version and key after an uncertain save', async () => {
    const writes: { key: string | null; body: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path.endsWith('/session')) return reply({ admin: { username: 'fixture-admin' } });
        if (path.endsWith('/time-context')) return reply({ mode: 'site', offset_minutes: 0 });
        if (init?.method === 'PUT') {
          writes.push({
            key: new Headers(init.headers).get('Idempotency-Key'),
            body: String(init.body),
          });
          if (writes.length === 1) throw new TypeError('connection lost');
          return reply(limitedActivity({ visible: true, revision: '2' }));
        }
        return reply(limitedActivity());
      }),
    );
    const rendered = await renderWithProviders(<LimitedActivitiesPage />, {
      station: 'admin',
      route: '/limited-activities?activity=picture-book',
      role: 'admin',
    });
    const visibility = await screen.findByRole('switch', { name: 'Show in activity directory' });
    fireEvent.click(visibility);
    await rendered.user.click(screen.getByRole('button', { name: 'Save settings' }));
    await screen.findByText(/save result is unconfirmed/i);
    expect(visibility).toBeDisabled();
    await rendered.user.click(screen.getByRole('button', { name: 'Retry save' }));
    await screen.findByText('Settings saved.');
    expect(writes).toHaveLength(2);
    expect(writes[0]).toEqual(writes[1]);
    expect(JSON.parse(writes[1].body)).toMatchObject({
      expected_revision: '1',
      visible: true,
      module_config: { brush_cap: '10' },
    });
  });
  it('keeps invalid quantities editable and does not send a mutation', async () => {
    let writes = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/session'))
          return reply({ admin: { username: 'fixture-admin' } });
        if (String(input).endsWith('/time-context'))
          return reply({ mode: 'site', offset_minutes: 0 });
        if (init?.method === 'PUT') writes++;
        return reply(limitedActivity());
      }),
    );
    const rendered = await renderWithProviders(<LimitedActivitiesPage />, {
      station: 'admin',
      route: '/limited-activities?activity=picture-book',
      role: 'admin',
    });
    const cap = await screen.findByLabelText('Total cumulative brush exchange cap');
    fireEvent.change(cap, { target: { value: '1.5' } });
    await rendered.user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled(),
    );
    expect(cap).toBeEnabled();
    expect(cap).toHaveFocus();
    const tooMany = '3402823669209384634633746074317682114556';
    await rendered.user.clear(cap);
    await rendered.user.paste(tooMany);
    expect(cap).toHaveValue(tooMany);
    expect(cap).toHaveAttribute('aria-invalid', 'true');
    expect(cap).toHaveAccessibleDescription(/340,282.*455/);
    await rendered.user.keyboard('{Enter}');
    const paper = screen.getByLabelText('General credits per sheet');
    const brush = screen.getByLabelText('General credits per brush');
    for (const field of [paper, brush]) {
      await rendered.user.clear(field);
      await rendered.user.paste('9000000000000.00000007');
      expect(field).toHaveValue('9000000000000.00000007');
    }
    await rendered.user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(paper).toHaveFocus();
    fireEvent.change(paper, { target: { value: '3.000' } });
    await rendered.user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(brush).toHaveFocus();
    expect(writes).toBe(0);
  });
  it('keeps local price changes across a concurrent pause and reviews the current revision before saving', async () => {
    const writes: Record<string, unknown>[] = [];
    const detail = limitedActivity(),
      latest = limitedActivity({ paused: true, revision: '2', status: 'paused' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path.endsWith('/session')) return reply({ admin: { username: 'fixture-admin' } });
        if (path.endsWith('/time-context')) return reply({ mode: 'site', offset_minutes: 0 });
        if (init?.method === 'PUT') {
          writes.push(JSON.parse(String(init.body)));
          if (writes.length === 1)
            return reply({ error: { code: 'conflict', message: 'changed' } }, 409);
          return reply({
            ...latest,
            revision: '3',
            module_config: { ...latest.module_config, paper_price: '0.01' },
          });
        }
        return reply(writes.length ? latest : detail);
      }),
    );
    const { user } = await renderWithProviders(<LimitedActivitiesPage />, {
      station: 'admin',
      route: '/limited-activities?activity=picture-book',
      role: 'admin',
    });
    const paper = await screen.findByLabelText(/credits per sheet/i);
    fireEvent.change(paper, { target: { value: '0.010' } });
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await user.click(await screen.findByRole('button', { name: 'Keep my edits and review' }));
    expect(paper).toHaveValue('0.010');
    expect(screen.getByRole('switch', { name: 'Pause activity' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await screen.findByText('Settings saved.');
    expect(writes[1]).toMatchObject({
      expected_revision: '2',
      paused: true,
      module_config: { paper_price: '0.01' },
    });
  });
  it('calculates remaining brushes beyond Number precision and accepts an explicit zero', async () => {
    const writes: unknown[] = [];
    const detail = limitedActivity();
    detail.module_config = {
      ...detail.module_config,
      brush_cap: '9007199254740995',
      brush_exchanged: '9007199254740993',
      brush_remaining: '2',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/session'))
          return reply({ admin: { username: 'fixture-admin' } });
        if (String(input).endsWith('/time-context'))
          return reply({ mode: 'site', offset_minutes: 0 });
        if (init?.method === 'PUT') writes.push(JSON.parse(String(init.body)));
        return reply(detail);
      }),
    );
    const { user } = await renderWithProviders(<LimitedActivitiesPage />, {
      station: 'admin',
      route: '/limited-activities?activity=picture-book',
      role: 'admin',
    });
    const cap = await screen.findByLabelText('Total cumulative brush exchange cap');
    const max = '340282366920938463463374607431768211455';
    await user.clear(cap);
    await user.paste(max);
    expect(cap).toHaveValue(max);
    expect(cap).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/Remaining at this cap/)).toHaveTextContent(
      (BigInt(max) - 9007199254740993n).toLocaleString('en-US'),
    );
    fireEvent.change(cap, { target: { value: '9007199254740994' } });
    expect(screen.getByText(/Remaining at this cap/)).toHaveTextContent(/cap 1$/);
    fireEvent.change(cap, { target: { value: '0' } });
    expect(screen.getByText(/Remaining at this cap/)).toHaveTextContent(/cap 0$/);
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await screen.findByText('Settings saved.');
    expect(writes[0]).toMatchObject({ module_config: { brush_cap: '0' } });
  });
});
