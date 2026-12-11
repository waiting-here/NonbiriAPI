import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../../test/unit/support';
import common from '@shared/i18n/common/en.json';
import { ApiError } from '@shared/query/http';
import type { ConnectionIntent, ConnectionResult } from './resourceOperation';
import { DirectoryBatch } from './DirectoryBatch';
import { PresetModelRow } from './PresetModels';
import type { Endpoint, EndpointKey, Model } from '../types';
import * as pageApi from '../pageApi';
import type { OperationOutcome } from '@shared/operations/useRetainedOperation';
const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  outcome: 'idle' as OperationOutcome,
  connector: undefined as string | undefined,
}));
afterEach(() => {
  mocks.outcome = 'idle';
  mocks.connector = undefined;
});
vi.mock('./ManualCatalog', () => ({
  ManualCatalog: ({ onPick }: { onPick: (entry: object, key: object) => void }) => (
    <button
      type="button"
      onClick={() =>
        onPick(
          {
            id: '11',
            note: 'Shared entry',
            base_url: 'https://provider.example/v1',
            connector_type: mocks.connector,
          },
          { id: '21', native_services: ['chat_completions', 'responses'] },
        )
      }
    >
      Choose shared grant
    </button>
  ),
}));
vi.mock('./useConnectionOperation', () => ({
  useConnectionOperation: (_account: string, onSaved: (value: ConnectionResult) => void) => ({
    run: async (intent: ConnectionIntent) => {
      const result = await mocks.run(intent);
      onSaved(result);
      return result;
    },
    outcome: mocks.outcome,
    isPending: false,
    error: null,
    refreshError: null,
    check: async () => undefined,
    reset: () => undefined,
  }),
}));
describe('directory model batch', () => {
  it('uses only compatible Chat in editable mappings and allows manual Responses', async () => {
    mocks.connector = 'openai-chat-completions';
    const view = await renderWithProviders(
      <DirectoryBatch
        accountId="1"
        rows={[
          {
            id: 'mixed',
            upstream_model_id: 'mixed-model',
            provider: 'demo',
            native_services: ['chat_completions', 'responses'],
            service_evidence: 'provider',
            needs_service_selection: false,
          },
          {
            id: 'responses',
            upstream_model_id: 'responses-model',
            provider: 'demo',
            native_services: ['responses'],
            service_evidence: 'provider',
            needs_service_selection: false,
          },
        ]}
      />,
      { station: 'user', role: 'user' },
    );
    await view.user.click(
      screen.getByText(common.common.connections.chooseEntry, { selector: 'strong' }),
    );
    await view.user.click(screen.getByRole('button', { name: 'Choose shared grant' }));
    const servicesFor = (model: string) =>
      within(
        within(screen.getByText(model, { selector: 'strong' }).closest('details')!).getByRole(
          'group',
          { name: common.common.nativeServices.title },
        ),
      );
    for (const [model, chatSelected] of [
      ['mixed-model', true],
      ['responses-model', false],
    ] as const) {
      const services = servicesFor(model);
      const chat = services.getByRole('checkbox', {
        name: common.common.modelTypes.chat_completions,
      });
      const responses = services.getByRole('checkbox', {
        name: common.common.modelTypes.responses,
      });
      if (chatSelected) expect(chat).toBeChecked();
      else expect(chat).not.toBeChecked();
      expect(responses).not.toBeChecked();
      await view.user.click(responses);
      expect(responses).toBeChecked();
    }
  });
  it('lets an existing model be corrected before binding and saves only the final ID', async () => {
    const c = common.common.connections;
    const models = ['51', '52'].map(
      (id) =>
        ({
          id,
          binding_revision: '3',
          full_name: 'demo/same-name-' + id,
        }) as Model,
    );
    vi.spyOn(pageApi, 'listModelsPage').mockResolvedValue({
      data: models,
      next_cursor: null,
      pagination: { page: '1', page_size: 20, total_items: '2', total_pages: '1' },
    });
    mocks.run.mockImplementation(async (intent: ConnectionIntent) => ({ kind: intent.kind }));
    const view = await renderWithProviders(
      <PresetModelRow
        accountId="1"
        initialProvider="demo"
        mapping={{
          model_id: 'fixed-model',
          entries: [
            { entry_id: '11', upstream_model_id: 'fixed-model', native_services: ['responses'] },
          ],
        }}
        entries={{ '11': { id: '11', note: 'Fixed entry' } as Endpoint }}
        grants={{ '11': { id: '21', native_services: ['responses'] } as EndpointKey }}
      />,
      { station: 'user', role: 'user' },
    );
    await view.user.click(screen.getByRole('button', { name: c.existingModel }));
    expect(screen.getByRole('button', { name: c.saveMapping })).toBeDisabled();
    const select = async (id: string) => {
      const cell = await screen.findByText('demo/same-name-' + id);
      await view.user.click(within(cell.closest('tr')!).getByRole('button', { name: c.select }));
    };
    await select('51');
    expect(
      screen.getByText(c.selectedPersonalModel.replace('{{name}}', models[0]!.full_name)),
    ).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: c.changePersonalModel }));
    await select('52');
    expect(mocks.run).not.toHaveBeenCalled();
    await view.user.click(screen.getByRole('button', { name: c.saveMapping }));
    await screen.findByText(c.mappingSaved);
    expect(mocks.run.mock.calls.map(([intent]) => intent.kind)).toEqual(['manual', 'binding']);
    expect(mocks.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ modelId: '52', revision: '3' }),
    );
  });

  it('restores an explicit preset mapping when the same entry is selected again', async () => {
    const view = await renderWithProviders(
      <PresetModelRow
        accountId="1"
        mapping={{
          model_id: 'fixed-model',
          entries: [
            { entry_id: '11', upstream_model_id: 'fixed-model', native_services: ['responses'] },
          ],
        }}
        entries={{
          '11': { id: '11', note: 'Fixed entry', connector_type: 'openai-responses' } as Endpoint,
        }}
        grants={{
          '11': { id: '21', native_services: ['chat_completions', 'responses'] } as EndpointKey,
        }}
      />,
      { station: 'user', role: 'user' },
    );
    const entry = screen.getByRole('checkbox', { name: 'Fixed entry · fixed-model' });
    await view.user.click(entry);
    await view.user.click(entry);
    const services = within(
      screen.getByRole('group', { name: common.common.nativeServices.title }),
    );
    expect(
      services.getByRole('checkbox', { name: common.common.modelTypes.chat_completions }),
    ).not.toBeChecked();
    expect(
      services.getByRole('checkbox', { name: common.common.modelTypes.responses }),
    ).toBeChecked();
  });
  it('defaults to known model capabilities and preserves a user override', async () => {
    const view = await renderWithProviders(
      <DirectoryBatch
        accountId="1"
        rows={[
          {
            id: 'known',
            upstream_model_id: 'known-model',
            provider: 'demo',
            native_services: ['chat_completions'],
            service_evidence: 'provider',
            needs_service_selection: false,
          },
        ]}
      />,
      { station: 'user', role: 'user' },
    );
    await view.user.click(
      screen.getByText(common.common.connections.chooseEntry, { selector: 'strong' }),
    );
    await view.user.click(screen.getByRole('button', { name: 'Choose shared grant' }));
    const row = screen.getByText('known-model', { selector: 'strong' }).closest('details')!;
    const chat = within(
      within(row).getByRole('group', { name: common.common.nativeServices.title }),
    ).getByRole('checkbox', {
      name: common.common.modelTypes.chat_completions,
    });
    expect(chat).toBeChecked();
    await view.user.click(chat);
    view.rerender(
      <DirectoryBatch
        accountId="1"
        rows={[
          {
            id: 'known',
            upstream_model_id: 'known-model',
            provider: 'demo',
            native_services: ['chat_completions', 'responses'],
            service_evidence: 'provider',
            needs_service_selection: false,
          },
        ]}
      />,
    );
    expect(chat).not.toBeChecked();
    expect(
      within(
        within(row).getByRole('group', { name: common.common.nativeServices.title }),
      ).getByRole('checkbox', { name: common.common.modelTypes.responses }),
    ).not.toBeChecked();
  });
  it('uses the same readiness for individual and batch saves when the upstream name is empty', async () => {
    mocks.run.mockClear();
    const c = common.common.connections;
    const view = await renderWithProviders(
      <DirectoryBatch
        accountId="1"
        rows={[
          {
            id: '1',
            upstream_model_id: 'model-a',
            provider: 'demo',
            native_services: [],
            service_evidence: 'unknown',
            needs_service_selection: true,
          },
        ]}
      />,
      { station: 'user', role: 'user' },
    );
    await view.user.click(screen.getByText(c.chooseEntry, { selector: 'strong' }));
    await view.user.click(screen.getByRole('button', { name: 'Choose shared grant' }));
    const row = screen.getByText('model-a', { selector: 'strong' }).closest('details')!;
    expect(within(row).getByRole('checkbox', { name: 'Shared entry · model-a' })).toBeChecked();
    await view.user.click(
      within(
        within(row).getByRole('group', { name: common.common.nativeServices.title }),
      ).getByRole('checkbox', { name: common.common.modelTypes.chat_completions }),
    );
    const single = within(row).getByRole('button', { name: c.saveMapping });
    const batch = screen.getByRole('button', {
      name: c.saveSelectedModels.replace('{{count}}', '1'),
    });
    expect(single).toBeEnabled();
    expect(batch).toBeEnabled();
    const upstream = within(row).getByLabelText(c.upstreamModel + ' · Shared entry');
    await view.user.clear(upstream);
    expect(single).toBeDisabled();
    expect(batch).toBeDisabled();
    await view.user.type(upstream, '  ');
    expect(single).toBeDisabled();
    expect(batch).toBeDisabled();
    await view.user.clear(upstream);
    await view.user.type(upstream, 'model-a');
    expect(single).toBeEnabled();
    mocks.outcome = 'refresh-failed';
    view.rerender(
      <DirectoryBatch
        accountId="1"
        rows={[
          {
            id: '1',
            upstream_model_id: 'model-a',
            provider: 'demo',
            native_services: [],
            service_evidence: 'unknown',
            needs_service_selection: true,
          },
        ]}
      />,
    );
    expect(single).toBeDisabled();
    expect(batch).toBeDisabled();
    await view.user.click(single);
    expect(mocks.run).not.toHaveBeenCalled();
  });
  it('asks for uncertain model capabilities and retries only unfinished stages after one model fails', async () => {
    const c = common.common.connections;
    let failed = false;
    mocks.run.mockImplementation(async (intent: ConnectionIntent) => {
      if (intent.kind === 'manual') return { kind: 'manual' };
      if (intent.kind === 'model') {
        if (intent.input.model === 'model-b' && !failed) {
          failed = true;
          throw new ApiError('invalid_request', 'Synthetic model failure', 400);
        }
        return {
          kind: 'model',
          model: {
            id: intent.input.model === 'model-a' ? '51' : '52',
            binding_revision: '1',
            full_name: 'demo/' + intent.input.model,
          },
        };
      }
      return { kind: 'binding' };
    });
    const rows = ['model-a', 'model-b'].map((upstream_model_id, index) => ({
      id: String(index + 1),
      upstream_model_id,
      provider: 'demo',
      native_services: [],
      service_evidence: 'unknown' as const,
      needs_service_selection: true,
    }));
    const view = await renderWithProviders(<DirectoryBatch accountId="1" rows={rows} />, {
      station: 'user',
      role: 'user',
    });
    await view.user.click(screen.getByText(c.chooseEntry, { selector: 'strong' }));
    await view.user.click(screen.getByRole('button', { name: 'Choose shared grant' }));
    const batch = screen.getByRole('button', {
      name: c.saveSelectedModels.replace('{{count}}', '2'),
    });
    expect(batch).toBeDisabled();
    for (const name of ['model-a', 'model-b']) {
      const title = screen.getByText(name, { selector: 'strong' });
      const row = title.closest('details')!;
      expect(within(row).getByRole('checkbox', { name: 'Shared entry · ' + name })).toBeChecked();
      const services = within(
        within(row).getByRole('group', { name: common.common.nativeServices.title }),
      ).getByRole('checkbox', { name: common.common.modelTypes.chat_completions });
      expect(services).not.toBeChecked();
      await view.user.click(services);
      expect(
        within(within(row).getByRole('group', { name: common.common.modelTypes.title })).getByRole(
          'checkbox',
          { name: common.common.modelTypes.chat_completions },
        ),
      ).toBeChecked();
    }
    expect(batch).toBeEnabled();
    await view.user.click(batch);
    const retry = await screen.findByRole('button', {
      name: c.retryUnfinishedModels.replace('{{count}}', '1'),
    });
    expect(screen.getAllByText(c.mappingSaved)).toHaveLength(1);
    await view.user.click(retry);
    await waitFor(() => expect(screen.getAllByText(c.mappingSaved)).toHaveLength(2));
    const intents = mocks.run.mock.calls.map(([intent]) => intent as ConnectionIntent);
    expect(intents.filter((intent) => intent.kind === 'manual')).toHaveLength(2);
    expect(
      intents.filter((intent) => intent.kind === 'manual').every((intent) => intent.reuseExisting),
    ).toBe(true);
    expect(
      intents.filter((intent) => intent.kind === 'model' && intent.input.model === 'model-a'),
    ).toHaveLength(1);
    expect(
      intents.filter((intent) => intent.kind === 'model' && intent.input.model === 'model-b'),
    ).toHaveLength(2);
    const bindings = intents.filter((intent) => intent.kind === 'binding');
    expect(bindings).toHaveLength(2);
    expect(bindings[0]).toMatchObject({
      modelId: '51',
      selection: {
        targets: [
          {
            endpoint_key_id: '21',
            upstream_model_id: 'model-a',
            native_services: ['chat_completions'],
          },
        ],
      },
    });
  });
});

