import { act, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { ApiError } from '@shared/query/http';
import common from '@shared/i18n/common/en.json';
import type { AgentSettings, DriverSettings } from './api';
import { AdminSettings } from './AdminSettings';
vi.mock('./DriverPanel', () => ({ DriverPanel: () => null }));
const mocks = vi.hoisted(() => ({
  driver: vi.fn(),
  settings: vi.fn(),
  putDriver: vi.fn(),
  putSettings: vi.fn(),
  models: vi.fn(),
}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  getDriver: mocks.driver,
  getSettings: mocks.settings,
  putDriver: mocks.putDriver,
  putSettings: mocks.putSettings,
  discoverModels: mocks.models,
}));
const driver: DriverSettings = {
  revision: '0',
  base_url: '',
  has_key: false,
  model: '',
  context_window: 32768,
  max_output_tokens: 4096,
  extra_parameters: {},
  concurrency: 1,
  timeout_seconds: 600,
  output_token_parameter: 'max_tokens',
};
const settings: AgentSettings = {
  chat_enabled: false,
  revision: '0',
  mode: 'off',
  auto_template: [
    { role: 'system', content: 'First {{memory}}' },
    { role: 'user', content: 'Second {{intelligence}}' },
  ],
  chat_template: [
    { role: 'system', content: '{{memory}}' },
    { role: 'user', content: '{{conversation}}' },
  ],
  auto_prefill: '',
  chat_prefill: '',
  tools: {
    donations: true,
    donation_models: true,
    review_history: true,
    charity_models: true,
    charity_binding_presets: true,
    users: true,
    site_status: true,
    web_search: true,
    propose_operations: true,
    edit_memory: true,
    management_history: true,
    management_catalog: true,
    management_read: true,
    refresh_models: false,
    propose_management_operation: true,
  },
  tool_descriptions: {
    donations: 'Read current donation details before proposing a review.',
    edit_memory: 'Read the current revision before proposing a memory change.',
  },
  search_url: '',
  search_has_key: false,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.driver.mockResolvedValue(driver);
  mocks.settings.mockResolvedValue(settings);
  mocks.models.mockResolvedValue(['synthetic-model']);
  mocks.putSettings.mockImplementation(async (input) => ({ ...settings, ...input, revision: '1' }));
});
async function mount(section: 'legacy' | 'conversation' | 'tools' = 'conversation') {
  const view = await renderWithProviders(<AdminSettings account="synthetic" active />, {
    station: 'admin',
    role: 'admin',
  });
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'synthetic' } });
  if (section === 'legacy')
    await view.user.click(
      screen.getByText(common.common.agent.drivers.defaultDriver, { selector: 'strong' }),
    );
  else
    await view.user.click(
      screen.getByRole('tab', {
        name:
          section === 'tools' ? common.common.agent.toolsTitle : common.common.agent.chatAndReview,
      }),
    );
  return view;
}
describe('Agent administrator settings', () => {
  it('saves default-source reasoning effort without editing its advanced JSON', async () => {
    mocks.driver.mockResolvedValue({
      ...driver,
      extra_parameters: { reasoning_effort: 'low', seed: 7 },
    });
    mocks.putDriver.mockImplementation(async (input) => ({ ...driver, ...input, revision: '1' }));
    const view = await mount('legacy');
    const effort = await screen.findByRole('combobox', {
      name: common.common.agent.reasoningEffort.label,
    });
    expect(effort).toHaveValue('low');
    await view.user.selectOptions(effort, 'high');
    await view.user.click(
      within(effort.closest('form')!).getByRole('button', { name: common.common.save }),
    );
    await waitFor(() => expect(mocks.putDriver).toHaveBeenCalledOnce());
    expect(mocks.putDriver.mock.calls[0]?.[0].extra_parameters).toEqual({
      reasoning_effort: 'high',
      seed: 7,
    });
    expect(effort).toHaveValue('high');
  });

  it.each(['legacy', 'conversation', 'tools'] as const)(
    'retains the %s draft across a temporary refresh failure',
    async (section) => {
      const { user, queryClient } = await mount(section);
      const settingsView = section !== 'legacy';
      const input =
        section === 'legacy'
          ? await screen.findByLabelText(common.common.agent.maxOutput)
          : section === 'conversation'
            ? await screen.findByRole('combobox', { name: common.common.agent.autoMode })
            : await screen.findByRole('switch', { name: common.common.agent.tools.donations });
      if (section === 'legacy') {
        await user.clear(input);
        await user.type(input, '777');
      } else if (section === 'conversation') await user.selectOptions(input, 'preview');
      else await user.click(input.closest('label')!);
      const refresh = async () => {
        await act(async () => {
          await queryClient.refetchQueries({
            queryKey: ['admin', 'ai', 'synthetic', settingsView ? 'settings' : 'driver'],
            exact: true,
          });
        });
      };
      const get = settingsView ? mocks.settings : mocks.driver;
      get.mockRejectedValueOnce(new ApiError('service_unavailable', 'Temporary failure', 503));
      await refresh();
      await waitFor(() => expect(input).toBeDisabled());
      expect(input).toBeInTheDocument();
      expect(screen.getByRole('button', { name: common.common.save })).toBeDisabled();
      await refresh();
      await waitFor(() => expect(input).toBeEnabled());
      if (section === 'tools') expect(input).not.toBeChecked();
      else expect(input).toHaveValue(section === 'legacy' ? '777' : 'preview');
      expect(screen.getByRole('button', { name: common.common.save })).toBeEnabled();
      get.mockRejectedValueOnce(new ApiError('forbidden', 'No longer available', 403));
      await refresh();
      await waitFor(() => expect(input).not.toBeInTheDocument());
      expect(mocks.putDriver).not.toHaveBeenCalled();
      expect(mocks.putSettings).not.toHaveBeenCalled();
    },
  );

  it('checks the default model and URL by byte count without cutting off a paste', async () => {
    const saved = { ...driver, base_url: 'https://source.test/v1', has_key: true, model: 'a' };
    mocks.driver.mockResolvedValue(saved);
    const { user } = await mount('legacy');
    const url = await screen.findByLabelText(common.common.connections.entryURL);
    const model = screen.getByRole('combobox', { name: common.common.connections.model });
    const save = screen.getByRole('button', { name: common.common.save });
    const exact = '海'.repeat(170) + 'ok';
    await user.clear(model);
    await user.paste(exact + 'x');
    expect(model).toHaveValue(exact + 'x');
    expect(model).toHaveAttribute('aria-invalid', 'true');
    expect(save).toBeDisabled();
    expect(
      screen.getByRole('button', { name: common.common.agent.saveAndDiscover }),
    ).toBeDisabled();
    await user.clear(model);
    await user.paste(' ' + exact + ' ');
    expect(save).toBeEnabled();
    await user.clear(url);
    await user.paste(saved.base_url.padEnd(4097, 'a'));
    expect(url).toHaveAttribute('aria-invalid', 'true');
    expect(save).toBeDisabled();
    expect(mocks.putDriver).not.toHaveBeenCalled();
    await user.clear(url);
    await user.paste(saved.base_url.padEnd(4096, 'a'));
    expect(save).toBeEnabled();
  });

  it('merges the latest output limit before saving a timeout and fetching models', async () => {
    const saved = { ...driver, base_url: 'https://source.test/v1', has_key: true };
    mocks.driver.mockResolvedValue(saved);
    mocks.putDriver.mockImplementation(async (input) => ({ ...saved, ...input, revision: '2' }));
    const { user } = await mount('legacy');
    const a = common.common.agent;
    const limit = await screen.findByLabelText(a.maxOutput);
    await user.click(screen.getByText(a.advanced, { selector: 'strong' }));
    const timeout = screen.getByLabelText(a.timeout);
    await user.clear(timeout);
    await user.type(timeout, '77');
    mocks.driver.mockResolvedValue({ ...saved, revision: '1', max_output_tokens: 512 });
    await user.click(screen.getByRole('button', { name: a.loadCurrent }));
    await waitFor(() => expect(limit).toHaveValue('512'));
    expect(timeout).toHaveValue('77');
    await user.click(screen.getByRole('button', { name: a.saveAndDiscover }));
    await waitFor(() => expect(mocks.models).toHaveBeenCalledOnce());
    expect(mocks.putDriver.mock.calls[0][0]).toMatchObject({
      expected_revision: '1',
      max_output_tokens: 512,
      timeout_seconds: 77,
    });
  });

  it('blocks both save paths until a disputed default output limit has been reviewed', async () => {
    const saved = { ...driver, base_url: 'https://source.test/v1', has_key: true };
    mocks.driver.mockResolvedValue(saved);
    const { user } = await mount('legacy');
    const a = common.common.agent;
    const limit = await screen.findByLabelText(a.maxOutput);
    await user.clear(limit);
    await user.type(limit, '777');
    mocks.driver.mockResolvedValue({ ...saved, revision: '1', max_output_tokens: 512 });
    const reload = screen.getByRole('button', { name: a.loadCurrent });
    await user.click(reload);
    const pick = () => screen.findByRole('button', { name: common.common.keyLimits.useSaved });
    await pick();
    await user.click(reload);
    expect(screen.getByRole('button', { name: common.common.save })).toBeDisabled();
    expect(screen.getByRole('button', { name: a.saveAndDiscover })).toBeDisabled();
    await user.click(limit);
    await user.keyboard('{Enter}');
    expect(mocks.putDriver).not.toHaveBeenCalled();
    expect(mocks.models).not.toHaveBeenCalled();
    await user.click(await pick());
    expect(limit).toHaveValue('512');
    expect(screen.getByRole('button', { name: common.common.save })).toBeDisabled();
    expect(screen.getByRole('button', { name: a.discoverModels })).toBeEnabled();
  });

  it('distinguishes an unfinished temperature from an empty option on save and model discovery', async () => {
    const saved = {
      ...driver,
      has_key: true,
      base_url: 'https://source.test/v1',
      temperature: 0.3,
    };
    mocks.driver.mockResolvedValue(saved);
    mocks.putDriver.mockImplementation(async (input) => ({ ...saved, ...input, revision: '1' }));
    const { user } = await mount('legacy');
    await screen.findByLabelText(common.common.connections.entryURL);
    const section = screen.getByText(common.common.agent.advanced, { selector: 'strong' });
    await user.click(section);
    const temp = screen.getByLabelText(common.common.agent.temperature);
    await user.clear(temp);
    await user.type(temp, '1e');
    expect(temp).toHaveValue('1e');
    expect(temp).toHaveAttribute('aria-invalid', 'true');
    await user.click(section);
    expect(
      screen.getByRole('button', { name: common.common.agent.saveAndDiscover }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: common.common.save })).toBeDisabled();
    expect(mocks.putDriver).not.toHaveBeenCalled();
    await user.click(section);
    await user.clear(temp);
    await user.click(screen.getByRole('button', { name: common.common.agent.saveAndDiscover }));
    await waitFor(() => expect(mocks.models).toHaveBeenCalledOnce());
    expect(mocks.putDriver.mock.calls[0]?.[0].temperature).toBeUndefined();
  });

  it('saves endpoint credentials before discovery and keeps the plaintext key out of query caches', async () => {
    const order: string[] = [];
    mocks.putDriver.mockImplementation(async (input) => {
      order.push('save');
      const saved = { ...driver, ...input, revision: '1', has_key: true };
      delete saved.api_key;
      return saved;
    });
    mocks.models.mockImplementation(async () => {
      order.push('discover');
      return ['synthetic-model'];
    });
    const view = await mount('legacy');
    await view.user.type(
      await screen.findByLabelText(common.common.connections.entryURL),
      'https://driver.example/v1',
    );
    await view.user.type(
      screen.getByLabelText(common.common.connections.secret),
      'synthetic-driver-secret',
    );
    await view.user.click(
      screen.getByRole('button', { name: common.common.agent.saveAndDiscover }),
    );
    await waitFor(() => expect(order).toEqual(['save', 'discover']));
    const model = screen.getByRole('combobox', { name: common.common.connections.model });
    await view.user.click(model);
    await view.user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: 'synthetic-model' })).toBeVisible();
    await view.user.keyboard('{Escape}');
    expect(mocks.putDriver.mock.calls[0]![0]).toMatchObject({
      api_key: 'synthetic-driver-secret',
      expected_revision: '0',
    });
    expect(
      JSON.stringify(view.queryClient.getQueryData(['admin', 'ai', 'synthetic', 'driver'])),
    ).not.toContain('synthetic-driver-secret');
  });
  it('loads an independent saved switch while keeping the new review mode', async () => {
    const { user } = await mount();
    const mode = await screen.findByRole('combobox', { name: common.common.agent.autoMode });
    await user.selectOptions(mode, 'preview');
    mocks.settings.mockResolvedValue({ ...settings, revision: '2', chat_enabled: true });
    await user.click(screen.getByRole('button', { name: common.common.agent.loadCurrent }));
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: common.common.agent.chatEnabled })).toBeChecked(),
    );
    expect(mode).toHaveValue('preview');
    expect(mocks.putSettings).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: common.common.save }));
    await waitFor(() => expect(mocks.putSettings).toHaveBeenCalledOnce());
    expect(mocks.putSettings.mock.calls[0]![0]).toMatchObject({
      expected_revision: '2',
      chat_enabled: true,
      mode: 'preview',
    });
  });

  it('keeps a disputed review mode through another read and saves only the explicit choice', async () => {
    const { user } = await mount();
    const mode = await screen.findByRole('combobox', { name: common.common.agent.autoMode });
    await user.selectOptions(mode, 'preview');
    mocks.settings.mockResolvedValue({ ...settings, revision: '3', mode: 'auto' });
    for (let round = 0; round < 2; round++) {
      await user.click(screen.getByRole('button', { name: common.common.agent.loadCurrent }));
      expect(
        await screen.findByRole('group', { name: common.common.agent.autoMode }),
      ).toBeVisible();
      expect(screen.getByRole('button', { name: common.common.save })).toBeDisabled();
    }
    expect(mocks.putSettings).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: common.common.keyLimits.keepMine }));
    await user.click(screen.getByRole('button', { name: common.common.save }));
    await waitFor(() => expect(mocks.putSettings).toHaveBeenCalledOnce());
    expect(mocks.putSettings.mock.calls[0]![0]).toMatchObject({
      expected_revision: '3',
      mode: 'preview',
    });
  });

  it('merges tool switches independently and keeps conflicts in their own section', async () => {
    const { user } = await mount('tools');
    const label = common.common.agent.tools.donations;
    const toggle = await screen.findByRole('switch', { name: label });
    await user.click(toggle.closest('label')!);
    const row = toggle.closest('.nb-stack')!;
    await user.click(
      within(row as HTMLElement).getByText(common.common.agent.toolDescription, {
        selector: 'strong',
      }),
    );
    const input = within(row as HTMLElement).getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'My note');
    mocks.settings.mockResolvedValue({
      ...settings,
      revision: '2',
      tools: { ...settings.tools, users: false },
      tool_descriptions: { ...settings.tool_descriptions, donations: 'Their note' },
    });
    await user.click(screen.getByRole('button', { name: common.common.agent.loadCurrent }));
    expect(await screen.findByText('Their note')).toBeVisible();
    expect(screen.getByRole('button', { name: common.common.save })).toBeDisabled();
    await user.click(screen.getByRole('tab', { name: common.common.agent.chatAndReview }));
    expect(screen.queryByText('Their note')).toBeNull();
    await user.selectOptions(
      screen.getByRole('combobox', { name: common.common.agent.autoMode }),
      'preview',
    );
    mocks.putSettings.mockImplementationOnce(async (input) => ({
      ...settings,
      ...input,
      revision: '3',
    }));
    await user.click(screen.getByRole('button', { name: common.common.save }));
    await waitFor(() => expect(mocks.putSettings).toHaveBeenCalledOnce());
    expect(mocks.putSettings.mock.calls[0]![0]).toMatchObject({
      expected_revision: '2',
      mode: 'preview',
      tools: { users: false, donations: true },
      tool_descriptions: { donations: 'Their note' },
    });
    await user.click(screen.getByRole('tab', { name: common.common.agent.toolsTitle }));
    await user.click(screen.getByRole('button', { name: common.common.keyLimits.useSaved }));
    expect(screen.getByRole('switch', { name: label })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: common.common.save }));
    await waitFor(() => expect(mocks.putSettings).toHaveBeenCalledTimes(2));
    expect(mocks.putSettings.mock.calls[1]![0]).toMatchObject({
      expected_revision: '3',
      mode: 'preview',
      tools: { users: false, donations: false },
      tool_descriptions: { donations: 'Their note' },
    });
  });

  it('keeps ordered template roles and contents when messages move', async () => {
    const view = await mount();
    await screen.findByLabelText('Automatic review mode');
    await view.user.click(screen.getByText('Message templates', { selector: 'strong' }));
    const list = screen.getAllByRole('list')[0]!;
    await view.user.click(
      within(within(list).getAllByRole('listitem')[0]!).getByRole('button', {
        name: common.common.connections.moveDown,
      }),
    );
    const save = screen
      .getAllByRole('button', { name: common.common.save })
      .find((button) => !button.hasAttribute('disabled'))!;
    await view.user.click(save);
    await waitFor(() => expect(mocks.putSettings).toHaveBeenCalledTimes(1));
    expect(mocks.putSettings.mock.calls[0]![0].auto_template).toEqual([
      { role: 'user', content: 'Second {{intelligence}}' },
      { role: 'system', content: 'First {{memory}}' },
    ]);
  });
  it('offers chat closed by default and saves its explicit switch', async () => {
    const view = await mount();
    const toggle = await screen.findByRole('switch', { name: 'Enable Agent chat' });
    expect(toggle).not.toBeChecked();
    await view.user.click(toggle);
    await view.user.click(
      screen
        .getAllByRole('button', { name: 'Save' })
        .find((button) => !button.hasAttribute('disabled'))!,
    );
    await waitFor(() => expect(mocks.putSettings).toHaveBeenCalledTimes(1));
    expect(mocks.putSettings.mock.calls[0]![0].chat_enabled).toBe(true);
  });
  it('does not change the visible switch label while settings save is pending', async () => {
    let finish!: (value: AgentSettings) => void;
    mocks.putSettings.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const view = await mount();
    const toggle = await screen.findByRole('switch', { name: 'Enable Agent chat' });
    await view.user.click(toggle.closest('label')!);
    await view.user.click(
      screen
        .getAllByRole('button', { name: 'Save' })
        .find((button) => !button.hasAttribute('disabled'))!,
    );
    await waitFor(() => expect(toggle).toBeDisabled());
    await view.user.click(toggle.closest('label')!);
    expect(toggle).toBeChecked();
    await act(async () => finish({ ...settings, revision: '2', chat_enabled: true }));
    expect(toggle).toBeChecked();
  });
  it('saves custom tool instructions without changing other tools or message templates', async () => {
    const view = await mount('tools');
    await screen.findByRole('switch', { name: common.common.agent.tools.charity_binding_presets });
    expect(
      screen.getByRole('switch', { name: common.common.agent.tools.charity_binding_presets }),
    ).toBeChecked();
    expect(
      screen.getByRole('switch', { name: common.common.agent.tools.refresh_models }),
    ).not.toBeChecked();
    await view.user.click(
      screen.getAllByText(common.common.agent.toolDescription, { selector: 'strong' })[0]!,
    );
    const description = screen.getByLabelText(
      `${common.common.agent.tools.donations}: instructions`,
    );
    expect(description).toHaveValue(settings.tool_descriptions!.donations);
    await view.user.clear(description);
    await view.user.paste('Read the specified donation and report facts missing from its catalog.');
    await view.user.click(
      screen
        .getAllByRole('button', { name: 'Save' })
        .find((button) => !button.hasAttribute('disabled'))!,
    );
    await waitFor(() => expect(mocks.putSettings).toHaveBeenCalledTimes(1));
    expect(mocks.putSettings.mock.calls[0]![0]).toMatchObject({
      expected_revision: '0',
      chat_enabled: false,
      tools: settings.tools,
      auto_template: settings.auto_template,
      chat_template: settings.chat_template,
      tool_descriptions: {
        ...settings.tool_descriptions,
        donations: 'Read the specified donation and report facts missing from its catalog.',
      },
    });
    await view.user.clear(description);
    await view.user.click(
      screen
        .getAllByRole('button', { name: 'Save' })
        .find((button) => !button.hasAttribute('disabled'))!,
    );
    await waitFor(() => expect(mocks.putSettings).toHaveBeenCalledTimes(2));
    expect(mocks.putSettings.mock.calls[1]![0].tool_descriptions.donations).toBe('');
  });
  it('does not publish a late settings save into the cache after the session changes', async () => {
    let finish!: (value: AgentSettings) => void;
    mocks.putSettings.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const view = await mount();
    await view.user.click(await screen.findByRole('switch', { name: 'Enable Agent chat' }));
    await view.user.click(
      screen
        .getAllByRole('button', { name: 'Save' })
        .find((button) => !button.hasAttribute('disabled'))!,
    );
    await waitFor(() => expect(mocks.putSettings).toHaveBeenCalledTimes(1));
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'different' } });
    finish({ ...settings, revision: '2', chat_enabled: true });
    await screen.findByRole('alert');
    expect(view.queryClient.getQueryData(['admin', 'ai', 'synthetic', 'settings'])).toEqual(
      settings,
    );
  });
  it('does not publish a late driver reload after leaving the page', async () => {
    let finish!: (value: DriverSettings) => void;
    const view = await mount('legacy');
    await screen.findByLabelText(common.common.connections.entryURL);
    mocks.driver.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await view.user.click(screen.getAllByRole('button', { name: 'Load current values' })[0]!);
    await waitFor(() => expect(mocks.driver).toHaveBeenCalledTimes(2));
    view.unmount();
    await act(async () => finish({ ...driver, revision: '9', model: 'late model' }));
    expect(view.queryClient.getQueryData(['admin', 'ai', 'synthetic', 'driver'])).toEqual(driver);
  });
});

