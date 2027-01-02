import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../../test/unit/support';
import common from '@shared/i18n/common/en.json';
import { ApiError } from '@shared/query/http';
import type { ConnectionIntent, ConnectionResult } from './resourceOperation';
import { DirectoryBatch } from './DirectoryBatch';
import { PresetModelRow } from './PresetModels';
import type { Binding, Endpoint, EndpointKey, Model } from '../types';
import * as api from '../api';
import * as pageApi from '../pageApi';
import * as requests from '../request';
import userEn from '../../../i18n/en.json';
import { checkModelNames, type NameDraft } from './modelNames';
import type { OperationOutcome } from '@shared/operations/useRetainedOperation';
const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  outcome: 'idle' as OperationOutcome,
  connector: undefined as string | undefined,
}));
const preview = (data: unknown[]) => ({ status: 200, headers: new Headers(), payload: { data } });
beforeEach(() => {
  mocks.run.mockReset();
  vi.spyOn(requests, 'coreRequest').mockImplementation(async (path, options) => {
    expect(path).toBe('/api/models/name-check');
    const { names } = options!.json as { names: NameDraft[] };
    return preview(names.map((item) => ({ suggested_model: item.model })));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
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
  it('identifies different grants of the same endpoint even with identical display names', async () => {
    const entry = {
      id: '11',
      note: 'Shared entry',
      connector_type: 'openai-compatible',
    } as Endpoint;
    const grant = (id: string) =>
      ({
        id,
        endpoint_id: entry.id,
        note: 'Same label',
        display_head: 'head',
        display_tail: 'tail',
        native_services: ['chat_completions'],
      }) as EndpointKey;
    const view = await renderWithProviders(
      <PresetModelRow
        accountId="1"
        editableUpstream
        grantsByEntry
        mapping={{
          model_id: 'same-model',
          entries: ['21', '22'].map((entry_id) => ({
            entry_id,
            upstream_model_id: 'same-model',
            native_services: [],
          })),
        }}
        entries={{ '21': entry, '22': entry }}
        grants={{ '21': grant('21'), '22': grant('22') }}
      />,
      { station: 'user', role: 'user' },
    );
    const first = screen.getByRole('checkbox', { name: /Shared entry.*#21.*Same label/ });
    const second = screen.getByRole('checkbox', { name: /Shared entry.*#22.*Same label/ });
    await view.user.click(first);
    expect(first).not.toBeChecked();
    expect(second).toBeChecked();
    expect(screen.queryByRole('textbox', { name: /Shared entry.*#21/ })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Shared entry.*#22/ })).toHaveValue('same-model');
    expect(mocks.run).not.toHaveBeenCalled();
  });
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
    await waitFor(() => expect(batch).toBeEnabled());
    expect(single).toBeEnabled();
    const upstream = within(row).getByLabelText(c.upstreamModel + ' · Shared entry');
    expect(upstream).not.toHaveAttribute('maxlength');
    const valid = '🐋'.repeat(512);
    fireEvent.change(upstream, { target: { value: valid } });
    expect(upstream).toHaveValue(valid);
    expect(single).toBeEnabled();
    expect(batch).toBeEnabled();
    for (const invalid of [valid + 'A', ' extra', 'left\tright']) {
      fireEvent.change(upstream, { target: { value: invalid } });
      expect(upstream).toHaveValue(invalid);
      expect(upstream).toHaveAttribute('aria-invalid', 'true');
      expect(single).toBeDisabled();
      expect(batch).toBeDisabled();
    }
    expect(mocks.run).not.toHaveBeenCalled();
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
    await waitFor(() => expect(batch).toBeEnabled());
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

const originalSource = {
  id: '51',
  model_id: '41',
  model_full_name: 'my/chat',
  endpoint_id: '11',
  endpoint_key_id: '21',
  endpoint_base_url: 'https://example.com/v1',
  connector_type: 'openai-compatible',
  connection_name: 'First service',
  endpoint_note: 'First endpoint',
  display_head: 'head',
  display_tail: 'tail',
  credential_note: 'Morning shift',
  key_note: 'Daily',
  upstream_model_id: 'Vendor/Chat',
  ord: 0,
  max_concurrency: 0,
  max_rpm: 0,
  state: 'available',
};

function renderCatalog(names = ['chat', 'other'], total = 1) {
  vi.mocked(requests.coreRequest).mockImplementation(async (_path, options) => {
    const { names } = options!.json as { names: NameDraft[] };
    return preview(
      names.map(({ model }) =>
        model === 'chat'
          ? {
              suggested_model: 'chat-2',
              existing: {
                id: '41',
                full_name: 'my/chat',
                binding_revision: '5',
                browse: {
                  available_binding_count: String(total),
                  preview: Array.from({ length: Math.min(3, total) }, (_, ord) => ({
                    ...originalSource,
                    id: String(51 + ord),
                    endpoint_key_id: String(21 - ord),
                    ord,
                  })),
                },
              },
            }
          : { suggested_model: model },
      ),
    );
  });
  return renderWithProviders(
    <DirectoryBatch
      accountId="1"
      initialTarget={{
        entry: {
          id: '12',
          connection_name: 'Second service',
          connector_type: 'openai-compatible',
        } as Endpoint,
        key: {
          id: '22',
          native_services: ['chat_completions', 'responses'],
          display_head: 'test',
          display_tail: 'last',
        } as EndpointKey,
      }}
      rows={names.map((name, i) => ({
        id: String(i + 1),
        provider: '',
        upstream_model_id: name,
        native_services: [],
        service_evidence: 'unknown',
        needs_service_selection: true,
        catalogEntry: {
          catalog_entry_id: String(i + 10),
          expected_pair_revision: '7',
          source: 'automatic',
        },
      }))}
    />,
    { station: 'user', role: 'user', locale: 'en' },
  );
}

it.each([false, true])(
  'keeps a colliding route separate unless asked to share it (attach=%s)',
  async (attach) => {
    const copy = userEn.user.models;
    const c = common.common.connections;
    mocks.run.mockImplementation(async (intent: ConnectionIntent) => {
      if (intent.kind === 'model')
        return {
          kind: 'model',
          model: {
            id: intent.input.model === 'chat-2' ? '42' : '43',
            binding_revision: '0',
            full_name: 'my/' + intent.input.model,
          },
        };
      return { kind: intent.kind, bindings: { binding_revision: '6' } };
    });
    const view = await renderCatalog();
    const row = within(screen.getByRole('group', { name: 'chat' }));
    expect(await row.findByDisplayValue('my/chat-2')).toBeVisible();
    expect(requests.coreRequest).toHaveBeenCalledTimes(1);
    expect(row.getByText('head…tail')).toBeVisible();
    expect(row.getByText('test…last')).toBeVisible();
    expect(row.getByText('First service')).toBeVisible();
    expect(row.getByText('Morning shift')).toBeVisible();
    expect(row.getByText('Second service')).toBeVisible();
    expect(row.getByRole('radio', { name: copy.keepSeparate })).toBeChecked();
    if (attach) {
      await view.user.click(row.getByRole('radio', { name: copy.attachExisting }));
      expect(row.queryByRole('textbox', { name: copy.callName })).toBeNull();
      expect(row.getByText(copy.addedSource)).toBeVisible();
    }
    const save = screen.getByRole('button', {
      name: c.saveSelectedModels.replace('{{count}}', '2'),
    });
    await waitFor(() => expect(save).toBeEnabled());
    await view.user.click(save);
    await waitFor(() => expect(screen.getAllByText(c.mappingSaved)).toHaveLength(2));
    expect(row.getByText(copy.sourcePath)).toBeVisible();
    expect(row.getByText('Second service')).toBeVisible();
    expect(row.queryByText(copy.originalSource)).toBeNull();
    expect(row.queryByText(copy.addedSource)).toBeNull();
    const writes = mocks.run.mock.calls.map(([intent]) => intent as ConnectionIntent);
    expect(writes.map((intent) => intent.kind)).toEqual(
      attach ? ['binding', 'model', 'binding'] : ['model', 'binding', 'model', 'binding'],
    );
    if (!attach)
      expect(writes[0]).toMatchObject({
        input: { provider: 'my', model: 'chat-2', model_types: ['chat_completions'] },
      });
    expect(writes.find((intent) => intent.kind === 'binding')).toMatchObject({
      modelId: attach ? '41' : '42',
      revision: attach ? '5' : '0',
      selection: {
        targets: [
          {
            endpoint_key_id: '22',
            upstream_model_id: 'chat',
            catalog_entry_id: '10',
            expected_pair_revision: '7',
            native_services: ['chat_completions'],
          },
        ],
      },
    });
    expect(requests.coreRequest).toHaveBeenCalledTimes(1);
  },
);

it.each([
  { observed: '6', expected: '6' },
  { observed: '7', expected: '5' },
])(
  'shares confirmed revisions across rows without adopting intervening changes ($observed)',
  async ({ observed, expected }) => {
    const copy = userEn.user.models;
    const c = common.common.connections;
    const getBindings = vi
      .spyOn(api, 'getBindings')
      .mockResolvedValue({ binding_revision: observed, bindings: [] });
    mocks.run.mockImplementation(async (intent: ConnectionIntent) => {
      if (intent.kind !== 'binding') throw Error('Unexpected write');
      if (intent.row === 'other' && observed === '7')
        throw new ApiError('conflict', 'New revision', 409);
      return {
        kind: 'binding',
        bindings: { binding_revision: intent.row === 'chat' ? observed : '7' },
      };
    });
    const view = await renderCatalog();
    const row = (name: string) => within(screen.getByRole('group', { name }));
    await view.user.click(await row('chat').findByRole('radio', { name: copy.attachExisting }));
    const callName = row('other').getByRole('textbox', { name: copy.callName });
    await view.user.clear(callName);
    await view.user.type(callName, 'my/chat');
    await view.user.click(await row('other').findByRole('radio', { name: copy.attachExisting }));
    const save = screen.getByRole('button', {
      name: c.saveSelectedModels.replace('{{count}}', '2'),
    });
    await waitFor(() => expect(save).toBeEnabled());
    await view.user.click(save);
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(2));
    expect(mocks.run.mock.calls.map(([intent]) => [intent.modelId, intent.revision])).toEqual([
      ['41', '5'],
      ['41', expected],
    ]);
    if (observed === '6') {
      await waitFor(() => expect(screen.getAllByText(c.mappingSaved)).toHaveLength(2));
      expect(getBindings).not.toHaveBeenCalled();
    } else {
      expect(getBindings).toHaveBeenCalledWith('41');
      expect(screen.getAllByText(c.mappingSaved)).toHaveLength(1);
      expect(row('other').getByRole('radio', { name: copy.attachExisting })).toBeChecked();
    }
  },
);

it('recognizes a duplicate beyond the preview, including a different service on the same pair', async () => {
  const copy = userEn.user.models;
  const c = common.common.connections;
  vi.spyOn(api, 'getBindings').mockResolvedValue({
    binding_revision: '5',
    bindings: [
      {
        id: '55',
        targets: [
          { endpoint_key_id: '21', upstream_model_id: 'Vendor/Chat' },
          { endpoint_key_id: '20', upstream_model_id: 'Vendor/Chat' },
          { endpoint_key_id: '19', upstream_model_id: 'Vendor/Chat' },
          { endpoint_key_id: '22', upstream_model_id: 'chat', native_services: ['responses'] },
        ],
      } as Binding,
    ],
  });
  mocks.run.mockRejectedValue(new ApiError('conflict', 'Duplicate source', 409));
  const view = await renderCatalog(['chat'], 4);
  const row = within(screen.getByRole('group', { name: 'chat' }));
  await view.user.click(await row.findByRole('radio', { name: copy.attachExisting }));
  const save = screen.getByRole('button', { name: c.saveSelectedModels.replace('{{count}}', '1') });
  await waitFor(() => expect(save).toBeEnabled());
  await view.user.click(save);
  expect(await row.findByText(copy.sourceAlreadyAdded)).toBeVisible();
  expect(row.queryByText(c.mappingSaved)).toBeNull();
  const retry = screen.getByRole('button', {
    name: c.retryUnfinishedModels.replace('{{count}}', '1'),
  });
  await waitFor(() => expect(retry).toBeDisabled());
  await view.user.click(row.getByRole('radio', { name: copy.keepSeparate }));
  expect(row.getByDisplayValue('my/chat-2')).toBeVisible();
  await waitFor(() => expect(retry).toBeEnabled());
  expect(mocks.run).toHaveBeenCalledTimes(1);
});

it('previews valid call names in order even around an oversized draft', async () => {
  const a = { provider: 'a', model: 'one' },
    b = { provider: 'b', model: 'two' };
  const names = [a, { ...a, model: '🐋'.repeat(65536) }, { ...a, provider: '[公益]test' }, b];
  const signal = new AbortController().signal;
  expect(await checkModelNames(names, signal)).toEqual([
    { suggested_model: 'one' },
    { invalid: true },
    { invalid: true },
    { suggested_model: 'two' },
  ]);
  expect(requests.coreRequest).toHaveBeenCalledOnce();
  expect(requests.coreRequest).toHaveBeenCalledWith('/api/models/name-check', {
    method: 'POST',
    json: { names: [a, b] },
    signal,
  });
});
