import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { ModelsWorkspace } from './ModelsWorkspace';
import { coreKeys } from './queries';
import type { UserProfile } from './types';

const user = JSON.parse(
  readFileSync(resolve(process.cwd(), '..', 'internal/auth/testdata/user_envelope.json'), 'utf8'),
).user as UserProfile;
const original = {
  ...JSON.parse(
    readFileSync(
      resolve(process.cwd(), '..', 'internal/resources/testdata/manual_update.json'),
      'utf8',
    ),
  ).affected_models[0].model,
  revision: '1',
  model_types: ['chat_completions', 'embeddings'],
};
const page = {
  data: [],
  pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
};
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
function fixture(
  save?: (body: Record<string, unknown>) => Promise<Response>,
  concurrent?: { latest: Record<string, unknown>; failRead?: boolean },
) {
  let current = { ...original, role_policy: { default_action: 'native', rules: {} } };
  const writes: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      const method = init?.method ?? 'GET';
      if (method === 'GET') {
        if (url.pathname.endsWith('/request-adaptation'))
          return json({
            revision: '0',
            forward_headers: { mode: 'replace', values: [] },
            fixed_headers: { mode: 'replace', values: {} },
            body_defaults: { mode: 'replace', values: {} },
            body_forced: { mode: 'replace', values: {} },
            native_extension_paths: { mode: 'replace', values: [] },
            excluded_request_fields: [],
          });
        if (url.pathname === '/api/models/' + original.id) {
          if (concurrent?.failRead && writes.length)
            return json(
              { error: { code: 'temporarily_unavailable', message: 'Unavailable' } },
              503,
            );
          return json(current);
        }
        if (url.pathname.endsWith('/bindings'))
          return json({ bindings: [], binding_revision: '1' });
        if (url.pathname.endsWith('/binding-candidates'))
          return json({ ...page, pagination: { ...page.pagination, page_size: 10 } });
        if (url.pathname === '/api/models' || url.pathname === '/api/endpoints') return json(page);
      }
      if ((method === 'PATCH' || method === 'POST') && url.pathname.startsWith('/api/models')) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        writes.push(body);
        if (concurrent && writes.length === 1) {
          current = { ...current, ...concurrent.latest, revision: '2' };
          return json({ error: { code: 'conflict', message: 'Changed' } }, 409);
        }
        const wire = { ...body };
        delete wire.expected_revision;
        current = {
          ...current,
          ...wire,
          revision: concurrent ? '3' : '2',
          full_name:
            String(body.provider ?? current.provider) + '/' + String(body.model ?? current.model),
        };
        if (save) return save(body);
        return json(current, method === 'POST' ? 201 : 200);
      }
      throw new Error('Unexpected request: ' + method + ' ' + url.pathname);
    }),
  );
  return { writes };
}
async function renderEditor(create = false) {
  const view = await renderWithProviders(<ModelsWorkspace user={user} />, {
    station: 'user',
    route: create ? '/models' : '/models?model_id=' + original.id,
  });
  view.queryClient.setQueryData(coreKeys.session, { user });
  await view.user.click(
    await screen.findByRole('button', {
      name: create ? 'Create model' : 'Edit model',
    }),
  );
  if (create) {
    await view.user.click(screen.getByRole('radio', { name: 'Custom name and sources' }));
  } else {
    await view.user.click(screen.getByText('Advanced behavior', { selector: 'strong' }));
    await view.user.click(screen.getByText(/Default:.*role rules/));
  }
  return view;
}
async function addRule(
  view: Awaited<ReturnType<typeof renderEditor>>,
  name: string,
  action: string,
) {
  const editor = screen.getByRole('group', { name: 'Message role handling' });
  await view.user.click(within(editor).getByRole('button', { name: 'Add a role rule' }));
  const inputs = within(editor).getAllByRole('textbox', { name: 'Role name' });
  await view.user.type(inputs.at(-1)!, name);
  await view.user.selectOptions(
    within(editor).getAllByRole('combobox', { name: 'Handling action' }).at(-1)!,
    action,
  );
}
afterEach(() => vi.unstubAllGlobals());

