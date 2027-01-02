import { expect, test } from './test';
import { ADMIN_ORIGIN } from './ports';
import { assertReadableSelection, mockPublicConfig, mockRoleSession } from './support';
import en from '../../src/shared/i18n/common/en.json' with { type: 'json' };

const { common } = en;
const { agent } = common;
const source = agent.drivers;
const seed = {
  revision: '1',
  base_url: 'https://reef.invalid/v1',
  has_key: true,
  model: 'reef-chat',
  context_window: 32768,
  max_output_tokens: 4096,
  temperature: 0.25,
  top_p: 0.9,
  extra_parameters: {},
  concurrency: 2,
  timeout_seconds: 95,
  output_token_parameter: 'max_tokens',
};
const settingsSeed = {
  chat_enabled: false,
  revision: '1',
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

test('assistant settings preserve the selected source and guard the whole draft on Back', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'admin');
  const writes: string[] = [];
  await page.route('**/admin/api/ai/**', (route) => {
    const req = route.request();
    if (req.method() !== 'GET') {
      writes.push(req.method());
      return route.fulfill({ status: 405 });
    }
    const path = new URL(req.url()).pathname;
    if (path === '/admin/api/ai/config') return route.fulfill({ json: settingsSeed });
    if (path === '/admin/api/ai/drivers')
      return route.fulfill({
        json: {
          profiles: ['0', '7', '8'].map((id) => ({
            id,
            name: id === '0' ? 'Main' : 'Tide pool monitoring station on the north coast ' + id,
            settings: {
              ...seed,
              driver_id: id,
              provider: id === '0' ? 'chat_completions' : 'responses',
              output_reserve_tokens: 2048,
            },
          })),
          bindings: [],
        },
      });
    return route.fallback();
  });
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const sources = tab(agent.driverSourcesAndBindings);
  const tools = tab(agent.toolsTitle);
  const chat = tab(agent.chatAndReview);
  const dialog = page.getByRole('alertdialog');
  const choose = (name: string) => dialog.getByRole('button', { name, exact: true }).click();
  const edits = page.getByRole('button', { name: common.edit, exact: true });
  const editor = page.getByRole('form', { name: source.editSource });
  const input = editor.getByLabel(source.name, { exact: true });
  await page.goto(ADMIN_ORIGIN + '/ai?ai_tab=settings&ai_settings=conversation');
  await sources.click();
  await edits.nth(0).click();
  await expect(editor).toBeFocused();
  await input.fill('Unsaved');
  await edits.nth(1).click();
  await expect(dialog).toContainText('#7');
  await expect(dialog).toContainText('#8');
  await choose(source.continueEditing);
  await expect(editor).toBeFocused();
  await expect(input).toHaveValue('Unsaved');
  await page.goBack();
  await choose(common.leave.stay);
  await expect(sources).toHaveAttribute('aria-selected', 'true');
  await expect(input).toHaveValue('Unsaved');
  await edits.nth(1).click();
  await choose(source.discardSwitch);
  await expect(editor).toBeFocused();
  await expect(editor.getByRole('heading').first()).toContainText('#8');
  await editor.getByRole('button', { name: common.close, exact: true }).click();
  await expect(edits.nth(1)).toBeFocused();
  const binding = page.getByRole('combobox', { name: source.scopes.admin_chat, exact: true });
  await assertReadableSelection(
    page.getByRole('combobox', { name: source.scopes.default, exact: true }),
  );
  await binding.selectOption('7');
  await assertReadableSelection(binding);
  await binding.press('ArrowDown');
  await expect(binding).toHaveValue('8');
  await assertReadableSelection(binding);
  await binding.press('ArrowUp');
  await expect(binding).toHaveValue('7');
  await chat.click();
  await choose(common.leave.stay);
  await expect(binding).toHaveValue('7');
  await chat.click();
  await choose(common.leave.confirm);
  const mode = page.getByLabel(agent.autoMode, { exact: true });
  await mode.selectOption('preview');
  await tools.click();
  await expect(tools).toHaveAttribute('aria-selected', 'true');
  // The chat draft is still mounted even though the visible tab is clean.
  await sources.click();
  await choose(common.leave.stay);
  await page.goBack();
  await expect(mode).toHaveValue('preview');
  await mode.selectOption('off');
  await sources.click();
  await expect(binding).toHaveValue('');
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]);
});
