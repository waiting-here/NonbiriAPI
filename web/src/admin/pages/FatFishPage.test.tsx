import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { FatFishPage } from './FatFishPage';

it('schedules the whole Fat Fish activity independently from game periods, preserving seconds', async () => {
  const writes: Record<string, unknown>[] = [];
  const detail = {
    key: 'fat-fish',
    name: 'Fat Fish',
    cover_key: 'fat-fish',
    visible: false,
    paused: false,
    starts_at: null,
    ends_at: null,
    status: 'unconfigured',
    revision: '5',
    module_config: {},
  };
  const reply = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith('/session')) return reply({ admin: { username: 'fixture-admin' } });
      if (path.endsWith('/time-context')) return reply({ mode: 'site', offset_minutes: 330 });
      if (!path.endsWith('/admin/api/limited-activities/fat-fish'))
        throw new Error('Unexpected request: ' + path);
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        return reply({
          ...detail,
          visible: true,
          starts_at: body.starts_at,
          ends_at: body.ends_at,
          status: 'scheduled',
          revision: '6',
        });
      }
      return reply(detail);
    }),
  );
  const { user } = await renderWithProviders(<FatFishPage />, {
    station: 'admin',
    route: '/limited-activities/fat-fish?tab=availability',
    role: 'admin',
  });
  const opening = await screen.findByLabelText('Opening time');
  await waitFor(() => expect(opening).toBeEnabled());
  const closing = screen.getByLabelText('Closing time (exclusive)');
  expect(screen.queryByLabelText('General credits per sheet')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('switch', { name: 'Show in activity directory' }));
  fireEvent.change(opening, { target: { value: '2030-01-01T05:30:21' } });
  await user.click(screen.getByRole('button', { name: 'Save settings' }));
  expect(writes).toHaveLength(0);
  fireEvent.change(closing, { target: { value: '2030-01-01T05:31:52' } });
  await user.click(screen.getByRole('button', { name: 'Save settings' }));
  await screen.findByText('Settings saved.');
  const epoch = Date.parse('2030-01-01T00:00:00Z') / 1000;
  expect(writes).toEqual([
    {
      expected_revision: '5',
      visible: true,
      paused: false,
      starts_at: epoch + 21,
      ends_at: epoch + 112,
      module_config: {},
    },
  ]);
});
