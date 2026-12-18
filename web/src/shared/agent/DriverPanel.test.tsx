import { act, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@shared/query/http';
import { DisplayTimeContext } from '@shared/components/timeContextValue';
import { renderWithProviders } from '../../../test/unit/support';
import common from '@shared/i18n/common/en.json';
import { DriverPanel } from './DriverPanel';
import { ChatGPTConnection } from './ChatGPTConnection';
import { newProfile, type DriverConfiguration, type DriverProfile } from './driversApi';

const mocks = vi.hoisted(() => ({
  drivers: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  models: vi.fn(),
  binding: vi.fn(),
  status: vi.fn(),
  target: vi.fn(),
  import: vi.fn(),
  logout: vi.fn(),
  owners: vi.fn(),
}));
vi.mock('./driversApi', async (original) => ({
  ...(await original<typeof import('./driversApi')>()),
  getDrivers: mocks.drivers,
  saveProfile: mocks.save,
  deleteProfile: mocks.remove,
  discoverProfileModels: mocks.models,
  saveBinding: mocks.binding,
  getChatGPT: mocks.status,
  getChatGPTTarget: mocks.target,
  importChatGPT: mocks.import,
  logoutChatGPT: mocks.logout,
}));
vi.mock('./CodexConnection', () => ({ CodexConnection: () => null }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  getMemoryOwners: mocks.owners,
}));
const text = common.common.agent.drivers;
const connected = {
  connected: true,
  revision: '2',
  host_id: 'synthetic-host',
  account_label: 'Synthetic account',
  expires_at: 1000000000,
  needs_login: false,
};
let config: DriverConfiguration;
const profile = (): DriverProfile => ({
  ...newProfile(),
  id: '1',
  name: 'Source one',
  settings: {
    ...newProfile().settings,
    driver_id: '1',
    revision: '2',
    base_url: 'https://synthetic.test/v1',
    model: 'synthetic-model',
    has_key: true,
  },
});
beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  config = { profiles: [{ ...newProfile(), id: '0', name: 'Original' }, profile()], bindings: [] };
  mocks.drivers.mockImplementation(async () => config);
  mocks.status.mockResolvedValue(connected);
  mocks.models.mockResolvedValue(['new-model']);
  mocks.owners.mockResolvedValue({
    items: [{ id: '7', role: 'level5', label: 'Synthetic steward' }],
    total: '1',
    page: 1,
    page_size: 10,
    current_owner_id: '8',
  });
  mocks.binding.mockImplementation(async (input) => {
    const value = {
      scope: input.scope,
      actor_id: input.actor_id,
      driver_id: input.driver_id ?? '0',
      revision: input.driver_id === null ? '0' : '1',
    };
    config = { ...config, bindings: input.driver_id === null ? [] : [value] };
    return value;
  });
});
async function mount(connectionOnly = false) {
  const view = await renderWithProviders(
    <DisplayTimeContext.Provider value={{ mode: 'site', offset_minutes: 0 }}>
      {connectionOnly ? (
        <ChatGPTConnection account="synthetic" active />
      ) : (
        <DriverPanel account="synthetic" active />
      )}
    </DisplayTimeContext.Provider>,
    { station: 'admin', role: 'admin' },
  );
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'synthetic' } });
  if (connectionOnly) await screen.findByText('Synthetic account', { exact: false });
  else await screen.findByRole('button', { name: common.common.edit });
  return view;
}
describe('Model source settings', () => {
  it('keeps an edited source until a switch is explicit, even when both names match', async () => {
    const { user, queryClient } = await mount();
    config = {
      ...config,
      profiles: [
        ...config.profiles,
        {
          ...profile(),
          id: '2',
          settings: { ...profile().settings, driver_id: '2', model: 'other-model' },
        },
      ],
    };
    act(() => {
      queryClient.setQueryData(['admin', 'ai', 'synthetic', 'drivers'], config);
    });
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: common.common.edit })).toHaveLength(2),
    );
    const [a, b] = screen.getAllByRole('button', { name: common.common.edit });
    await user.click(a!);
    const form = screen.getByRole('form', { name: text.editSource });
    expect(form).toHaveFocus();
    const name = within(form).getByLabelText(text.name);
    await user.clear(name);
    await user.type(name, 'Different draft');
    const secret = within(form).getByLabelText(common.common.connections.secret);
    await user.type(secret, 'local-only-secret');
    await user.click(a!);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(form).toHaveFocus();
    await user.click(b!);
    const prompt = await screen.findByRole('alertdialog');
    expect(prompt).toHaveTextContent('#1 · Source one');
    expect(prompt).toHaveTextContent('#2 · Source one');
    expect(prompt).not.toHaveTextContent('local-only-secret');
    await user.click(within(prompt).getByRole('button', { name: text.continueEditing }));
    await waitFor(() => expect(form).toHaveFocus());
    expect(name).toHaveValue('Different draft');
    expect(secret).toHaveValue('local-only-secret');
    await user.click(b!);
    await user.click(screen.getByRole('button', { name: text.discardSwitch }));
    const replacement = screen.getByRole('form', { name: text.editSource });
    expect(replacement).toHaveTextContent('#2 · Source one');
    await waitFor(() => expect(replacement).toHaveFocus());
    expect(within(replacement).getByLabelText(common.common.connections.secret)).toHaveValue('');
    expect(within(replacement).getByLabelText(common.common.connections.model)).toHaveValue(
      'other-model',
    );
    await user.click(within(replacement).getByRole('button', { name: common.common.close }));
    expect(b).toHaveFocus();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('blocks source replacement through saving and lets the next clean source open directly', async () => {
    const { user } = await mount();
    const edit = screen.getByRole('button', { name: common.common.edit });
    const add = screen.getByRole('button', { name: text.addSource });
    await user.click(edit);
    const editor = within(screen.getByRole('form', { name: text.editSource }));
    let finish!: (value: DriverProfile) => void;
    mocks.save.mockImplementationOnce(
      () =>
        new Promise<DriverProfile>((resolve) => {
          finish = resolve;
        }),
    );
    await user.type(editor.getByLabelText(text.name), ' saved');
    await user.click(editor.getByRole('button', { name: common.common.save }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(add).toBeDisabled();
    expect(edit).toBeDisabled();
    await user.click(add);
    const saved = { ...profile(), name: 'Source one saved' };
    config = { ...config, profiles: [config.profiles[0]!, saved] };
    await act(async () => finish(saved));
    await waitFor(() => expect(add).toBeEnabled());
    await user.click(add);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText(text.name)).toHaveValue('Chat Completions API');
  });

  it('does not switch to a source that disappeared during confirmation', async () => {
    const { user, queryClient } = await mount();
    await user.click(screen.getByRole('button', { name: text.addSource }));
    await user.type(screen.getByLabelText(text.name), ' new');
    await user.click(screen.getByRole('button', { name: common.common.edit }));
    act(() =>
      queryClient.setQueryData(['admin', 'ai', 'synthetic', 'drivers'], {
        ...config,
        profiles: [config.profiles[0]],
      }),
    );
    expect(await screen.findByText(text.targetGone)).toBeVisible();
    expect(screen.getByRole('button', { name: text.discardSwitch })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: text.continueEditing }));
    expect(screen.getByLabelText(text.name)).toHaveValue('Chat Completions API new');
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('keeps a complete source name and checks the bytes that will be sent', async () => {
    const { user } = await mount();
    await user.click(screen.getByRole('button', { name: common.common.edit }));
    const form = within(screen.getByRole('form', { name: text.editSource }));
    const name = form.getByLabelText(text.name);
    const save = form.getByRole('button', { name: common.common.save });
    for (const raw of ['x'.repeat(201), '潮'.repeat(67), '   ']) {
      await user.clear(name);
      await user.paste(raw);
      expect(name).toHaveValue(raw);
      expect(name).toHaveAttribute('aria-invalid', 'true');
      expect(save).toBeDisabled();
      expect(
        form.getByRole('button', { name: common.common.agent.saveAndDiscover }),
      ).toBeDisabled();
      await user.keyboard('{Enter}');
    }
    expect(mocks.save).not.toHaveBeenCalled();
    await user.clear(name);
    const exact = '🌊'.repeat(50);
    await user.paste(' ' + exact + ' ');
    mocks.save.mockImplementationOnce(async () => ({ ...profile(), name: exact }));
    await user.click(save);
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    expect(mocks.save.mock.calls[0][1].name).toBe(exact);
  });

  it('saves reasoning effort from the visible source control and preserves other reasoning options', async () => {
    config.profiles[1] = {
      ...profile(),
      settings: {
        ...profile().settings,
        provider: 'responses',
        extra_parameters: { reasoning: { effort: 'low', summary: 'auto' } },
      },
    };
    mocks.save.mockImplementation(async (_id, input) => {
      const value = {
        ...profile(),
        name: input.name,
        settings: { ...profile().settings, ...input.settings, revision: '3' },
      };
      config = { ...config, profiles: [config.profiles[0], value] };
      return value;
    });
    const view = await mount();
    await view.user.click(screen.getByRole('button', { name: common.common.edit }));
    const editor = screen.getByRole('form', { name: text.editSource });
    const effort = within(editor).getByRole('combobox', {
      name: common.common.agent.reasoningEffort.label,
    });
    expect(effort).toHaveValue('low');
    await view.user.selectOptions(effort, 'high');
    await view.user.click(within(editor).getByRole('button', { name: common.common.save }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    expect(mocks.save.mock.calls[0]?.[1].settings.extra_parameters).toEqual({
      reasoning: { effort: 'high', summary: 'auto' },
    });
    expect(effort).toHaveValue('high');
  });

  it.each(['protocol', 'URL'])(
    'discards a late catalogue after the source %s changes',
    async (change) => {
      let complete!: (models: string[]) => void;
      mocks.models.mockImplementation(
        () =>
          new Promise<string[]>((resolve) => {
            complete = resolve;
          }),
      );
      const view = await mount();
      await view.user.click(screen.getByRole('button', { name: common.common.edit }));
      const editor = screen.getByRole('form', { name: text.editSource });
      await view.user.click(
        within(editor).getByRole('button', { name: common.common.agent.discoverModels }),
      );
      await waitFor(() => expect(mocks.models).toHaveBeenCalledOnce());
      if (change === 'protocol')
        await view.user.selectOptions(within(editor).getByLabelText(text.provider), 'responses');
      else await view.user.clear(within(editor).getByLabelText(common.common.connections.entryURL));
      await act(async () => {
        complete(['late-old-provider-model']);
      });
      const model = within(editor).getByRole('combobox', { name: common.common.connections.model });
      await view.user.clear(model);
      await view.user.type(model, 'late-');
      await view.user.keyboard('{ArrowDown}');
      expect(
        screen.queryByRole('option', { name: 'late-old-provider-model' }),
      ).not.toBeInTheDocument();
      expect(within(editor).getByLabelText(text.provider)).toHaveValue(
        change === 'protocol' ? 'responses' : 'chat_completions',
      );
    },
  );
  it('updates independent profile fields and retires the previous delete confirmation on read', async () => {
    const { user } = await mount();
    await user.click(screen.getByRole('button', { name: common.common.edit }));
    const form = within(screen.getByRole('form', { name: text.editSource }));
    const a = common.common.agent;
    await user.click(form.getByText(a.advanced, { selector: 'strong' }));
    const timeout = form.getByLabelText(a.timeout);
    await user.clear(timeout);
    await user.type(timeout, '77');
    await user.click(form.getByRole('button', { name: common.common.connections.delete }));
    expect(form.getAllByRole('button', { name: common.common.connections.delete })).toHaveLength(2);
    const saved = profile();
    saved.settings.max_output_tokens = 512;
    saved.settings.revision = '3';
    config = { ...config, profiles: [config.profiles[0], saved] };
    await user.click(form.getByRole('button', { name: a.loadCurrent }));
    const apply = form.queryByRole('button', { name: a.keepDraft });
    if (apply) await user.click(apply);
    await waitFor(() => expect(form.getByLabelText(a.maxOutput)).toHaveValue('512'));
    expect(form.getAllByRole('button', { name: common.common.connections.delete })).toHaveLength(1);
    expect(timeout).toHaveValue('77');
    mocks.save.mockImplementation(async (_id, input) => ({
      ...saved,
      settings: { ...saved.settings, ...input.settings, revision: '4' },
    }));
    await user.click(form.getByRole('button', { name: common.common.save }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    expect(mocks.save.mock.calls[0][1]).toMatchObject({
      expected_revision: '3',
      settings: { max_output_tokens: 512, timeout_seconds: 77 },
    });
  });

  it('reviews a profile name changed in both tabs before the next submit', async () => {
    const { user } = await mount();
    await user.click(screen.getByRole('button', { name: common.common.edit }));
    const form = within(screen.getByRole('form', { name: text.editSource }));
    const a = common.common.agent;
    const name = form.getByLabelText(text.name);
    await user.clear(name);
    await user.type(name, 'Local');
    mocks.save.mockImplementationOnce(async () => {
      config = {
        ...config,
        profiles: [
          config.profiles[0],
          { ...profile(), name: 'Elsewhere', settings: { ...profile().settings, revision: '3' } },
        ],
      };
      throw new ApiError('conflict', 'Changed elsewhere', 409);
    });
    await user.click(form.getByRole('button', { name: common.common.save }));
    await user.click(await form.findByRole('button', { name: a.keepDraft }));
    expect(name).toHaveValue('Local');
    expect(form.getByRole('button', { name: common.common.save })).toBeDisabled();
    expect(form.getByRole('button', { name: a.saveAndDiscover })).toBeDisabled();
    expect(form.getByRole('button', { name: common.common.connections.delete })).toBeDisabled();
    await user.click(name);
    await user.keyboard('{Enter}');
    expect(mocks.save).toHaveBeenCalledOnce();
    await user.click(form.getByRole('button', { name: common.common.keyLimits.keepMine }));
    expect(name).toHaveValue('Local');
    expect(form.getByRole('button', { name: common.common.save })).toBeEnabled();
    expect(mocks.save).toHaveBeenCalledOnce();
    await user.click(form.getByRole('button', { name: common.common.close }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Elsewhere');
    await user.click(screen.getByRole('button', { name: text.continueEditing }));
    expect(name).toHaveValue('Local');
  });

  it('requires an explicit zero to remove the Responses output limit', async () => {
    const source = profile();
    source.settings.provider = 'responses';
    config.profiles[1] = source;
    mocks.save.mockImplementation(async (_id, input) => ({
      ...source,
      settings: { ...source.settings, ...input.settings, revision: '3' },
    }));
    const { user } = await mount();
    await user.click(screen.getByRole('button', { name: common.common.edit }));
    const form = within(screen.getByRole('form', { name: text.editSource }));
    await user.click(form.getByText(common.common.agent.advanced, { selector: 'strong' }));
    const limit = form.getByLabelText(common.common.agent.maxOutput);
    await user.clear(limit);
    expect(limit).toHaveValue('');
    expect(form.getByRole('button', { name: common.common.save })).toBeDisabled();
    await user.type(limit, '1e');
    expect(limit).toHaveValue('1e');
    expect(form.getByRole('button', { name: common.common.agent.saveAndDiscover })).toBeDisabled();
    expect(mocks.save).not.toHaveBeenCalled();
    await user.clear(limit);
    await user.type(limit, '0');
    await user.click(form.getByRole('button', { name: common.common.agent.saveAndDiscover }));
    await waitFor(() => expect(mocks.models).toHaveBeenCalledOnce());
    expect(mocks.save.mock.calls[0]?.[1].settings.max_output_tokens).toBe(0);
  });

  it('shows the source number beside the independently readable name', async () => {
    await mount();
    const table = screen.getByRole('table', { name: text.sources });
    const label = within(table).getByText('Source one', { exact: true });
    expect(label.closest('tr')).toHaveTextContent('#1');
  });

  it('retries the saved model catalogue without saving a later change to the source', async () => {
    const { user } = await mount();
    await user.click(screen.getByRole('button', { name: common.common.edit }));
    const form = within(screen.getByRole('form', { name: text.editSource }));
    const a = common.common.agent;
    mocks.models.mockRejectedValueOnce(new ApiError('service_unavailable', 'Read failed', 503));
    await user.click(form.getByRole('button', { name: a.discoverModels }));
    await form.findByRole('button', { name: text.retryCatalogue });
    const input = form.getByLabelText(text.name);
    await user.clear(input);
    await user.type(input, 'Only a draft');
    expect(form.getByRole('button', { name: a.saveAndDiscover })).toBeEnabled();
    await user.click(form.getByRole('button', { name: text.retryCatalogue }));
    await waitFor(() => expect(mocks.models).toHaveBeenCalledTimes(2));
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.models.mock.calls.map((call) => call[0])).toEqual(['1', '1']);
    expect(input).toHaveValue('Only a draft');
    expect(form.getByRole('button', { name: a.saveAndDiscover })).toBeEnabled();
  });

  it('retains the last model list when a timeout edit saves but the same source cannot refresh', async () => {
    const { user } = await mount();
    await user.click(screen.getByRole('button', { name: common.common.edit }));
    const form = within(screen.getByRole('form', { name: text.editSource }));
    const a = common.common.agent;
    await user.click(form.getByRole('button', { name: a.discoverModels }));
    await form.findByText(a.quota.catalogueUpdated.replace('{{count}}', '1'), { exact: false });
    await user.click(form.getByText(a.advanced, { selector: 'strong' }));
    const timeout = form.getByLabelText(a.timeout);
    await user.clear(timeout);
    await user.type(timeout, '77');
    mocks.save.mockImplementationOnce(async (_id, input) => {
      const value = {
        ...profile(),
        settings: { ...profile().settings, ...input.settings, revision: '3' },
      };
      config = { ...config, profiles: [config.profiles[0], value] };
      return value;
    });
    mocks.models.mockRejectedValueOnce(new ApiError('service_unavailable', 'Read failed', 503));
    await user.click(form.getByRole('button', { name: a.saveAndDiscover }));
    expect(await form.findByText(a.quota.stale, { exact: false })).toBeVisible();
    expect(timeout).toHaveValue('77');
    expect(mocks.models).toHaveBeenCalledTimes(2);
    const model = form.getByRole('combobox', { name: common.common.connections.model });
    await user.clear(model);
    await user.type(model, 'new-');
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('option', { name: 'new-model' })).toBeVisible();
    await user.keyboard('{Escape}');
    await user.clear(form.getByLabelText(common.common.connections.entryURL));
    expect(form.queryByText(a.quota.stale, { exact: false })).not.toBeInTheDocument();
  });
  it('saves before fetching models and keeps API keys out of caches', async () => {
    const order: string[] = [];
    mocks.save.mockImplementation(async (_id, input) => {
      order.push('save');
      const value = {
        ...profile(),
        name: input.name,
        settings: { ...profile().settings, ...input.settings, revision: '3' },
      };
      config = { ...config, profiles: [config.profiles[0], value] };
      return value;
    });
    mocks.models.mockImplementation(async () => {
      order.push('models');
      return ['new-model'];
    });
    const view = await mount();
    await view.user.click(screen.getByRole('button', { name: common.common.edit }));
    const editor = screen.getByRole('form', { name: text.editSource });
    await view.user.type(
      within(editor).getByLabelText(common.common.connections.secret),
      'synthetic-key-value',
    );
    await view.user.click(
      within(editor).getByRole('button', { name: common.common.agent.saveAndDiscover }),
    );
    await waitFor(() => expect(order).toEqual(['save', 'models']));
    expect(mocks.save.mock.calls[0][1].api_key).toBe('synthetic-key-value');
    expect(
      JSON.stringify(
        view.queryClient
          .getQueryCache()
          .getAll()
          .map((item) => item.state.data),
      ),
    ).not.toContain('synthetic-key-value');
    expect(
      JSON.stringify(
        view.queryClient
          .getMutationCache()
          .getAll()
          .map((item) => item.state.variables),
      ),
    ).not.toContain('synthetic-key-value');
    expect(within(editor).getByLabelText(common.common.connections.model)).toHaveValue(
      'synthetic-model',
    );
    const model = within(editor).getByRole('combobox', { name: common.common.connections.model });
    await view.user.clear(model);
    await view.user.type(model, 'new-');
    await view.user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('option', { name: 'new-model' })).toBeVisible();
  });
  it('keeps a conflicting draft until the administrator adopts the current revision', async () => {
    mocks.save.mockImplementation(async () => {
      config = {
        ...config,
        profiles: [
          config.profiles[0],
          { ...profile(), settings: { ...profile().settings, revision: '3' } },
        ],
      };
      throw new ApiError('conflict', 'Changed elsewhere', 409);
    });
    const view = await mount();
    await view.user.click(screen.getByRole('button', { name: common.common.edit }));
    const editor = screen.getByRole('form', { name: text.editSource });
    const name = within(editor).getByLabelText(text.name);
    await view.user.clear(name);
    await view.user.type(name, 'My draft');
    await view.user.click(within(editor).getByRole('button', { name: common.common.save }));
    await screen.findByText(text.currentRevision.replace('{{revision}}', '3'));
    expect(name).toHaveValue('My draft');
    await view.user.click(
      within(editor).getByRole('button', { name: common.common.agent.keepDraft }),
    );
    mocks.save.mockImplementation(async (_id, input) => ({
      ...profile(),
      name: input.name,
      settings: { ...profile().settings, revision: '4' },
    }));
    await view.user.click(within(editor).getByRole('button', { name: common.common.save }));
    await waitFor(() => expect(mocks.save.mock.calls[1][1].expected_revision).toBe('3'));
  });
  it('starts a new editor after creating one source, even when the list refresh fails', async () => {
    const { user } = await mount();
    const add = screen.getByRole('button', { name: text.addSource });
    const form = () => within(screen.getByRole('form', { name: text.editSource }));
    mocks.save.mockImplementation(async (_id, input) => {
      const id = String(config.profiles.length + 1);
      const result = {
        id,
        name: input.name,
        settings: {
          ...profile().settings,
          ...input.settings,
          revision: '1',
          driver_id: id,
          has_key: false,
        },
      };
      config = { ...config, profiles: [...config.profiles, result] };
      return result;
    });
    await user.click(add);
    for (const name of ['Cliff', 'Harbor']) {
      expect(form().getByLabelText(text.name)).toHaveValue('Chat Completions API');
      expect(form().getByLabelText(common.common.connections.entryURL)).toHaveValue('');
      expect(
        form().queryByRole('button', { name: common.common.connections.delete }),
      ).not.toBeInTheDocument();
      await user.clear(form().getByLabelText(text.name));
      await user.type(form().getByLabelText(text.name), name);
      await user.selectOptions(form().getByLabelText(text.provider), 'chatgpt');
      if (name === 'Cliff')
        mocks.drivers.mockRejectedValueOnce(
          new ApiError('service_unavailable', 'List is offline', 503),
        );
      await user.click(form().getByRole('button', { name: common.common.save }));
      await waitFor(() =>
        expect(
          form().getByRole('button', { name: common.common.connections.delete }),
        ).toBeEnabled(),
      );
      await user.click(add);
    }
    expect(
      mocks.save.mock.calls.map(([id, input]) => [id, input.expected_revision, input.name]),
    ).toEqual([
      [null, '0', 'Cliff'],
      [null, '0', 'Harbor'],
    ]);
  });

  it('keeps a removed draft for an explicit new source without carrying over a key', async () => {
    const { user } = await mount();
    await user.click(screen.getByRole('button', { name: common.common.edit }));
    const a = common.common.agent;
    const form = () => within(screen.getByRole('form', { name: text.editSource }));
    const input = form().getByLabelText(text.name);
    await user.clear(input);
    await user.type(input, 'Local');
    await user.click(form().getByText(a.advanced, { selector: 'strong' }));
    const timeout = form().getByLabelText(a.timeout);
    await user.clear(timeout);
    await user.type(timeout, '93');
    await user.type(form().getByLabelText(common.common.connections.secret), 'local-only');
    config = { ...config, profiles: config.profiles.slice(0, 1) };
    await user.click(form().getByRole('button', { name: a.loadCurrent }));
    const reuse = await screen.findByRole('button', { name: text.reuseDraft });
    expect(input).toHaveValue('Local');
    expect(form().getByRole('button', { name: common.common.save })).toBeDisabled();
    expect(form().getByRole('button', { name: common.common.connections.delete })).toBeDisabled();
    expect(form().getByLabelText(common.common.connections.secret)).toHaveValue('');
    expect(form().queryByText(a.secretKeep)).not.toBeInTheDocument();
    await user.click(reuse);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(form().getByLabelText(a.timeout)).toHaveValue('93');
    expect(form().getByLabelText(text.name)).toHaveValue('Local');
    expect(form().getByLabelText(common.common.connections.secret)).toHaveValue('');
    expect(
      form().queryByRole('button', { name: common.common.connections.delete }),
    ).not.toBeInTheDocument();
    mocks.save.mockImplementationOnce(async () => ({ ...profile(), name: 'Local', id: '2' }));
    await user.click(form().getByRole('button', { name: common.common.save }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    expect(mocks.save.mock.calls[0][0]).toBeNull();
    expect(mocks.save.mock.calls[0][1]).toMatchObject({
      name: 'Local',
      expected_revision: '0',
      settings: { timeout_seconds: 93 },
    });
    expect(mocks.save.mock.calls[0][1]).not.toHaveProperty('api_key');
  });

  it('retains edits during a temporary source list failure and drops them when access ends', async () => {
    const { user, queryClient } = await mount();
    await user.click(screen.getByRole('button', { name: common.common.edit }));
    const input = screen.getByLabelText(text.name);
    await user.clear(input);
    await user.type(input, 'Local');
    const refresh = async () => {
      await act(async () => {
        await queryClient.refetchQueries({
          queryKey: ['admin', 'ai', 'synthetic', 'drivers'],
          exact: true,
        });
      });
    };
    mocks.drivers.mockRejectedValueOnce(new ApiError('service_unavailable', 'Try later', 503));
    await refresh();
    await waitFor(() => expect(input).toBeDisabled());
    expect(input).toBeInTheDocument();
    expect(input).toHaveValue('Local');
    await refresh();
    await waitFor(() => expect(input).toBeEnabled());
    expect(screen.getByLabelText(text.name)).toHaveValue('Local');
    mocks.drivers.mockRejectedValueOnce(new ApiError('forbidden', 'Unavailable', 403));
    await refresh();
    await waitFor(() => expect(input).not.toBeInTheDocument());
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('shows possible unknown creations without repeating POST or claiming ownership', async () => {
    mocks.save.mockImplementation(async (_id, input) => {
      config = {
        ...config,
        profiles: [
          ...config.profiles,
          {
            ...profile(),
            id: '3',
            name: input.name,
            settings: { ...profile().settings, provider: input.settings.provider },
          },
        ],
      };
      throw new ApiError('network_error', 'Response lost', 0);
    });
    const view = await mount();
    await view.user.click(screen.getByRole('button', { name: text.addSource }));
    const editor = screen.getByRole('form', { name: text.editSource });
    await view.user.clear(within(editor).getByLabelText(text.name));
    await view.user.type(within(editor).getByLabelText(text.name), 'Candidate');
    await view.user.selectOptions(within(editor).getByLabelText(text.provider), 'chatgpt');
    await view.user.click(within(editor).getByRole('button', { name: common.common.save }));
    await screen.findByText(text.writeUncertain);
    expect(screen.getByText(text.creationCandidates)).toBeInTheDocument();
    await view.user.click(within(editor).getByRole('button', { name: text.checkStatus }));
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(within(editor).getByRole('button', { name: common.common.save })).toBeDisabled();
    expect(within(editor).getByLabelText(text.name)).toHaveValue('Candidate');
    await view.user.click(within(editor).getByRole('button', { name: /Candidate.*3/ }));
    expect(await screen.findByText(text.uncheckedSource)).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: text.continueEditing }));
    expect(within(editor).getByLabelText(text.name)).toHaveValue('Candidate');
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
  it('does not let the earlier binding read undo another saved selection', async () => {
    const { user, queryClient } = await mount();
    const input = (name: string) => screen.getByRole('combobox', { name });
    const first = input(text.scopes.admin_chat);
    const second = input(text.scopes.auto_review);
    const submit = async (field: HTMLElement) => {
      await user.selectOptions(field, '1');
      await user.click(
        within(field.closest('form')!).getByRole('button', { name: common.common.save }),
      );
    };
    const key = ['admin', 'ai', 'synthetic', 'drivers'];
    let finish!: () => void;
    const older = new Promise<void>((resolve) => {
      finish = resolve;
    });
    mocks.drivers.mockImplementationOnce(async () => {
      const copy = config;
      await older;
      return copy;
    });
    mocks.binding.mockImplementation(async (edit) => {
      const row = {
        scope: edit.scope,
        actor_id: edit.actor_id,
        driver_id: edit.driver_id,
        revision: '1',
      };
      config = { ...config, bindings: [...config.bindings, row] };
      return row;
    });
    await submit(first);
    await waitFor(() => expect(mocks.drivers).toHaveBeenCalledTimes(2));
    await submit(second);
    await waitFor(() =>
      expect(queryClient.getQueryData<DriverConfiguration>(key)?.bindings).toHaveLength(2),
    );
    await act(async () => finish());
    await waitFor(() => expect(first).toBeEnabled());
    expect(config.bindings).toHaveLength(2);
    expect(second).toHaveValue('1');
    expect(first).toHaveValue('1');
    expect(queryClient.getQueryData<DriverConfiguration>(key)?.bindings).toEqual(config.bindings);
    expect(mocks.binding).toHaveBeenCalledTimes(2);
  });

  it.each(['snapshot', 'timeout'])(
    'keeps a saved assignment when a late background read returns a %s',
    async (result) => {
      const { user, queryClient } = await mount();
      const key = ['admin', 'ai', 'synthetic', 'drivers'];
      let release!: () => void;
      const older = new Promise<void>((done) => {
        release = done;
      });
      mocks.drivers.mockImplementationOnce(async () => {
        const previous = config;
        await older;
        if (result === 'timeout') throw new ApiError('service_unavailable', 'Old refresh', 503);
        return previous;
      });
      const background = queryClient.refetchQueries({ queryKey: key, exact: true });
      await waitFor(() => expect(mocks.drivers).toHaveBeenCalledTimes(2));
      const editor = screen.getByRole('combobox', { name: text.scopes.admin_chat });
      await user.selectOptions(editor, '1');
      await user.click(
        within(editor.closest('form')!).getByRole('button', { name: common.common.save }),
      );
      await waitFor(() =>
        expect(queryClient.getQueryData<DriverConfiguration>(key)?.bindings).toHaveLength(1),
      );
      await act(async () => {
        release();
        await background;
      });
      expect(editor).toHaveValue('1');
      expect(editor).toBeEnabled();
      expect(queryClient.getQueryData<DriverConfiguration>(key)).toEqual(config);
      expect(queryClient.getQueryState(key)?.error).toBeNull();
      expect(mocks.binding).toHaveBeenCalledTimes(1);
      expect(mocks.drivers).toHaveBeenCalledTimes(3);
    },
  );

  it('rechecks the assigned source even when the binding revision was reused', async () => {
    const first = profile();
    const second = { ...first, id: '2', settings: { ...first.settings, driver_id: '2' } };
    const row = { scope: 'admin_chat' as const, actor_id: '0', driver_id: '1', revision: '1' };
    config = { profiles: [config.profiles[0], first, second], bindings: [row] };
    const view = await renderWithProviders(<DriverPanel account="synthetic" active />, {
      station: 'admin',
      role: 'admin',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'synthetic' } });
    const selected = await screen.findByRole('combobox', { name: text.scopes.admin_chat });
    const form = within(selected.closest('form')!);
    await view.user.selectOptions(selected, '');
    config = { ...config, bindings: [{ ...row, driver_id: '2' }] };
    await act(async () => {
      view.queryClient.setQueryData(['admin', 'ai', 'synthetic', 'drivers'], config);
    });
    const keep = await form.findByRole('button', { name: common.common.keyLimits.keepMine });
    expect(form.getByRole('button', { name: common.common.save })).toBeDisabled();
    expect(selected).toHaveValue('');
    expect(within(selected).getByRole('option', { name: '#1 · Source one' })).toBeInTheDocument();
    expect(within(selected).getByRole('option', { name: '#2 · Source one' })).toBeInTheDocument();
    await view.user.click(keep);
    expect(mocks.binding).not.toHaveBeenCalled();
    await view.user.click(form.getByRole('button', { name: common.common.save }));
    await waitFor(() =>
      expect(mocks.binding).toHaveBeenCalledWith(
        {
          scope: row.scope,
          actor_id: row.actor_id,
          driver_id: null,
          expected_revision: '1',
          expected_driver_id: '2',
        },
        expect.anything(),
      ),
    );
  });

  it.each(['deleted', 'codex'])(
    'keeps a %s selection visible until a valid source is chosen',
    async (reason) => {
      const { user, queryClient } = await mount();
      const input = screen.getByRole('combobox', { name: text.scopes.auto_review });
      const save = within(input.closest('form')!).getByRole('button', { name: common.common.save });
      await user.selectOptions(input, '1');
      const invalid = profile();
      invalid.settings.provider = 'codex';
      config = {
        ...config,
        profiles: reason === 'codex' ? [config.profiles[0], invalid] : [config.profiles[0]],
      };
      await act(async () => {
        queryClient.setQueryData(['admin', 'ai', 'synthetic', 'drivers'], config);
      });
      await waitFor(() => expect(save).toBeDisabled());
      expect(input).toHaveValue('1');
      expect(within(input).getByRole('option', { name: /#1/ })).toBeDisabled();
      await user.click(save);
      expect(mocks.binding).not.toHaveBeenCalled();
      await user.selectOptions(input, '0');
      expect(save).toBeEnabled();
      await user.click(save);
      await waitFor(() =>
        expect(mocks.binding).toHaveBeenCalledWith(
          { scope: 'auto_review', actor_id: '0', driver_id: '0', expected_revision: '0' },
          expect.anything(),
        ),
      );
    },
  );

  it('removes a confirmed deletion even when reading the list fails afterwards', async () => {
    const { user, queryClient } = await mount();
    const key = ['admin', 'ai', 'synthetic', 'drivers'];
    const original = config.profiles[1];
    mocks.remove.mockImplementationOnce(async () => {
      config = { ...config, profiles: config.profiles.filter((row) => row.id !== original.id) };
    });
    await user.click(screen.getByRole('button', { name: common.common.edit }));
    const editor = screen.getByRole('form', { name: text.editSource });
    const name = common.common.connections.delete;
    await user.click(within(editor).getByRole('button', { name }));
    mocks.drivers.mockRejectedValue(
      new ApiError('service_unavailable', 'Cannot read the latest list', 503),
    );
    await user.click(within(editor).getAllByRole('button', { name })[1]);
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.drivers.mock.calls.length).toBeGreaterThan(1));
    const retry = await screen.findByRole('button', { name: text.reloadList });
    expect(screen.queryByText(text.writeUncertain)).not.toBeInTheDocument();
    expect(mocks.drivers).toHaveBeenCalledTimes(2);
    expect(
      screen.getByText(text.sourceRemoved.replace('{{name}}', '#1 · Source one')),
    ).toBeVisible();
    await waitFor(() => expect(editor).not.toBeInTheDocument());
    expect(queryClient.getQueryData<DriverConfiguration>(key)?.profiles).toEqual(config.profiles);
    mocks.drivers.mockResolvedValue(config);
    await user.click(retry);
    await waitFor(() => expect(retry).not.toBeInTheDocument());
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    expect(mocks.drivers).toHaveBeenCalledTimes(3);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'checks an uncertain removal without repeating it (applied %s)',
    async (applied) => {
      const { user, queryClient } = await mount();
      mocks.remove.mockImplementationOnce(async () => {
        if (applied) config = { ...config, profiles: [config.profiles[0]] };
        throw new ApiError('network_error', 'Lost response', 0);
      });
      await user.click(screen.getByRole('button', { name: common.common.edit }));
      const editor = screen.getByRole('form', { name: text.editSource });
      const form = within(editor);
      const name = common.common.connections.delete;
      await user.click(form.getByRole('button', { name }));
      mocks.drivers.mockRejectedValueOnce(
        new ApiError('service_unavailable', 'Cannot check yet', 503),
      );
      await user.click(form.getAllByRole('button', { name })[1]);
      await form.findByText(text.writeUncertain);
      const retry = await form.findByRole('button', { name: text.checkStatus });
      expect(
        screen.queryByText(text.sourceRemoved.replace('{{name}}', '#1 · Source one')),
      ).not.toBeInTheDocument();
      expect(form.getByRole('button', { name })).toBeDisabled();
      await user.click(retry);
      if (applied) await waitFor(() => expect(editor).not.toBeInTheDocument());
      else {
        await form.findByText(text.currentRevision.replace('{{revision}}', '2'));
        expect(form.getByRole('button', { name })).toBeDisabled();
        expect(form.getByLabelText(text.name)).toHaveValue('Source one');
      }
      expect(mocks.remove).toHaveBeenCalledTimes(1);
      expect(mocks.drivers).toHaveBeenCalledTimes(3);
      expect(queryClient.getQueryData(['admin', 'ai', 'synthetic', 'drivers'])).toEqual(config);
      expect(mocks.save).not.toHaveBeenCalled();
    },
  );

  it('withdraws a delete confirmation when a source is assigned in another panel', async () => {
    const { user, queryClient } = await mount();
    await user.click(screen.getByRole('button', { name: common.common.edit }));
    const editor = within(screen.getByRole('form', { name: text.editSource }));
    const name = common.common.connections.delete;
    await user.click(editor.getByRole('button', { name }));
    expect(editor.getAllByRole('button', { name })).toHaveLength(2);
    config = {
      ...config,
      bindings: [{ scope: 'admin_chat', actor_id: '0', driver_id: '1', revision: '1' }],
    };
    await act(async () => {
      queryClient.setQueryData(['admin', 'ai', 'synthetic', 'drivers'], config);
    });
    await waitFor(() => expect(editor.getAllByRole('button', { name })).toHaveLength(1));
    expect(editor.getByRole('button', { name })).toBeDisabled();
    config = { ...config, bindings: [] };
    await act(async () => {
      queryClient.setQueryData(['admin', 'ai', 'synthetic', 'drivers'], config);
    });
    await waitFor(() => expect(editor.getByRole('button', { name })).toBeEnabled());
    expect(editor.getAllByRole('button', { name })).toHaveLength(1);
  });

  it('keeps separate source drafts for stewards who have the same name', async () => {
    mocks.owners.mockResolvedValue({
      items: [
        { id: '7', role: 'level5', label: 'Same' },
        { id: '9', role: 'level6', label: 'Same' },
      ],
      total: '2',
      page: 1,
      page_size: 10,
      current_owner_id: '8',
    });
    const view = await mount();
    await view.user.click(screen.getByText(text.individual));
    const picker = await screen.findByRole('combobox', { name: text.steward });
    const field = (id: string) =>
      screen.getByLabelText(text.forSteward.replace('{{name}}', '#' + id + ' · Same'));
    await view.user.selectOptions(picker, '7');
    await view.user.selectOptions(field('7'), '1');
    await view.user.selectOptions(picker, '9');
    expect(field('9')).toHaveValue('');
    await view.user.selectOptions(field('9'), '0');
    await view.user.selectOptions(picker, '7');
    expect(field('7')).toHaveValue('1');
    await view.user.selectOptions(picker, '9');
    expect(field('9')).toHaveValue('0');
    expect(mocks.binding).not.toHaveBeenCalled();
  });

  it('keeps the selected steward on a page turn without offering old search matches', async () => {
    const first = Array.from({ length: 10 }, (_, i) => ({
      id: String(i + 10),
      role: 'level5',
      label: 'Name ' + i,
    }));
    const last = { id: '21', role: 'level6', label: 'Current operator' };
    let resolve: () => void;
    const wait = new Promise<void>((done) => {
      resolve = done;
    });
    mocks.owners.mockImplementation(async (_scope, query, page, size) => {
      if (query) await wait;
      return {
        items: query ? [] : page === '2' ? [last] : first,
        total: query ? '0' : '11',
        current_owner_id: '8',
        page: Number(page),
        page_size: size,
      };
    });
    const { user } = await mount();
    expect(mocks.owners).not.toHaveBeenCalled();
    await user.click(screen.getByText(text.individual));
    const picker = await screen.findByRole('combobox', { name: text.steward });
    await screen.findByRole('option', { name: '#10 · Name 0' });
    expect(mocks.owners).toHaveBeenCalledWith('stewards', '', '1', 10, expect.anything());
    await user.selectOptions(picker, '10');
    const list = screen.getByRole('group', { name: common.common.agent.operatorResults });
    await user.click(within(list).getByRole('button', { name: common.common.next }));
    await screen.findByRole('option', { name: '#21 · Current operator' });
    expect(list).toHaveFocus();
    expect(picker).toHaveDisplayValue('Selected · #10 · Name 0');
    const search = screen.getByRole('searchbox', { name: text.stewardSearch });
    await user.type(search, 'M');
    expect(mocks.owners).toHaveBeenLastCalledWith('stewards', 'M', '1', 10, expect.anything());
    expect(
      within(picker).queryByRole('option', { name: /Current operator/ }),
    ).not.toBeInTheDocument();
    expect(picker).toHaveDisplayValue('Selected · #10 · Name 0');
    await act(async () => resolve());
    await screen.findByText(common.common.agent.noOperatorMatches);
    await user.click(screen.getByRole('button', { name: common.common.resetFilter }));
    await screen.findByRole('option', { name: '#11 · Name 1' });
    expect(picker).toHaveDisplayValue('#10 · Name 0');
    expect(mocks.binding).not.toHaveBeenCalled();
  });

  it('allows a previous override to be removed even without a current candidate', async () => {
    mocks.owners.mockResolvedValue({
      items: [],
      total: '0',
      page: 1,
      page_size: 10,
      current_owner_id: '8',
    });
    config.bindings = [{ scope: 'steward_chat', actor_id: '33', driver_id: '1', revision: '4' }];
    const { user } = await mount();
    await user.click(screen.getByText(text.individual));
    await screen.findByText(text.noStewards);
    await user.click(screen.getByRole('button', { name: '#33' }));
    const selection = screen.getByLabelText(text.forSteward.replace('{{name}}', '#33'));
    expect(selection).toHaveFocus();
    await user.selectOptions(selection, '');
    const form = within(selection.closest('form')!);
    mocks.drivers.mockRejectedValueOnce(new ApiError('service_unavailable', 'Try later', 503));
    await user.click(form.getByRole('button', { name: common.common.save }));
    const retry = await form.findByRole('button', { name: text.reloadList });
    await user.click(retry);
    await waitFor(() => expect(retry).not.toBeInTheDocument());
    expect(form.queryByText(text.compareBinding)).not.toBeInTheDocument();
    expect(mocks.binding).toHaveBeenCalledTimes(1);
    expect(mocks.binding).toHaveBeenCalledWith(
      {
        scope: 'steward_chat',
        actor_id: '33',
        driver_id: null,
        expected_revision: '4',
        expected_driver_id: '1',
      },
      expect.anything(),
    );
    expect(selection).toHaveValue('');
    expect(screen.queryByRole('button', { name: '#33' })).not.toBeInTheDocument();
  });

  it('selects a steward by name and restores inherited source with null', async () => {
    const view = await mount();
    await view.user.click(screen.getByText(text.individual));
    const picker = await screen.findByRole('combobox', { name: text.steward });
    expect(
      within(picker).queryByRole('option', { name: /Synthetic admin/ }),
    ).not.toBeInTheDocument();
    await view.user.selectOptions(picker, '7');
    const selection = screen.getByLabelText(
      text.forSteward.replace('{{name}}', '#7 · Synthetic steward'),
    );
    const form = selection.closest('form')!;
    await view.user.selectOptions(selection, '1');
    await view.user.click(within(form).getByRole('button', { name: common.common.save }));
    await waitFor(() =>
      expect(mocks.binding).toHaveBeenCalledWith(
        { scope: 'steward_chat', actor_id: '7', driver_id: '1', expected_revision: '0' },
        expect.anything(),
      ),
    );
    await view.user.selectOptions(selection, '');
    await view.user.click(within(form).getByRole('button', { name: common.common.save }));
    await waitFor(() =>
      expect(mocks.binding).toHaveBeenLastCalledWith(
        {
          scope: 'steward_chat',
          actor_id: '7',
          driver_id: null,
          expected_revision: '1',
          expected_driver_id: '1',
        },
        expect.anything(),
      ),
    );
  });
});
describe('ChatGPT connection transfer', () => {
  it('distinguishes official account quota from retained local request usage', async () => {
    mocks.status.mockResolvedValue({
      ...connected,
      updated_at: Date.parse('2026-10-27T12:30:00Z'),
      expires_at: Date.parse('2026-10-27T13:45:00Z') / 1000,
      official_usage: {
        availability: 'unavailable',
        reason: 'not_exposed_by_public_api',
        usage_url: 'https://chatgpt.com/settings/usage',
      },
      local_usage: {
        scope: 'retained_completed_chatgpt_requests',
        window_start: Date.parse('2026-10-26T15:00:00Z'),
        window_end: Date.parse('2026-10-27T15:00:00Z'),
        requests: '2',
        input_tokens: '9007199254740993',
        cached_input_tokens: '0',
        cache_write_input_tokens: '0',
        output_tokens: '3',
        reasoning_tokens: '0',
        unknown_count: '1',
      },
      last_limit_error: {
        code: 'subscription_sharing_usage_limit_exceeded',
        occurred_at: Date.parse('2026-10-27T14:10:00Z'),
      },
    });
    await mount(true);
    expect(screen.getByText(text.officialUnavailable)).toBeInTheDocument();
    expect(screen.getByText(text.localUsageHelp)).toBeInTheDocument();
    expect(screen.getByText('9007199254740993')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: text.openOfficialUsage })).toHaveAttribute(
      'href',
      'https://chatgpt.com/settings/usage',
    );
    expect(screen.getByText(text.lastLimit)).toBeInTheDocument();
    for (const date of [
      '10/27/2026, 12:30 PM',
      '10/27/2026, 01:45 PM',
      '10/26/2026, 03:00 PM',
      '10/27/2026, 03:00 PM',
      '10/27/2026, 02:10 PM',
    ]) {
      expect(screen.getByText(date)).toBeInTheDocument();
    }
    expect(screen.queryByText(/1970/)).not.toBeInTheDocument();
  });
  it('allows another account after logout while keeping the first login on the same-account default', async () => {
    mocks.status.mockResolvedValue({
      ...connected,
      connected: false,
      revision: '3',
      needs_login: true,
    });
    mocks.target.mockResolvedValue({
      version: 1,
      host_id: 'synthetic-host',
      revision: '3',
      public_key: 'public',
      new_account: true,
    });
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = vi.fn(() => 'blob:synthetic-target');
        static revokeObjectURL = vi.fn();
      },
    );
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const view = await mount(true);
    await view.user.click(screen.getByRole('button', { name: text.signIn }));
    const choice = screen.getByLabelText(text.loginAccount);
    expect(choice).toHaveValue('same');
    await view.user.selectOptions(choice, 'new');
    await view.user.click(screen.getByRole('button', { name: text.downloadTarget }));
    await waitFor(() => expect(mocks.target).toHaveBeenCalledWith(true, expect.anything()));
  });
  it('imports account-switch JSON unchanged and clears the file without caching it', async () => {
    mocks.import.mockResolvedValue({ ...connected, revision: '3' });
    const view = await mount(true);
    await view.user.click(screen.getByRole('button', { name: text.signIn }));
    const envelope = {
      version: 1,
      revision: '2',
      host_id: 'synthetic-host',
      ciphertext: 'synthetic-encrypted-transfer',
      ephemeral_key: 'ephemeral',
      nonce: 'nonce',
      new_account: true,
    };
    const upload = new File([JSON.stringify(envelope)], 'connection.json', {
      type: 'application/json',
    });
    Object.defineProperty(upload, 'text', { value: async () => JSON.stringify(envelope) });
    const input = screen.getByLabelText(text.connectionFile);
    await view.user.upload(input, upload);
    await view.user.click(screen.getByRole('button', { name: text.importConnection }));
    await waitFor(() => expect(mocks.import).toHaveBeenCalledWith(envelope, expect.anything()));
    await waitFor(() => expect((input as HTMLInputElement).files).toHaveLength(0));
    expect(
      JSON.stringify(
        view.queryClient
          .getQueryCache()
          .getAll()
          .map((item) => item.state.data),
      ),
    ).not.toContain('synthetic-encrypted-transfer');
    expect(
      JSON.stringify(
        view.queryClient
          .getMutationCache()
          .getAll()
          .map((item) => item.state.variables),
      ),
    ).not.toContain('synthetic-encrypted-transfer');
  });
  it('checks an unknown import without submitting the file twice', async () => {
    mocks.import.mockRejectedValue(new ApiError('network_error', 'Response lost', 0));
    const view = await mount(true);
    await view.user.click(screen.getByRole('button', { name: text.signIn }));
    const upload = new File(['{}'], 'connection.json', { type: 'application/json' });
    Object.defineProperty(upload, 'text', { value: async () => '{"ciphertext":"encrypted"}' });
    await view.user.upload(screen.getByLabelText(text.connectionFile), upload);
    await view.user.click(screen.getByRole('button', { name: text.importConnection }));
    await screen.findByText(text.connectionUncertain);
    await view.user.click(screen.getByRole('button', { name: text.checkStatus }));
    expect(mocks.import).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: text.importConnection })).toBeDisabled();
  });
  it('ignores a late import response after the station account changes', async () => {
    let resolve!: (value: typeof connected) => void;
    mocks.import.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const view = await mount(true);
    await view.user.click(screen.getByRole('button', { name: text.signIn }));
    const upload = new File(['{}'], 'connection.json', { type: 'application/json' });
    Object.defineProperty(upload, 'text', { value: async () => '{"ciphertext":"encrypted"}' });
    await view.user.upload(screen.getByLabelText(text.connectionFile), upload);
    await view.user.click(screen.getByRole('button', { name: text.importConnection }));
    await waitFor(() => expect(mocks.import).toHaveBeenCalledTimes(1));
    act(() =>
      view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'another' } }),
    );
    await act(async () => resolve({ ...connected, account_label: 'Late account' }));
    expect(view.queryClient.getQueryData(['admin', 'ai', 'synthetic', 'chatgpt'])).toMatchObject({
      account_label: 'Synthetic account',
    });
    expect(screen.queryByText('Late account', { exact: false })).not.toBeInTheDocument();
  });
});

