vi.mock('@shared/components/AsyncLeaveDialog', () => ({ AsyncLeaveDialog: () => null }));
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { ModelsPanel } from './CharityModels';
import {
  normalizeAdminCharityModel,
  normalizeStewardCharityModel,
} from '@shared/operations/charity';

const original = {
  recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
  effective_discount: { source: 'none', percent: 100, next_change_at: null },
  server_now: 1800000000,
  model_types: ['embeddings'],
  route_strategy: 'cache_balanced',
  id: '31',
  provider: 'Provider',
  model: 'model',
  full_name: '[公益]Provider/model',
  enabled: true,
  allowed_levels: [1, 2, 3, 4, 5],
  public_description: '',
  pricing: { mode: 'per_request', user_price: '1', donor_reward: '0' },
  discount: { enabled: false, percent: 0, start_at: null, end_at: null },
  transport_rule: 'passthrough',
  flatten_tool_calls: false,
  cloudflare_proxy_enabled: false,
  cloudflare_proxy_mode: 'legacy',
  revision: '1',
  binding_revision: '0',
  binding_count: '0',
  rolling_success: { sample_count: '0', success_count: '0', percent: null },
  created_at: 1,
  updated_at: 1,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function fixture(
  role: 'admin' | 'steward',
  conflict = false,
  options: {
    headers?: boolean;
    chat?: boolean;
    unknown?: boolean;
    changed?: Partial<typeof original>;
    unavailable?: boolean;
    unchanged?: boolean;
  } = {},
) {
  let current = {
    ...original,
    model_types: options.chat ? ['chat_completions'] : original.model_types,
    session_headers: options.headers
      ? [{ name: 'x-session-id', idle_seconds: 300, format: 'hex_32' }]
      : [],
  };
  const requests: RequestInit[] = [];
  const sent: Record<string, unknown>[] = [];
  const base = role === 'admin' ? '/admin/api' : '/api/steward';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input, init) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname.endsWith('/time-context')) return json({ mode: 'site', offset_minutes: 0 });
      if (url.pathname.endsWith('/bindings')) return json({ bindings: [], binding_revision: '0' });
      if (url.pathname.endsWith('/binding-candidates'))
        return json({
          data: [],
          next_cursor: null,
          pagination: { page: '1', page_size: 10, total_items: '0', total_pages: '1' },
        });
      if (init?.method === 'PATCH' || init?.method === 'POST' || init?.method === 'DELETE') {
        const body = JSON.parse(String(init.body));
        sent.push(body);
        requests.push(init);
        if (options.unknown && sent.length === 1) throw new TypeError('Failed to fetch');
        if (init.method === 'DELETE') return new Response(null, { status: 204 });
        if (conflict && sent.length === 1) {
          if (!options.unchanged)
            current = {
              ...current,
              revision: '2',
              cloudflare_proxy_enabled: true,
              ...options.changed,
            };
          return json({ error: { code: 'conflict', message: 'Changed.' } }, 409);
        }
        current = {
          ...current,
          ...body,
          revision: '3',
          full_name: `[公益]${body.provider ?? current.provider}/${body.model ?? current.model}`,
        };
        delete (current as Record<string, unknown>).expected_revision;
        return json(current, init.method === 'POST' ? 201 : 200);
      }
      if (url.pathname === base + '/charity-models')
        return json({
          data: [],
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
        });
      if (url.pathname === base + '/charity-models/31') {
        if (options.unavailable)
          return json({ error: { code: 'unavailable', message: 'Temporarily unavailable' } }, 503);
        return json(current);
      }
      throw new Error('Unexpected request: ' + url.pathname);
    }),
  );
  return { sent, requests };
}
async function editor(
  role: 'admin' | 'steward',
  create = false,
  trainee = false,
  affinity?: boolean,
  canEditSettings = true,
) {
  const view = await renderWithProviders(
    <ModelsPanel
      role={role}
      accountId="1"
      canEditAffinity={affinity}
      canEditSettings={canEditSettings}
      renderKeyManager={() => null}
      renderScopedKeys={() => null}
    />,
    {
      station: role === 'admin' ? 'admin' : 'user',
      role: trainee ? 'level5' : role === 'admin' ? 'admin' : 'level6',
      route:
        '/charity?charity_section=models&' + (create ? 'model_workspace=new' : 'charity_model=31'),
    },
  );
  view.queryClient.setQueryData(
    [role === 'admin' ? 'admin' : 'user', 'session'],
    role === 'admin'
      ? { admin: { username: 'fixture-admin' } }
      : { user: { id: '1', username: 'fixture-steward', effective_level: trainee ? 5 : 6 } },
  );
  if (!create) {
    const settingsTab = await screen.findByRole('tab', { name: 'Model settings & pricing' });
    if (settingsTab.getAttribute('aria-selected') !== 'true') {
      await view.user.click(settingsTab);
    }
  }
  const advanced = await screen.findByText('Advanced request settings', { selector: 'strong' });
  if (!advanced.closest('details')?.open) await view.user.click(advanced);
  return view;
}
afterEach(() => vi.unstubAllGlobals());
describe('managed model optional sampling', () => {
  it.each(['admin', 'steward'] as const)(
    '%s saves only a changed switch and revision',
    async (role) => {
      const f = fixture(role, false, { chat: true });
      const view = await editor(role);
      expect(
        screen.getByText(/automatically ignore unsupported optional parameters or exclude fields/),
      ).toBeVisible();
      const toggle = await screen.findByRole('switch', {
        name: 'Automatically ignore unsupported optional parameters',
      });
      expect(toggle).not.toBeChecked();
      await view.user.click(toggle);
      await view.user.click(screen.getByRole('button', { name: 'Save model #31' }));
      await waitFor(() =>
        expect(f.sent).toEqual([
          { expected_revision: '1', auto_ignore_unsupported_parameters: true },
        ]),
      );
      await waitFor(() =>
        expect(
          screen.getByRole('switch', {
            name: 'Automatically ignore unsupported optional parameters',
          }),
        ).toBeChecked(),
      );
    },
  );
  it('leaves the model switch read-only with pricing access alone', async () => {
    const f = fixture('steward', false, { chat: true });
    const view = await editor('steward', false, true, false, false);
    const toggle = await screen.findByRole('switch', {
      name: 'Automatically ignore unsupported optional parameters',
    });
    expect(toggle).toBeDisabled();
    await view.user.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(f.sent).toHaveLength(0);
  });
});
describe('managed model revision choices', () => {
  it.each([true, false])(
    'keeps an unchanged revision usable after a model name conflict (create=%s)',
    async (create) => {
      const f = fixture('admin', true, { unchanged: true });
      const view = await editor('admin', create);
      const name = screen.getByLabelText('Model');
      if (create)
        fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'Provider' } });
      fireEvent.change(name, { target: { value: 'AlreadyTaken' } });
      const save = () =>
        screen.getByRole('button', { name: create ? 'Add charity model' : 'Save model #31' });
      await view.user.click(save());
      await waitFor(() => expect(f.sent).toHaveLength(1));
      const warning = await screen.findByText(/check.*provider.*model name/i);
      expect(warning).toBeVisible();
      expect(screen.queryByText(/This model has changed/)).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Load latest revision and keep draft' }),
      ).toBeNull();
      expect(name).toHaveValue('AlreadyTaken');
      fireEvent.change(name, { target: { value: 'AnotherName' } });
      expect(warning).not.toBeInTheDocument();
      await view.user.click(save());
      await waitFor(() => expect(f.sent).toHaveLength(2));
      expect(f.sent[1]).toMatchObject({
        model: 'AnotherName',
        ...(create ? {} : { expected_revision: '1' }),
      });
    },
  );

  it('does not offer an empty patch after normalizing names and idle seconds', async () => {
    const f = fixture('admin', false, { headers: true });
    await editor('admin');
    const save = () => screen.getByRole('button', { name: 'Save model #31' });
    const input = screen.getByLabelText('Model');
    fireEvent.change(input, { target: { value: '  model  ' } });
    expect(input).toHaveValue('  model  ');
    expect(save()).toBeDisabled();
    const idle = screen.getByLabelText('Idle expiry (seconds)');
    fireEvent.change(idle, { target: { value: '' } });
    expect(idle).toHaveValue('');
    expect(save()).toBeDisabled();
    fireEvent.change(idle, { target: { value: '0' } });
    expect(save()).toBeEnabled();
    expect(f.sent).toEqual([]);
  });

  it('accepts a renamed provider when local spaces do not change the sent name', async () => {
    const f = fixture('admin', true, {
      changed: { provider: 'Other', full_name: '[公益]Other/model' },
    });
    const view = await editor('admin');
    const provider = screen.getByLabelText('Provider');
    const save = () => screen.getByRole('button', { name: 'Save model #31' });
    fireEvent.change(provider, { target: { value: '  Provider  ' } });
    fireEvent.change(screen.getByLabelText('Public description (plain text, optional)'), {
      target: { value: 'Keep this note' },
    });
    await view.user.click(save());
    await view.user.click(
      await screen.findByRole('button', { name: 'Load latest revision and keep draft' }),
    );
    await waitFor(() => expect(provider).toHaveValue('Other'));
    expect(screen.queryByRole('button', { name: 'Use my draft' })).toBeNull();
    await view.user.click(save());
    await waitFor(() => expect(f.sent).toHaveLength(2));
    expect(f.sent[1]).toEqual({ expected_revision: '2', public_description: 'Keep this note' });
  });

  it.each(['admin', 'steward'] as const)(
    'checks the saved name on delete, even during a rename for %s',
    async (role) => {
      const f = fixture(role);
      const view = await editor(role);
      const field = screen.getByLabelText('Model');
      fireEvent.change(field, { target: { value: 'Unsaved draft' } });
      const remove = screen.getByRole('button', { name: 'Delete model' });
      await view.user.click(remove);
      const dialog = screen.getByRole('alertdialog');
      expect(dialog).toHaveTextContent(original.full_name);
      expect(dialog).toHaveTextContent('#31');
      expect(dialog).not.toHaveTextContent('Unsaved draft');
      await view.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(field).toHaveValue('Unsaved draft');
      expect(f.sent).toEqual([]);
    },
  );

  it('only retries the original deletion when its first reply is missing', async () => {
    const f = fixture('admin', false, { unknown: true });
    const view = await editor('admin');
    const remove = screen.getByRole('button', { name: 'Delete model' });
    await view.user.click(remove);
    await view.user.click(await screen.findByRole('button', { name: 'DELETE model' }));
    const retry = await screen.findByRole('button', { name: 'Retry the original action' });
    expect(screen.getByText("Couldn't confirm the deletion.")).toBeVisible();
    expect(screen.queryByText("Couldn't confirm the save")).not.toBeInTheDocument();
    expect(remove).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Discard edits and reload saved model' }),
    ).toBeDisabled();
    expect(screen.getByLabelText('Model')).toBeDisabled();
    expect(f.sent).toEqual([{ confirmation: 'DELETE', expected_revision: '1' }]);
    await view.user.click(retry);
    await waitFor(() => expect(f.sent).toHaveLength(2));
    expect(f.sent[1]).toEqual(f.sent[0]);
    const identity = f.requests.map((req) => new Headers(req.headers).get('Idempotency-Key'));
    expect(identity[0]).toBeTruthy();
    expect(identity[1]).toBe(identity[0]);
    expect(f.requests.map((r) => r.method)).toEqual(['DELETE', 'DELETE']);
  });

  it('rechecks a confirmed save after the model failed to reload without sending the edit twice', async () => {
    const options = { unavailable: false };
    const f = fixture('admin', false, options);
    const view = await editor('admin');
    const save = () => screen.getByRole('button', { name: 'Save model #31' });
    const field = screen.getByLabelText('Public description (plain text, optional)');
    fireEvent.change(field, { target: { value: 'Already saved' } });
    options.unavailable = true;
    await view.user.click(save());
    const check = await screen.findByRole('button', { name: 'Check again' });
    expect(field).toHaveValue('Already saved');
    expect(save()).toBeDisabled();
    expect(f.sent).toHaveLength(1);
    options.unavailable = false;
    await view.user.click(check);
    await waitFor(() => expect(field).toBeEnabled());
    expect(f.sent).toHaveLength(1);
    expect(save()).toBeDisabled();
    fireEvent.change(field, { target: { value: 'Second edit' } });
    await view.user.click(save());
    await waitFor(() => expect(f.sent).toHaveLength(2));
    expect(f.sent[1]).toEqual({ expected_revision: '3', public_description: 'Second edit' });
  });
  it.each(['admin', 'steward'] as const)(
    'imports unrelated edits without sending them back for %s',
    async (role) => {
      const opts = { changed: { public_description: 'Other editor' }, unavailable: false };
      const f = fixture(role, true, opts);
      const view = await editor(role, false, false, true);
      const ttl = screen.getByLabelText(/Association duration/);
      const text = screen.getByLabelText('Public description (plain text, optional)');
      const save = () => screen.getByRole('button', { name: 'Save model #31' });
      fireEvent.change(ttl, { target: { value: '600' } });
      opts.unavailable = true;
      await view.user.click(save());
      await waitFor(() => expect(f.sent).toHaveLength(1));
      const read = () =>
        screen.getByRole('button', { name: 'Load latest revision and keep draft' });
      await waitFor(() => expect(read()).toBeEnabled());
      expect(save()).toBeDisabled();
      expect(ttl).toHaveValue('600');
      await view.user.click(read());
      await waitFor(() => expect(read()).toBeEnabled());
      expect(save()).toBeDisabled();
      expect(text).toHaveValue('');
      opts.unavailable = false;
      await view.user.click(read());
      await waitFor(() => expect(text).toHaveValue('Other editor'));
      expect(ttl).toHaveValue('600');
      expect(screen.getByRole('switch', { name: 'Cloudflare forwarding' })).toBeChecked();
      expect(f.sent).toHaveLength(1);
      await view.user.click(save());
      await waitFor(() => expect(f.sent).toHaveLength(2));
      expect(f.sent[1]).toEqual({ expected_revision: '2', affinity_ttl_seconds: 600 });
    },
  );
  it.each([
    ['Use my draft', 'Here'],
    ['Use saved value', 'Elsewhere'],
  ])('reviews a changed description with %s', async (choice, expected) => {
    const f = fixture('admin', true, { changed: { public_description: 'Elsewhere' } });
    const view = await editor('admin');
    const save = () => screen.getByRole('button', { name: 'Save model #31' });
    const text = screen.getByLabelText('Public description (plain text, optional)');
    fireEvent.change(text, { target: { value: 'Here' } });
    fireEvent.change(screen.getByLabelText(/Association duration/), { target: { value: '720' } });
    await view.user.click(save());
    await view.user.click(
      await screen.findByRole('button', { name: 'Load latest revision and keep draft' }),
    );
    const decide = await screen.findByRole('button', { name: choice });
    const conflict = decide.closest('section');
    expect(conflict).toHaveTextContent('Here');
    expect(conflict).toHaveTextContent('Elsewhere');
    expect(save()).toBeDisabled();
    await view.user.click(decide);
    expect(text).toHaveValue(expected);
    expect(f.sent).toHaveLength(1);
    await view.user.click(save());
    await waitFor(() => expect(f.sent).toHaveLength(2));
    expect(f.sent[1]).toEqual({
      expected_revision: '2',
      affinity_ttl_seconds: 720,
      ...(expected === 'Here' ? { public_description: expected } : {}),
    });
  });
});

