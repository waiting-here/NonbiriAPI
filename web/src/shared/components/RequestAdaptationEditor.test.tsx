import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { RequestAdaptationEditor } from './RequestAdaptationEditor';

function projection(revision = '1', forwardHeaders = ['X-Client']) {
  return {
    revision,
    forward_headers: { mode: 'replace', values: forwardHeaders },
    fixed_headers: { mode: 'replace', values: { 'X-Research': { has_value: true, mask: '••••' } } },
    body_defaults: { mode: 'replace', values: {} },
    body_forced: { mode: 'replace', values: {} },
    native_extension_paths: { mode: 'replace', values: [] },
  };
}

function response(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => vi.unstubAllGlobals());

function cacheTarget(
  mapping: string,
  position = 1,
  defaults_mode = 'inherit',
  has_default = false,
) {
  return {
    binding: 1,
    position,
    connector: mapping === 'unknown' ? 'openai-compatible' : 'ai-sdk-gateway-v4',
    upstream_model: mapping === 'supported' ? 'anthropic/claude-test' : 'test/' + position,
    mapping,
    related: {
      defaults_mode,
      forced_mode: 'inherit',
      native_mode: 'inherit',
      has_default,
      has_forced: false,
      has_native: false,
      excluded: false,
      other_defaults: 1,
    },
  };
}

const cacheControl = () => screen.getByLabelText('Automatic cache default');
const saveAdaptation = () => screen.getByRole('button', { name: 'Save request adaptation' });

async function mountCache(scope: 'binding' | 'charity-model' = 'charity-model') {
  const result = await renderWithProviders(
    <RequestAdaptationEditor
      url="/admin/api/charity-models/8/request-adaptation"
      scope={scope}
      gatewayCacheDefaults
      editable
    />,
    { station: 'admin', role: 'admin' },
  );
  await screen.findByLabelText('Automatic cache default');
  return result.user;
}