it('keeps a pasted source key when local JSON validation fails and drops it when leaving the editor', async () => {
  const { user } = await mount();
  await user.click(screen.getByRole('button', { name: common.common.edit }));
  const editor = screen.getByRole('form', { name: text.editSource });
  const secret = within(editor).getByLabelText(common.common.connections.secret);
  await user.type(secret, 'local-only-secret');
  await user.click(within(editor).getByText(common.common.agent.advanced, { selector: 'strong' }));
  const extra = within(editor).getByLabelText(common.common.agent.extraParameters);
  await user.clear(extra);
  await user.type(extra, 'broken');
  await user.click(within(editor).getByRole('button', { name: common.common.save }));
  expect(await within(editor).findByRole('alert')).toBeVisible();
  expect(secret).toHaveValue('local-only-secret');
  expect(mocks.save).not.toHaveBeenCalled();
  await user.click(within(editor).getByRole('button', { name: common.common.close }));
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).not.toHaveTextContent('local-only-secret');
  await user.click(within(dialog).getByRole('button', { name: text.discardClose }));
  await user.click(screen.getByRole('button', { name: common.common.edit }));
  expect(screen.getByLabelText(common.common.connections.secret)).toHaveValue('');
});
it('preserves a locally edited binding on a newer revision, then saves against the confirmed revision', async () => {
  const { user, queryClient } = await mount();
  const binding = screen.getByRole('combobox', { name: text.scopes.admin_chat });
  await user.selectOptions(binding, '1');
  const form = binding.closest('form')!;
  config = {
    ...config,
    bindings: [{ scope: 'admin_chat', actor_id: '0', driver_id: '0', revision: '2' }],
  };
  await act(async () => {
    queryClient.setQueryData(['admin', 'ai', 'synthetic', 'drivers'], config);
  });
  expect(binding).toHaveValue('1');
  const keep = await within(form).findByRole('button', { name: common.common.keyLimits.keepMine });
  expect(within(form).getByRole('button', { name: common.common.save })).toBeDisabled();
  await user.click(keep);
  await user.click(within(form).getByRole('button', { name: common.common.save }));
  await waitFor(() =>
    expect(mocks.binding).toHaveBeenCalledWith(
      expect.objectContaining({ driver_id: '1', expected_revision: '2', expected_driver_id: '0' }),
      expect.any(AbortSignal),
    ),
  );
});
it('confirms the ChatGPT account before disconnection and offers copyable commands for both helper builds', async () => {
  mocks.logout.mockImplementation(async () => ({
    connected: false,
    revision: '3',
    remote_revocation_confirmed: true,
  }));
  const { user } = await mount(true);
  const disconnect = screen.getByRole('button', { name: text.disconnect });
  await user.click(disconnect);
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Synthetic account');
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: common.common.cancel }),
  );
  expect(mocks.logout).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: text.signIn }));
  expect(screen.getByRole('button', { name: 'Copy Windows' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Copy macOS / Linux' })).toBeVisible();
  await user.click(disconnect);
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: text.disconnect }),
  );
  await waitFor(() => expect(mocks.logout).toHaveBeenCalledWith('2', expect.any(AbortSignal)));
});