it('retains a tool draft when saving chat settings and clears its unsent search key on leaving Tools', async () => {
  const { user } = await mount('tools');
  const toggle = await screen.findByRole('switch', {
    name: common.common.agent.tools.charity_binding_presets,
  });
  await user.click(toggle);
  await user.click(screen.getByText(common.common.agent.webSearch, { selector: 'strong' }));
  const secret = screen.getByLabelText(common.common.agent.searchKey);
  await user.type(secret, 'temporary-search-key');
  await user.click(screen.getByRole('tab', { name: common.common.agent.chatAndReview }));
  const chat = await screen.findByRole('switch', { name: common.common.agent.chatEnabled });
  await user.click(chat);
  await user.click(within(chat.closest('form')!).getByRole('button', { name: common.common.save }));
  await waitFor(() => expect(mocks.putSettings).toHaveBeenCalledOnce());
  expect(mocks.putSettings.mock.calls[0]?.[0]).toMatchObject({
    chat_enabled: true,
    tools: settings.tools,
  });
  expect(mocks.putSettings.mock.calls[0]?.[0]).not.toHaveProperty('search_api_key');
  await user.click(screen.getByRole('tab', { name: common.common.agent.toolsTitle }));
  expect(
    await screen.findByRole('switch', { name: common.common.agent.tools.charity_binding_presets }),
  ).not.toBeChecked();
  await user.click(screen.getByText(common.common.agent.webSearch, { selector: 'strong' }));
  expect(screen.getByLabelText(common.common.agent.searchKey)).toHaveValue('');
});