it('keeps bulk drafts when one row remains and only applies them to unedited models', async () => {
  const c = common.common.connections;
  const rows = ['same-prefix-a', 'same-prefix-b'].map((name) => ({
    id: name,
    upstream_model_id: name,
    provider: 'old',
    native_services: [],
    service_evidence: 'unknown' as const,
    needs_service_selection: true,
  }));
  const batch = (count: number) => <DirectoryBatch rows={rows.slice(0, count)} accountId="1" />;
  const view = await renderWithProviders(batch(2), { station: 'user', role: 'user', locale: 'en' });
  const row = (name: string) => screen.getByText(name, { selector: 'strong' }).closest('details')!;
  const bulk = () =>
    screen.getByText(c.bulkModelSettings, { selector: 'strong' }).closest('details')!;
  const first = within(row('same-prefix-a')).getByLabelText(c.provider);
  await view.user.clear(first);
  await view.user.type(first, 'hand-edited');
  await view.user.click(within(bulk()).getByText(c.bulkModelSettings));
  await view.user.type(within(bulk()).getByLabelText(c.provider), 'next');
  view.rerender(batch(1));
  expect(screen.queryByText(c.bulkModelSettings)).toBeNull();
  view.rerender(batch(2));
  await view.user.click(within(bulk()).getByText(c.bulkModelSettings));
  expect(within(bulk()).getByLabelText(c.provider)).toHaveValue('next');
  expect(within(row('same-prefix-b')).getByLabelText(c.provider)).toHaveValue('old');
  await view.user.click(within(bulk()).getByRole('button', { name: c.applyToUnedited }));
  expect(within(row('same-prefix-a')).getByLabelText(c.provider)).toHaveValue('hand-edited');
  expect(within(row('same-prefix-b')).getByLabelText(c.provider)).toHaveValue('next');
});