describe('Chat cache impact', () => {
  it('shows separate public and protected endpoint defaults, without assuming a single inherited value', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          ...projection(),
          body_defaults: { mode: 'inherit', values: {} },
          cache_impact: {
            targets: [
              {
                ...cacheTarget('unsupported', 1, 'replace', true),
                endpoint_id: '83',
                endpoint_default: '1h',
              },
              {
                ...cacheTarget('supported', 2, 'replace', true),
                endpoint_id: '84',
                endpoint_default: 'protected',
              },
            ],
          },
        }),
      ),
    );
    await renderWithProviders(
      <RequestAdaptationEditor
        scope="personal-model"
        url="/api/models/9/request-adaptation"
        editable
      />,
      { station: 'user', role: 'user' },
    );
    expect(await screen.findByText('Endpoint cache default · 1 hour')).toBeVisible();
    expect(screen.getByText('Endpoint cache default · Protected value')).toBeVisible();
    const source = screen.getByRole('link', { name: 'Review endpoint #83 in a new tab' });
    expect(source).toHaveAttribute('href', '/endpoints/83#request-adaptation');
    expect(source).toHaveAttribute('target', '_blank');
    expect(screen.queryByLabelText('Automatic cache default')).not.toBeInTheDocument();
  });
  it.each([
    [{ type: 'ephemeral' }, '5m'],
    [{ ttl: '5m', type: 'ephemeral' }, '5m'],
    [{ ttl: '1h', type: 'ephemeral' }, '1h'],
    [{ ttl: '1h', type: 'ephemeral', extra: 1 }, 'custom'],
    [{ ttl: '1h', type: 'other' }, 'custom'],
  ] as const)('reads a public marker %j without resending its value', async (value, selected) => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, options?: RequestInit) => {
        if (options?.method === 'PUT')
          bodies.push(JSON.parse(String(options.body)) as Record<string, unknown>);
        return response({
          ...projection(),
          body_defaults: {
            mode: 'replace',
            values: { '/cache_control': { has_value: true, value } },
          },
          cache_impact: { targets: [cacheTarget('unsupported')] },
        });
      }),
    );
    const user = await mountCache();
    expect(cacheControl()).toHaveValue(selected);
    expect(screen.getByText(/will skip every Chat target/)).toBeVisible();
    if (selected !== 'custom') {
      await user.click(screen.getByRole('button', { name: 'Edit as JSON' }));
      expect(cacheControl()).toHaveValue('custom');
      expect(
        screen.getByDisplayValue(JSON.stringify(value, null, 2).replace(/\s+/g, ' ')),
      ).toBeVisible();
    }
    await user.click(saveAdaptation());
    await screen.findByText('Request adaptation saved.');
    expect(bodies).toHaveLength(1);
    expect(bodies[0].body_defaults).toEqual({
      mode: 'replace',
      values: { '/cache_control': { action: 'keep' } },
    });
    expect(bodies[0]).not.toHaveProperty('cache_impact');
    expect(cacheControl()).toHaveValue(selected);
  });

  it('rechecks before enabling, keeps a draft across a target swap, and confirms only after review', async () => {
    let requests = 0,
      saved = false;
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, options?: RequestInit) => {
        requests++;
        if (options?.method === 'PUT') {
          saved = true;
          bodies.push(JSON.parse(String(options.body)) as Record<string, unknown>);
        }
        return response({
          ...projection(saved ? '2' : '1'),
          body_defaults: {
            mode: 'replace',
            values: saved
              ? { '/cache_control': { has_value: true, value: { type: 'ephemeral', ttl: '1h' } } }
              : {},
          },
          cache_impact: { targets: [cacheTarget(requests === 1 ? 'supported' : 'unsupported')] },
        });
      }),
    );
    const user = await mountCache();
    await user.selectOptions(cacheControl(), '1h');
    expect(screen.getByText('Conversion supported')).toBeVisible();
    await user.click(saveAdaptation());
    await screen.findByText(/Targets or inherited settings changed/);
    expect(cacheControl()).toHaveValue('1h');
    expect(screen.getByText('Skipped when added')).toBeVisible();
    expect(bodies).toHaveLength(0);
    await user.click(saveAdaptation());
    await user.click(await screen.findByRole('button', { name: 'Review settings' }));
    expect(bodies).toHaveLength(0);
    await user.click(saveAdaptation());
    await user.click(await screen.findByRole('button', { name: 'Save anyway' }));
    await screen.findByText('Request adaptation saved.');
    expect(bodies).toHaveLength(1);
    expect(bodies[0].body_defaults).toEqual({
      mode: 'replace',
      values: { '/cache_control': { action: 'replace', value: { type: 'ephemeral', ttl: '1h' } } },
    });
    expect(cacheControl()).toHaveValue('1h');
  });

  it('keeps incompatible, unknown, independent and supported candidates distinct on a restricted view', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          ...projection(),
          cache_impact: {
            limited: true,
            targets: [
              cacheTarget('unsupported'),
              cacheTarget('supported', 2),
              cacheTarget('unknown', 3),
              cacheTarget('unsupported', 4, 'replace'),
            ],
          },
        }),
      ),
    );
    const user = await mountCache();
    await user.selectOptions(cacheControl(), '5m');
    for (const text of [
      'Skipped when added',
      'Conversion supported',
      'Provider support unknown',
      'Uses independent defaults',
    ]) {
      expect(screen.getByText(text)).toBeVisible();
    }
    expect(screen.getByText(/Only targets you can view/)).toBeVisible();
    expect(screen.getByText(/Chat targets skipped when adding the cache mark \(1\)/)).toBeVisible();
    await user.click(saveAdaptation());
    await screen.findByText('Save settings that skip some targets?');
    await user.click(screen.getByRole('button', { name: 'Review settings' }));
    expect(cacheControl()).toHaveValue('5m');
  });

  it('clears the last override separately from inheriting other defaults and a parent cache', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, options?: RequestInit) => {
        if (options?.method === 'PUT')
          bodies.push(JSON.parse(String(options.body)) as Record<string, unknown>);
        return response({
          ...projection(),
          body_defaults: {
            mode: 'replace',
            values: bodies.length
              ? {}
              : { '/cache_control': { has_value: true, value: { type: 'ephemeral', ttl: '5m' } } },
          },
          cache_impact: { targets: [cacheTarget('unsupported', 1, 'replace', true)] },
        });
      }),
    );
    const user = await mountCache('binding');
    await user.selectOptions(cacheControl(), 'off');
    expect(screen.getByText(/Pending removal/)).toBeVisible();
    expect(screen.getByText(/also overrides the other parent defaults/)).toBeVisible();
    expect(screen.queryByText('Skipped when added')).not.toBeInTheDocument();
    await user.click(saveAdaptation());
    await screen.findByText('Request adaptation saved.');
    expect(bodies[0].body_defaults).toEqual({
      mode: 'replace',
      values: { '/cache_control': { action: 'clear' } },
    });
    expect(screen.queryByText(/Pending removal/)).not.toBeInTheDocument();
    const group = screen.getByRole('group', { name: 'Body defaults (only when absent)' });
    await user.selectOptions(within(group).getByLabelText('Configuration source'), 'inherit');
    expect(screen.getByText(/From shared model/)).toBeVisible();
    expect(screen.getByText('Skipped when added')).toBeVisible();
    await user.click(saveAdaptation());
    await screen.findByRole('button', { name: 'Save anyway' });
    expect(bodies).toHaveLength(1);
  });
});

