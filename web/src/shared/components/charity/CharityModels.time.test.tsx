vi.mock('@shared/components/AsyncLeaveDialog', () => ({ AsyncLeaveDialog: () => null }));
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { fetchTimeContext, timeContextQueryKey } from '@shared/time';
import type { CharityRole } from '@shared/operations/charity';
import { renderWithProviders } from '../../../../test/unit/support';
import { ModelsPanel } from './CharityModels';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

it('submits a new model with no scheduled dates before the site time zone is configured', async () => {
  const writes: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init?: RequestInit) => {
      if (path === '/admin/api/charity-models' && init?.method === 'POST') {
        writes.push(JSON.parse(String(init.body)));
        return Promise.resolve(
          Response.json(
            {
              error: {
                code: 'invalid_argument',
                message: 'Test stops after inspecting the request',
              },
            },
            { status: 400 },
          ),
        );
      }
      if (path.endsWith('/time-context'))
        return Promise.resolve(json({ mode: 'site', offset_minutes: null }));
      throw new Error('Unexpected request: ' + path);
    }),
  );
  const view = await renderWithProviders(
    <ModelsPanel
      role="admin"
      accountId="1"
      renderKeyManager={() => null}
      renderScopedKeys={() => null}
    />,
    {
      station: 'admin',
      role: 'admin',
      route: '/charity?charity_section=models&model_workspace=new',
    },
  );
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
  fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'preview' } });
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'charity-chat' } });
  await waitFor(() => {
    expect(view.queryClient.getQueryData(timeContextQueryKey('admin'))).toMatchObject({
      mode: 'site',
      offset_minutes: null,
    });
    expect(screen.getByRole('button', { name: 'Add charity model' })).toBeEnabled();
  });
  expect(view.container.querySelector('.field-error')).not.toBeInTheDocument();
  await view.user.click(screen.getByRole('button', { name: 'Add charity model' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    provider: 'preview',
    model: 'charity-chat',
    discount: { enabled: false, percent: 0, start_at: null, end_at: null },
  });
});

function EditDuringTimeHydration({
  role,
  field,
}: {
  role: CharityRole;
  field: 'Provider' | 'Model';
}) {
  const context = useQuery({
    queryKey: timeContextQueryKey(role),
    queryFn: ({ signal }) => fetchTimeContext(role, signal),
    staleTime: 30_000,
  });
  useEffect(() => {
    if (context.isSuccess) {
      // Deliver an ordinary field edit in the same commit as date hydration.
      fireEvent.change(screen.getByLabelText(field), { target: { value: 'headers' } });
    }
  }, [context.isSuccess, field]);
  return (
    <ModelsPanel
      role={role}
      accountId="1"
      renderKeyManager={() => null}
      renderScopedKeys={() => null}
    />
  );
}

it.each([
  ['admin', 'Provider'],
  ['admin', 'Model'],
  ['steward', 'Provider'],
  ['steward', 'Model'],
] as const)(
  'retains nullable discount dates when a %s %s edit overlaps time hydration',
  async (role, field) => {
    let complete!: (response: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string) => {
        if (path.endsWith('/time-context'))
          return new Promise<Response>((resolve) => {
            complete = resolve;
          });
        throw new Error('Unexpected request: ' + path);
      }),
    );
    const view = await renderWithProviders(<EditDuringTimeHydration role={role} field={field} />, {
      station: role === 'admin' ? 'admin' : 'user',
      role: role === 'admin' ? 'admin' : 'level6',
      route: '/charity?charity_section=models&model_workspace=new',
    });
    fireEvent.change(screen.getByLabelText(field === 'Provider' ? 'Model' : 'Provider'), {
      target: { value: 'example' },
    });
    await act(async () => complete(json({ mode: 'site', offset_minutes: 480 })));
    await waitFor(() => expect(screen.getByLabelText(field)).toHaveValue('headers'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Add charity model' })).toBeEnabled(),
    );
    expect(view.container.querySelector('.field-error')).not.toBeInTheDocument();
    for (const input of view.container.querySelectorAll('input[type="datetime-local"]')) {
      expect(input).toBeEnabled();
      expect(input).toHaveValue('');
    }
  },
);