describe('managed model Cloudflare setting', () => {
  it('saves only affinity changes from an explicitly granted steward editor', async () => {
    const f = fixture('steward');
    const view = await editor('steward', false, true, true);
    const ttl = screen.getByLabelText(/Association duration/);
    for (const raw of ['', '0', '-', '+', '1e', '1e2', '0.5', '86401']) {
      await view.user.clear(ttl);
      if (raw) await view.user.type(ttl, raw);
      expect(ttl).toHaveValue(raw);
      expect(ttl).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByRole('button', { name: /^Save model / })).toBeDisabled();
    }
    expect(f.sent).toHaveLength(0);
    await view.user.clear(ttl);
    await view.user.type(ttl, '600');
    await view.user.click(screen.getByRole('button', { name: /^Save model / }));
    await waitFor(() => expect(f.sent).toHaveLength(1));
    expect(f.sent[0]).toEqual({ expected_revision: '1', affinity_ttl_seconds: 600 });
  });
  it.each(['admin', 'steward'] as const)(
    '%s reads, saves, reloads and recovers a conflicting draft',
    async (role) => {
      const f = fixture(role, true);
      const view = await editor(role);
      const toggle = await screen.findByRole('switch', { name: 'Cloudflare forwarding' });
      expect(toggle).not.toBeChecked();
      await view.user.click(toggle);
      await view.user.click(screen.getByRole('button', { name: 'Save model #31' }));
      await waitFor(() => expect(f.sent).toHaveLength(1));
      expect(f.sent[0]).toMatchObject({ expected_revision: '1', cloudflare_proxy_enabled: true });
      expect(toggle).toBeChecked();
      const reload = screen.getByRole('button', { name: 'Discard edits and reload saved model' });
      await view.user.click(reload);
      expect(toggle).toBeChecked();
      await view.user.click(toggle);
      await view.user.click(screen.getByRole('button', { name: 'Save model #31' }));
      await waitFor(() => expect(f.sent).toHaveLength(2));
      expect(f.sent[1]).toMatchObject({ expected_revision: '2', cloudflare_proxy_enabled: false });
      expect(f.sent[1]).not.toHaveProperty('cloudflare_proxy_mode');
      await view.user.click(reload);
      expect(toggle).not.toBeChecked();
    },
  );
  it.each(['admin', 'steward'] as const)('%s defaults new models off', async (role) => {
    fixture(role);
    await editor(role, true);
    expect(screen.getByRole('switch', { name: 'Cloudflare forwarding' })).not.toBeChecked();
  });
  it('shows level 5 the shared model editor without starting a write', async () => {
    const f = fixture('steward');
    await editor('steward', false, true);
    expect(
      await screen.findByText(
        'Off. Calls to this model go directly to the provider. Model lists and key checks still use matching legacy routes.',
      ),
    ).toBeVisible();
    const toggle = screen.getByRole('switch', { name: 'Cloudflare forwarding' });
    expect(toggle).toBeVisible();
    expect(toggle).not.toBeChecked();
    expect(f.sent).toHaveLength(0);
  });
  it.each([normalizeAdminCharityModel, normalizeStewardCharityModel])(
    'strictly reads bool and mode without deriving either',
    (normalize) => {
      expect(normalize(original)).toMatchObject({
        cloudflare_proxy_enabled: false,
        cloudflare_proxy_mode: 'legacy',
      });
      for (const value of [undefined, null, 'false', 0])
        expect(() => normalize({ ...original, cloudflare_proxy_enabled: value })).toThrow();
      for (const value of [undefined, null, 'unknown'])
        expect(() => normalize({ ...original, cloudflare_proxy_mode: value })).toThrow();
    },
  );
});