describe('RequestAdaptationEditor', () => {
  it.each(['ai-sdk-gateway-v3', 'ai-sdk-gateway-v4'] as const)(
    'keeps a manually entered cache path visible for %s until its value is complete or an explicit TTL is chosen',
    async (connectorType) => {
      let sent: Record<string, unknown> | undefined;
      let saved = false;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, options?: RequestInit) => {
          if (options?.method === 'PUT') {
            sent = JSON.parse(String(options.body)) as Record<string, unknown>;
            saved = true;
          }
          return response(
            saved
              ? {
                  ...projection(),
                  body_defaults: {
                    mode: 'replace',
                    values: { '/cache_control': { has_value: true, mask: '••••' } },
                  },
                }
              : projection(),
          );
        }),
      );
      const view = await renderWithProviders(
        <RequestAdaptationEditor
          url="/api/endpoints/11/request-adaptation"
          scope="endpoint"
          connectorType={connectorType}
          editable
        />,
        { station: 'user', role: 'user' },
      );
      const defaults = await screen.findByRole('group', {
        name: 'Default parameters (when absent)',
      });
      await view.user.click(within(defaults).getByRole('button', { name: 'Add field' }));
      const path = within(defaults).getByRole('textbox', { name: 'Header or path' });
      await view.user.type(path, '/cache_control');
      expect(path).toHaveValue('/cache_control');
      expect(screen.getByLabelText('Automatic cache default')).toHaveValue('custom');
      await view.user.selectOptions(within(defaults).getByLabelText('Edit'), 'clear');
      expect(screen.getByLabelText('Automatic cache default')).toHaveValue('custom');
      await view.user.selectOptions(within(defaults).getByLabelText('Edit'), 'replace');
      const value = within(defaults).getByRole('textbox', { name: 'Value' });
      await view.user.click(value);
      await view.user.paste('{ "type": "ephemeral", "ttl": "1h" }');
      expect(value).toBeInTheDocument();
      await view.user.click(screen.getByRole('button', { name: 'Save request rewriting' }));
      await screen.findByText('Request rewriting saved.');
      expect(sent?.body_defaults).toEqual({
        mode: 'replace',
        values: {
          '/cache_control': { action: 'replace', value: { type: 'ephemeral', ttl: '1h' } },
        },
      });
      await view.user.click(within(defaults).getByRole('button', { name: 'Add field' }));
      await view.user.type(
        within(defaults).getByRole('textbox', { name: 'Header or path' }),
        '/cache_control',
      );
      await view.user.selectOptions(screen.getByLabelText('Automatic cache default'), '5m');
      expect(within(defaults).queryByRole('textbox', { name: 'Value' })).not.toBeInTheDocument();
      await view.user.click(screen.getByRole('button', { name: 'Save request rewriting' }));
      await screen.findByText('Request rewriting saved.');
      expect(sent?.body_defaults).toEqual({
        mode: 'replace',
        values: {
          '/cache_control': { action: 'replace', value: { type: 'ephemeral', ttl: '5m' } },
        },
      });
    },
  );
  it.each(['5m', '1h'] as const)(
    'sets the Gateway cache default to %s without JSON editing and clears it explicitly',
    async (ttl) => {
      const bodies: Record<string, unknown>[] = [];
      let saved = false;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, options?: RequestInit) => {
          const current = projection();
          current.body_defaults.values = { '/temperature': { has_value: true, mask: '••••' } };
          if (options?.method === 'PUT') {
            bodies.push(JSON.parse(String(options.body)) as Record<string, unknown>);
            saved = true;
          }
          if (saved) {
            current.body_defaults.values = {
              ...current.body_defaults.values,
              '/cache_control': { has_value: true, mask: '••••' },
            };
          }
          return response(current);
        }),
      );
      const view = await renderWithProviders(
        <RequestAdaptationEditor
          url="/admin/api/charity-models/8/request-adaptation"
          scope="charity-model"
          gatewayCacheDefaults
          editable
        />,
        { station: 'admin', role: 'admin' },
      );
      const cache = await screen.findByLabelText('Automatic cache default');
      expect(screen.getByRole('heading', { name: 'Request adaptation' })).toBeVisible();
      expect(screen.getByText('Save these changes separately from model settings.')).toBeVisible();
      expect(cache).toHaveValue('off');
      await view.user.selectOptions(cache, ttl);
      await view.user.click(screen.getByRole('button', { name: 'Save request adaptation' }));
      await screen.findByText('Request adaptation saved.');
      expect(bodies[0].body_defaults).toEqual({
        mode: 'replace',
        values: {
          '/temperature': { action: 'keep' },
          '/cache_control': { action: 'replace', value: { type: 'ephemeral', ttl } },
        },
      });
      expect(screen.getByLabelText('Automatic cache default')).toHaveValue('keep');
      await view.user.click(screen.getByRole('button', { name: 'Save request adaptation' }));
      await waitFor(() => expect(bodies).toHaveLength(2));
      expect(
        (bodies[1].body_defaults as { values: Record<string, unknown> }).values['/cache_control'],
      ).toEqual({ action: 'keep' });
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Save request adaptation' })).toBeEnabled(),
      );
      await view.user.selectOptions(screen.getByLabelText('Automatic cache default'), 'off');
      expect(screen.queryByText('Request adaptation saved.')).not.toBeInTheDocument();
      await view.user.click(screen.getByRole('button', { name: 'Save request adaptation' }));
      await waitFor(() => expect(bodies).toHaveLength(3));
      expect(
        (bodies[2].body_defaults as { values: Record<string, unknown> }).values['/cache_control'],
      ).toEqual({ action: 'clear' });
    },
  );

  it('retains a chosen Gateway TTL after failure and preserves inherited binding defaults until overridden', async () => {
    let fail = true;
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, options?: RequestInit) => {
        if (options?.method === 'PUT') {
          bodies.push(JSON.parse(String(options.body)) as Record<string, unknown>);
          if (fail)
            return new Response(
              JSON.stringify({ error: { code: 'invalid_request', message: 'Rejected' } }),
              { status: 400, headers: { 'Content-Type': 'application/json' } },
            );
        }
        return response({
          ...projection(),
          body_defaults: { mode: 'inherit', values: {} },
          effective: {
            ...projection('1/1'),
            body_defaults: {
              mode: 'replace',
              values: { '/cache_control': { has_value: true, mask: '••••' } },
              source: 'charity_model',
            },
          },
        });
      }),
    );
    const view = await renderWithProviders(
      <RequestAdaptationEditor
        url="/admin/api/charity-models/8/bindings/31/request-adaptation"
        scope="binding"
        connectorType="ai-sdk-gateway-v3"
        editable
      />,
      { station: 'admin', role: 'admin' },
    );
    await screen.findByText(/The cache default inherits with the body defaults/);
    expect(screen.getByLabelText('Automatic cache default')).toBeDisabled();
    await view.user.click(screen.getByRole('button', { name: 'Save request adaptation' }));
    await screen.findByText(/Could not save request adaptation/);
    expect(bodies[0].body_defaults).toEqual({ mode: 'inherit', values: {} });
    const defaults = screen.getByRole('group', { name: 'Body defaults (only when absent)' });
    await view.user.selectOptions(
      within(defaults).getByLabelText('Configuration source'),
      'replace',
    );
    await view.user.selectOptions(screen.getByLabelText('Automatic cache default'), '1h');
    await view.user.click(screen.getByRole('button', { name: 'Save request adaptation' }));
    await screen.findByText(/Could not save request adaptation/);
    expect(screen.getByLabelText('Automatic cache default')).toHaveValue('1h');
    expect(bodies[1].body_defaults).toEqual({
      mode: 'replace',
      values: { '/cache_control': { action: 'replace', value: { type: 'ephemeral', ttl: '1h' } } },
    });
    fail = false;
    await view.user.click(screen.getByRole('button', { name: 'Save request adaptation' }));
    await screen.findByText('Request adaptation saved.');
  });

  it('shows the Gateway cache control read-only in Chinese without exposing the saved value', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          ...projection(),
          body_defaults: {
            mode: 'replace',
            values: { '/cache_control': { has_value: true, mask: '••••' } },
          },
        }),
      ),
    );
    await renderWithProviders(
      <RequestAdaptationEditor
        url="/api/steward/charity-models/8/bindings/31/request-adaptation"
        scope="binding"
        connectorType="ai-sdk-gateway-v3"
        editable={false}
      />,
      { station: 'user', role: 'level4', locale: 'zh' },
    );
    const control = await screen.findByLabelText('自动缓存默认值');
    expect(control).toBeDisabled();
    expect(control).toHaveValue('keep');
    expect(screen.queryByRole('textbox', { name: '值' })).not.toBeInTheDocument();
  });

  it('sends keep for hidden values and JSON for a forced output limit', async () => {
    let sent: Record<string, unknown> | undefined;
    const fetch = vi.fn(async (_url: string, options?: RequestInit) => {
      if (options?.method === 'PUT') {
        sent = JSON.parse(String(options.body)) as Record<string, unknown>;
        expect(new Headers(options.headers).get('Idempotency-Key')).toMatch(
          /^[A-Za-z0-9_-]{22,128}$/,
        );
        return response(projection('2'));
      }
      return response(projection());
    });
    vi.stubGlobal('fetch', fetch);
    const rendered = await renderWithProviders(
      <RequestAdaptationEditor
        url="/api/endpoints/11/request-adaptation"
        scope="endpoint"
        connectorType="openai-compatible"
        editable
      />,
      { station: 'user', role: 'user' },
    );
    const forced = await screen.findByRole('group', { name: 'Fixed parameters (always override)' });
    expect(screen.queryByLabelText('Automatic cache default')).not.toBeInTheDocument();
    await rendered.user.click(within(forced).getByRole('button', { name: 'Add field' }));
    await rendered.user.type(
      within(forced).getByRole('textbox', { name: 'Header or path' }),
      '/max_tokens',
    );
    await rendered.user.type(within(forced).getByRole('textbox', { name: 'Value' }), '333');
    await rendered.user.click(screen.getByRole('button', { name: 'Save request rewriting' }));
    await waitFor(() => expect(sent).toBeDefined());
    expect(sent?.expected_revision).toBe('1');
    expect(
      (sent?.fixed_headers as { values: Record<string, unknown> }).values['X-Research'],
    ).toEqual({ action: 'keep' });
    expect(
      (sent?.body_forced as { values: Record<string, unknown> }).values['/max_tokens'],
    ).toEqual({ action: 'replace', value: 333 });
    expect(screen.getByText('Request rewriting saved.')).toBeInTheDocument();
    const forwarded = screen.getByRole('group', { name: 'Allowed client headers' });
    await rendered.user.type(within(forwarded).getByRole('textbox'), '\nX-Other');
    expect(screen.queryByText('Request rewriting saved.')).not.toBeInTheDocument();
  });

  it('renders an inherited read-only connection projection without revealing values', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          ...projection('3'),
          forward_headers: { mode: 'inherit', values: [] },
          fixed_headers: { mode: 'inherit', values: {} },
          body_defaults: { mode: 'inherit', values: {} },
          body_forced: { mode: 'inherit', values: {} },
          native_extension_paths: { mode: 'inherit', values: [] },
          effective: {
            ...projection('2/3'),
            fixed_headers: { ...projection().fixed_headers, source: 'charity_model' },
          },
        }),
      ),
    );
    await renderWithProviders(
      <RequestAdaptationEditor
        url="/api/steward/charity-models/8/bindings/31/request-adaptation"
        scope="binding"
        connectorType="anthropic-compatible"
        editable={false}
      />,
      { station: 'user', role: 'level4' },
    );
    expect(await screen.findByText('This setting is read-only for your role.')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Save request adaptation' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('configured-secret')).not.toBeInTheDocument();
    expect(screen.getAllByText('Inherited from the charity model').length).toBeGreaterThan(0);
  });

  it('keeps unsaved fields when the language changes without reloading the projection', async () => {
    let getCount = 0;
    const fetch = vi.fn(async (_url: string, options?: RequestInit) => {
      if (options?.method === 'PUT') throw new Error('Unexpected save');
      getCount += 1;
      return response(getCount === 1 ? projection() : projection('2', ['X-Authoritative']));
    });
    vi.stubGlobal('fetch', fetch);
    const rendered = await renderWithProviders(
      <RequestAdaptationEditor
        url="/api/endpoints/11/request-adaptation"
        scope="endpoint"
        connectorType="openai-compatible"
        editable
      />,
      { station: 'user', role: 'user' },
    );

    const forwardedHeaders = () =>
      within(screen.getByRole('group', { name: 'Allowed client headers' })).getByRole('textbox');
    await screen.findByRole('group', { name: 'Allowed client headers' });
    const headers = forwardedHeaders();
    await rendered.user.clear(headers);
    await rendered.user.type(headers, 'X-Dirty');
    const fixed = screen.getByRole('group', { name: 'Headers added to requests' });
    await rendered.user.selectOptions(
      within(fixed).getByRole('combobox', { name: 'Edit' }),
      'replace',
    );
    const secret = within(fixed).getByLabelText('Value');
    await rendered.user.type(secret, 'unsaved-secret');
    await rendered.i18n.changeLanguage('zh-CN');

    expect(await screen.findByRole('heading', { name: '请求改写' })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(headers).toHaveValue('X-Dirty');
    expect(secret).toHaveValue('unsaved-secret');
    expect(screen.getByRole('button', { name: '保存请求改写' })).toBeEnabled();
  });

  it('marks a failed manual refresh stale and keeps saving blocked until refresh succeeds', async () => {
    let getCount = 0;
    const fetch = vi.fn(async (_url: string, options?: RequestInit) => {
      if (options?.method === 'PUT') return response(projection('2'));
      getCount += 1;
      if (getCount === 2) throw new Error('Offline');
      return response(getCount === 1 ? projection() : projection('3', ['X-Authoritative']));
    });
    vi.stubGlobal('fetch', fetch);
    const rendered = await renderWithProviders(
      <RequestAdaptationEditor
        url="/api/endpoints/11/request-adaptation"
        scope="endpoint"
        connectorType="openai-compatible"
        editable
      />,
      { station: 'user', role: 'user' },
    );

    const forwardedHeaders = () =>
      within(screen.getByRole('group', { name: 'Allowed client headers' })).getByRole('textbox');
    await screen.findByRole('group', { name: 'Allowed client headers' });
    const headers = forwardedHeaders();
    await rendered.user.clear(headers);
    await rendered.user.type(headers, 'X-Dirty');
    await rendered.user.click(screen.getByRole('button', { name: 'Refresh configuration' }));
    await rendered.user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Refresh configuration',
      }),
    );

    expect(
      await screen.findByText(
        'The displayed settings could not be refreshed and may be stale. Refresh successfully before saving.',
      ),
    ).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save request rewriting' });
    expect(save).toBeDisabled();

    await rendered.user.click(screen.getByRole('button', { name: 'Refresh configuration' }));
    await waitFor(() => expect(screen.getAllByRole('textbox')[0]).toHaveValue('X-Authoritative'));
    expect(screen.getByRole('button', { name: 'Save request rewriting' })).toBeEnabled();
  });

  it.each(['invalid_json', 'invalid_dto'] as const)(
    'blocks a retry after a successful save response with %s until authoritative refresh',
    async (failure) => {
      let getCount = 0;
      const fetch = vi.fn(async (_url: string, options?: RequestInit) => {
        if (options?.method === 'PUT') {
          return failure === 'invalid_json'
            ? new Response('{', {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              })
            : response(projection('invalid-revision'));
        }
        getCount += 1;
        return response(getCount === 1 ? projection() : projection('3', ['X-Authoritative']));
      });
      vi.stubGlobal('fetch', fetch);
      const rendered = await renderWithProviders(
        <RequestAdaptationEditor
          url="/api/endpoints/11/request-adaptation"
          scope="endpoint"
          connectorType="openai-compatible"
          editable
        />,
        { station: 'user', role: 'user' },
      );

      await rendered.user.click(
        await screen.findByRole('button', { name: 'Save request rewriting' }),
      );
      expect(
        await screen.findByText('The save outcome is uncertain. Refresh before trying again.'),
      ).toBeInTheDocument();
      const save = screen.getByRole('button', { name: 'Save request rewriting' });
      expect(save).toBeDisabled();

      await rendered.user.click(screen.getByRole('button', { name: 'Refresh configuration' }));
      await waitFor(() =>
        expect(
          within(screen.getByRole('group', { name: 'Allowed client headers' })).getByRole(
            'textbox',
          ),
        ).toHaveValue('X-Authoritative'),
      );
      expect(screen.getByRole('button', { name: 'Save request rewriting' })).toBeEnabled();
    },
  );
});