describe('personal model role editor', () => {
  it('merges a rename onto a newer policy and only saves against the reviewed revision', async () => {
    const concurrent = { latest: { auto_ignore_unsupported_parameters: true } };
    const f = fixture(undefined, concurrent);
    const view = await renderEditor();
    const save = () => screen.getByRole('button', { name: 'Save' });
    const name = screen.getByRole('textbox', { name: 'Model name' });
    await view.user.clear(name);
    await view.user.type(name, 'renamed');
    await view.user.click(save());
    const load = await screen.findByRole('button', { name: 'Load latest' });
    expect(save()).toBeDisabled();
    await view.user.click(save());
    expect(f.writes).toHaveLength(1);
    await view.user.click(load);
    await screen.findByText(/Loaded the latest settings and kept your edits/);
    expect(name).toHaveValue('renamed');
    expect(
      screen.getByRole('switch', { name: 'Automatically ignore unsupported optional parameters' }),
    ).toBeChecked();
    expect(f.writes).toHaveLength(1);
    await view.user.click(save());
    await waitFor(() => expect(f.writes).toHaveLength(2));
    expect(f.writes[1]).toMatchObject({ model: 'renamed', expected_revision: '2' });
    expect(f.writes[1]).not.toHaveProperty('auto_ignore_unsupported_parameters');
  });
  it('keeps a pending rename after a failed refresh and retries only the read', async () => {
    const concurrent = { latest: { silent_retry: true }, failRead: true };
    const f = fixture(undefined, concurrent);
    const view = await renderEditor();
    const name = screen.getByRole('textbox', { name: 'Model name' });
    await view.user.clear(name);
    await view.user.type(name, 'next');
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    const load = await screen.findByRole('button', { name: 'Load latest' });
    await view.user.click(load);
    await waitFor(() => expect(load).toBeEnabled());
    expect(name).toHaveValue('next');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    concurrent.failRead = false;
    await view.user.click(load);
    await screen.findByText(/Loaded the latest settings and kept your edits/);
    expect(name).toHaveValue('next');
    expect(f.writes).toHaveLength(1);
  });
  it('does not resend an edit that is already current in the other tab', async () => {
    const f = fixture(undefined, { latest: { auto_ignore_unsupported_parameters: true } });
    const view = await renderEditor();
    await view.user.click(
      screen.getByRole('switch', { name: 'Automatically ignore unsupported optional parameters' }),
    );
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await view.user.click(await screen.findByRole('button', { name: 'Load latest' }));
    await screen.findByText(/Your draft matches the latest settings/);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(f.writes).toHaveLength(1);
  });
  it.each(['Use my draft', 'Use saved value'])(
    'lets an owner choose “%s” for a concurrent name change without combining the names',
    async (choice) => {
      const f = fixture(undefined, {
        latest: { provider: 'other', full_name: 'other/' + original.model },
      });
      const view = await renderEditor();
      const name = screen.getByRole('textbox', { name: 'Model name' });
      await view.user.clear(name);
      await view.user.type(name, 'requested');
      await view.user.click(
        screen.getByRole('switch', {
          name: 'Automatically ignore unsupported optional parameters',
        }),
      );
      const save = () => screen.getByRole('button', { name: 'Save' });
      await view.user.click(save());
      await view.user.click(await screen.findByRole('button', { name: 'Load latest' }));
      await screen.findByText('You both edited these settings');
      expect(save()).toBeDisabled();
      const comparison = within(screen.getByRole('group', { name: 'Calling name' }));
      expect(comparison.getByText('other/' + original.model)).toBeVisible();
      expect(comparison.getByText(original.provider + '/requested')).toBeVisible();
      await view.user.click(screen.getByRole('button', { name: choice }));
      await view.user.click(save());
      await waitFor(() => expect(f.writes).toHaveLength(2));
      expect(f.writes[1]).toMatchObject({
        expected_revision: '2',
        auto_ignore_unsupported_parameters: true,
        ...(choice === 'Use my draft'
          ? { provider: original.provider, model: 'requested' }
          : { provider: 'other', model: original.model }),
      });
    },
  );
  it('enables automatic omission only on an explicit edit and clears the dirty state on discard', async () => {
    const f = fixture();
    const view = await renderEditor();
    const toggle = screen.getByRole('switch', {
      name: 'Automatically ignore unsupported optional parameters',
    });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(
      /presence_penalty.*frequency_penalty.*temperature.*top_p.*top_k.*seed.*reproducibility/,
    );
    await view.user.click(toggle);
    expect(toggle).toBeChecked();
    await view.user.click(screen.getByRole('button', { name: /^Discard/ }));
    expect(toggle).not.toBeChecked();
    expect(f.writes).toHaveLength(0);
    await view.user.click(toggle);
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(f.writes).toHaveLength(1));
    expect(f.writes[0]).toMatchObject({
      expected_revision: original.revision,
      auto_ignore_unsupported_parameters: true,
    });
    await waitFor(() =>
      expect(view.queryClient.getQueryData(coreKeys.model(user.id, original.id))).toMatchObject({
        revision: '2',
        auto_ignore_unsupported_parameters: true,
      }),
    );
  });
  it('creates a model with native handling and no extra role rules', async () => {
    const f = fixture();
    const view = await renderEditor(true);
    const form = screen.getByRole('button', { name: 'Save' }).closest('form')!;
    await view.user.type(within(form).getByRole('textbox', { name: 'Prefix' }), 'personal');
    await view.user.type(screen.getByRole('textbox', { name: 'Model name' }), 'primary');
    expect(screen.getByRole('checkbox', { name: 'Chat completions' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Responses' })).not.toBeChecked();
    expect(screen.getByText('Advanced behavior', { selector: 'strong' })).toBeVisible();
    expect(screen.getByRole('radiogroup', { name: 'Streaming' })).not.toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(f.writes).toHaveLength(1));
    expect(f.writes[0].model_types).toEqual(['chat_completions']);
    expect(f.writes[0].route_strategy).toBe('cache_balanced');
    expect(f.writes[0]).not.toHaveProperty('auto_ignore_unsupported_parameters');
    expect(f.writes[0].role_policy).toEqual({ default_action: 'native', rules: {} });
    await waitFor(() =>
      expect(screen.getByRole('searchbox', { name: 'Search service names' })).toHaveFocus(),
    );
  });

  it('saves custom roles and fallback using the current model revision', async () => {
    const f = fixture();
    const view = await renderEditor();
    await view.user.selectOptions(
      screen.getByRole('combobox', { name: 'Default action for unlisted roles' }),
      'reject',
    );
    await view.user.click(screen.getByRole('radio', { name: 'Always fetch as a stream' }));
    await addRule(view, 'developer', 'system');
    await addRule(view, 'critic', 'user');
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(f.writes).toHaveLength(1));
    expect(f.writes[0]).toMatchObject({
      transport_rule: 'force_stream',
      expected_revision: original.revision,
      role_policy: { default_action: 'reject', rules: { developer: 'system', critic: 'user' } },
    });
    expect(f.writes[0]).not.toHaveProperty('route_strategy');
    expect(view.queryClient.getQueryData(coreKeys.model(user.id, original.id))).toMatchObject({
      route_strategy: original.route_strategy,
      transport_rule: 'force_stream',
      revision: '2',
    });
    await waitFor(() =>
      expect(
        screen.queryByRole('group', { name: 'Message role handling' }),
      ).not.toBeInTheDocument(),
    );
    await view.user.click(screen.getByRole('tab', { name: 'Request adaptation & policies' }));
    expect(screen.getByText('critic')).toBeVisible();
  });

  it('keeps duplicate rule rows editable and prevents saving until corrected', async () => {
    const f = fixture();
    const view = await renderEditor();
    await addRule(view, 'critic', 'user');
    await addRule(view, 'critic', 'assistant');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(
      screen.getByText('This role is already configured in another row. Keep one rule for it.'),
    ).toBeInTheDocument();
    expect(f.writes).toHaveLength(0);
    await view.user.click(screen.getByRole('button', { name: 'Remove rule 2' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('preserves the draft and original CAS revision when the cached model advances', async () => {
    const f = fixture();
    const view = await renderEditor();
    await addRule(view, 'critic', 'user');
    await act(async () => {
      view.queryClient.setQueryData(coreKeys.model(user.id, original.id), {
        ...original,
        revision: '3',
        role_policy: { default_action: 'native', rules: {} },
      });
    });
    expect(screen.getByRole('textbox', { name: 'Role name' })).toHaveValue('critic');
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(f.writes).toHaveLength(1));
    expect(f.writes[0]).toMatchObject({
      expected_revision: original.revision,
      role_policy: { default_action: 'native', rules: { critic: 'user' } },
    });
  });

  it('confirms an unknown save by policy contents without a second PATCH', async () => {
    const f = fixture(async () => {
      throw new TypeError('Failed to fetch');
    });
    const view = await renderEditor();
    await addRule(view, 'developer', 'system');
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('group', { name: 'Message role handling' }),
      ).not.toBeInTheDocument(),
    );
    expect(f.writes).toHaveLength(1);
    await view.user.click(screen.getByRole('tab', { name: 'Request adaptation & policies' }));
    expect(screen.getByText('developer')).toBeVisible();
  });

  it('drops an old account draft and ignores a late save response', async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const f = fixture(() => pending);
    const view = await renderEditor();
    await addRule(view, 'critic', 'user');
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(f.writes).toHaveLength(1));
    view.queryClient.setQueryData(coreKeys.session, null);
    await waitFor(() =>
      expect(
        screen.queryByRole('group', { name: 'Message role handling' }),
      ).not.toBeInTheDocument(),
    );
    await act(async () => {
      finish(json({ ...original, revision: '2', role_policy: f.writes[0].role_policy }));
    });
    await waitFor(() => expect(view.queryClient.getQueryData(coreKeys.session)).toBeNull());
    expect(view.queryClient.getQueryData(coreKeys.model(user.id, original.id))).not.toMatchObject({
      revision: '2',
    });
  });
  it('saves name, strategy and advanced changes in one PATCH and discards a later draft', async () => {
    const f = fixture();
    const view = await renderEditor();
    await view.user.clear(screen.getByRole('textbox', { name: 'Prefix' }));
    await view.user.type(screen.getByRole('textbox', { name: 'Prefix' }), 'changed');
    await view.user.click(screen.getByRole('radio', { name: 'Spread randomly' }));
    await view.user.click(screen.getByRole('switch', { name: 'Try the next source on error' }));
    await view.user.click(
      screen.getByRole('switch', { name: 'Turn tool calls into plain text (chat only)' }),
    );
    await view.user.click(screen.getByRole('radio', { name: 'Always fetch as a stream' }));
    const bar = screen.getByRole('region', { name: 'Unsaved changes (5)' });
    await view.user.click(within(bar).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(f.writes).toHaveLength(1));
    expect(f.writes[0]).toMatchObject({
      expected_revision: '1',
      provider: 'changed',
      route_strategy: 'random',
      silent_retry: !original.silent_retry,
      flatten_tool_calls: true,
      transport_rule: 'force_stream',
    });
    await view.user.click(screen.getByRole('button', { name: 'Edit model' }));
    await view.user.click(screen.getByText('Advanced behavior', { selector: 'strong' }));
    await view.user.clear(screen.getByRole('textbox', { name: 'Prefix' }));
    await view.user.type(screen.getByRole('textbox', { name: 'Prefix' }), 'discard-me');
    await view.user.click(screen.getByRole('radio', { name: 'In order' }));
    await view.user.click(screen.getByRole('switch', { name: 'Try the next source on error' }));
    await view.user.click(
      screen.getByRole('switch', { name: 'Turn tool calls into plain text (chat only)' }),
    );
    await view.user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.getByRole('textbox', { name: 'Prefix' })).toHaveValue('changed');
    expect(screen.getByRole('radio', { name: 'Spread randomly' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Try the next source on error' })).not.toBeChecked();
    expect(
      screen.getByRole('switch', { name: 'Turn tool calls into plain text (chat only)' }),
    ).toBeChecked();
    expect(f.writes).toHaveLength(1);
  });
});

describe('personal model API selection', () => {
  it('preserves saved types, cancels changes, and saves image-only balanced routing', async () => {
    const f = fixture();
    const view = await renderEditor();
    expect(screen.getByRole('checkbox', { name: 'Chat completions' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Responses' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Embeddings' })).toBeChecked();
    await view.user.click(screen.getByRole('checkbox', { name: 'Image generation' }));
    await view.user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(f.writes).toHaveLength(0);
    await view.user.click(screen.getByRole('button', { name: 'Edit model' }));
    expect(screen.getByRole('checkbox', { name: 'Image generation' })).not.toBeChecked();
    await view.user.click(screen.getByRole('checkbox', { name: 'Image generation' }));
    await view.user.click(screen.getByRole('checkbox', { name: 'Chat completions' }));
    await view.user.click(screen.getByRole('checkbox', { name: 'Embeddings' }));
    await view.user.click(screen.getByText('Advanced behavior', { selector: 'strong' }));
    await view.user.click(screen.getByRole('switch', { name: 'Try the next source on error' }));
    expect(
      screen.queryByRole('switch', { name: 'Turn tool calls into plain text (chat only)' }),
    ).not.toBeInTheDocument();
    await view.user.click(screen.getByRole('radio', { name: 'Optimized load balancing' }));
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(f.writes).toHaveLength(1));
    expect(f.writes[0]).toMatchObject({
      model_types: ['images_generations'],
      route_strategy: 'cache_balanced',
      silent_retry: !original.silent_retry,
    });
  });

  it('explains an empty model type selection without saving it', async () => {
    const f = fixture();
    const view = await renderEditor();
    await view.user.click(screen.getByRole('checkbox', { name: 'Chat completions' }));
    await view.user.click(screen.getByRole('checkbox', { name: 'Embeddings' }));
    await view.user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Select at least one model type.')).toBeVisible();
    expect(f.writes).toHaveLength(0);
  });
});