describe('managed model session header settings', () => {
  it.each(['admin', 'steward'] as const)(
    '%s saves zero and OpenCode formats, restores saved values after a conflict, and clears',
    async (role) => {
      const f = fixture(role, true, { headers: true });
      const view = await editor(role);
      const idle = await screen.findByLabelText('Idle expiry (seconds)');
      expect(idle).toHaveValue('300');
      expect(screen.getByLabelText('Random value format')).toHaveValue('hex_32');
      await view.user.clear(idle);
      await view.user.type(idle, '0');
      await view.user.selectOptions(
        screen.getByLabelText('Random value format'),
        'opencode_message',
      );
      await view.user.click(screen.getByRole('button', { name: 'Save model #31' }));
      await waitFor(() => expect(f.sent).toHaveLength(1));
      expect(f.sent[0].session_headers).toEqual([
        { name: 'x-session-id', idle_seconds: 0, format: 'opencode_message' },
      ]);
      expect(idle).toHaveValue('0');
      await view.user.click(
        screen.getByRole('button', { name: 'Discard edits and reload saved model' }),
      );
      expect(idle).toHaveValue('300');
      expect(screen.getByLabelText('Random value format')).toHaveValue('hex_32');
      await view.user.click(screen.getByRole('button', { name: 'Remove header 1' }));
      await view.user.click(screen.getByRole('button', { name: 'Save model #31' }));
      await waitFor(() => expect(f.sent).toHaveLength(2));
      expect(f.sent[1]).toMatchObject({ expected_revision: '2', session_headers: [] });
    },
  );

  it.each(['admin', 'steward'] as const)(
    '%s keeps an unresolved header draft disabled and retries the exact saved request',
    async (role) => {
      const f = fixture(role, false, { headers: true, unknown: true });
      const view = await editor(role);
      const idle = await screen.findByLabelText('Idle expiry (seconds)');
      await view.user.clear(idle);
      await view.user.type(idle, '0');
      await view.user.selectOptions(screen.getByLabelText('Random value format'), 'opencode_part');
      await view.user.click(screen.getByRole('button', { name: 'Save model #31' }));
      await waitFor(() => expect(idle).toBeDisabled());
      expect(idle).toHaveValue('0');
      expect(screen.getByLabelText('Random value format')).toHaveValue('opencode_part');
      const retry = await screen.findByRole('button', { name: 'Retry the last save' });
      await view.user.click(retry);
      await waitFor(() => expect(f.sent).toHaveLength(2));
      expect(f.sent[1]).toEqual(f.sent[0]);
      expect(new Headers(f.requests[1].headers).get('Idempotency-Key')).toBe(
        new Headers(f.requests[0].headers).get('Idempotency-Key'),
      );
    },
  );
});
