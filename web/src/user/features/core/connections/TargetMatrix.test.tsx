import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useState } from 'react';
import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../../test/unit/support';
import { TargetMatrix, type MatrixTarget } from './TargetMatrix';
import type { ModelType } from '@shared/modelTypes';
const environment = { station: 'user', role: 'user', locale: 'en' } as const;
function Harness({
  modelTypes = ['chat_completions'],
}: {
  modelTypes?: readonly ModelType[];
} = {}) {
  const [rows, setRows] = useState<MatrixTarget[]>([
    {
      endpoint_key_id: '11',
      upstream_model_id: 'vendor/a',
      native_services: ['responses'],
      options: ['chat_completions', 'responses'],
      label: 'Entry A',
    },
    {
      endpoint_key_id: '12',
      upstream_model_id: 'vendor/b',
      native_services: [],
      options: ['chat_completions', 'responses'],
      label: 'Entry B',
    },
  ]);
  return (
    <>
      <TargetMatrix
        accountId="1"
        modelId="31"
        modelTypes={modelTypes}
        value={rows}
        onChange={setRows}
      />
      <output data-testid="targets">{JSON.stringify(rows)}</output>
    </>
  );
}
describe('ordered native target matrix', () => {
  it.each([
    ['chat_completions', ['chat_completions']],
    ['responses', []],
  ] as const)(
    'starts a new target with only compatible Chat for a model serving %s',
    async (operation, defaults) => {
      const fixture = JSON.parse(
        readFileSync(
          resolve(process.cwd(), '../internal/resources/testdata/binding_candidates.json'),
          'utf8',
        ),
      );
      const requests: string[] = [];
      const endpoint = JSON.parse(
        readFileSync(
          resolve(process.cwd(), '../internal/resources/testdata/endpoint.json'),
          'utf8',
        ),
      );
      const key = JSON.parse(
        readFileSync(
          resolve(process.cwd(), '../internal/resources/testdata/endpoint_key.json'),
          'utf8',
        ),
      );
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(async (input) => {
          requests.push(String(input));
          const path = new URL(String(input), 'https://app.example').pathname;
          const rows =
            path === '/api/connections'
              ? []
              : path === '/api/endpoints'
                ? [{ ...endpoint, id: '11', key_count: '1' }]
                : path === '/api/endpoints/11/keys'
                  ? [{ ...key, id: '13', endpoint_id: '11' }]
                  : path === '/api/models/31/binding-candidates'
                    ? [
                        {
                          ...fixture.data[0],
                          connector_type: 'openai-chat-completions',
                          endpoint_key_id: '13',
                          upstream_model_id: 'vendor/c',
                          endpoint_note: 'Entry C',
                        },
                      ]
                    : undefined;
          if (!rows) throw new Error('Unexpected request: ' + path);
          return new Response(
            JSON.stringify({
              data: rows,
              next_cursor: null,
              pagination: {
                page: '1',
                page_size: 20,
                total_items: String(rows.length),
                total_pages: '1',
              },
            }),
            { headers: { 'Content-Type': 'application/json' } },
          );
        }),
      );
      const view = await renderWithProviders(<Harness modelTypes={[operation]} />, environment);
      await view.user.click(screen.getByText('Add model sources', { exact: true }));
      await view.user.click(await screen.findByRole('checkbox', { name: /vendor\/c/ }));
      const candidateRequest = requests.find((path) =>
        path.startsWith('/api/models/31/binding-candidates?'),
      );
      expect(candidateRequest).toBeDefined();
      const filters = new URL(candidateRequest!, 'https://app.example').searchParams;
      expect(Object.fromEntries(filters)).toMatchObject({
        endpoint_id: '11',
        key_id: '13',
        page: '1',
        page_size: '20',
      });
      const added = screen.getByRole('group', { name: '3. Entry C · key note · head…tail #13' });
      const chat = within(added).getByRole('checkbox', { name: 'Chat completions' });
      if (defaults.length) expect(chat).toBeChecked();
      else expect(chat).not.toBeChecked();
      const responses = within(added).getByRole('checkbox', { name: 'Responses' });
      expect(responses).not.toBeChecked();
      const rows = JSON.parse(screen.getByTestId('targets').textContent!) as MatrixTarget[];
      expect(rows[2]).toMatchObject({
        endpoint_key_id: '13',
        upstream_model_id: 'vendor/c',
        native_services: defaults,
      });
      await view.user.click(responses);
      const selected = JSON.parse(screen.getByTestId('targets').textContent!) as MatrixTarget[];
      expect(selected[2]?.native_services).toEqual([...defaults, 'responses']);
    },
  );
  it('applies an explicit bulk selection only to empty targets, preserving an exception and target order', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [],
            next_cursor: null,
            pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );
    const view = await renderWithProviders(<Harness />, environment);
    const bulk = screen.getByText('Choose APIs in bulk').closest('details')!;
    await view.user.click(within(bulk).getByText('Choose APIs in bulk'));
    await view.user.click(within(bulk).getByRole('checkbox', { name: 'Chat completions' }));
    await view.user.click(
      within(bulk).getByRole('button', { name: 'Apply to targets without selected APIs' }),
    );
    let rows = JSON.parse(screen.getByTestId('targets').textContent!) as MatrixTarget[];
    expect(rows.map((row) => row.native_services)).toEqual([['responses'], ['chat_completions']]);
    const second = screen.getByRole('group', { name: '2. Entry B · #12' });
    await view.user.click(within(second).getByRole('button', { name: 'Move up' }));
    rows = JSON.parse(screen.getByTestId('targets').textContent!) as MatrixTarget[];
    expect(rows.map((row) => row.upstream_model_id)).toEqual(['vendor/b', 'vendor/a']);
    expect(rows[1]?.native_services).toEqual(['responses']);
  });
});
