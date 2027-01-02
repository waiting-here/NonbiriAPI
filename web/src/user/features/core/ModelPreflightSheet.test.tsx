import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { ModelPreflightSheet } from './ModelPreflightSheet';
import { usePreflightAction } from './setupReturn';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ModelPreflightSheet and ClientSetupPresets', () => {
  it.each([
    ['another account', '8', true],
    ['a hidden directory', '7', false],
  ] as const)('drops a pending selection on switching to %s', async (_, owner, enabled) => {
    function Directory({ account, active = true }: { account: string; active?: boolean }) {
      const preflight = usePreflightAction(account, active);
      return (
        <>
          <button {...preflight.trigger('example/model', ['embeddings'])}>Check model</button>
          <ModelPreflightSheet {...preflight.sheet} />
        </>
      );
    }
    const requests: AbortSignal[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string, init: RequestInit) => {
        const signal = init.signal!;
        requests.push(signal);
        return new Promise<Response>((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        );
      }),
    );
    const view = await renderWithProviders(<Directory account="7" />, { station: 'user' });
    await view.user.click(screen.getByRole('button', { name: 'Check model' }));
    expect(await screen.findByRole('dialog')).toBeVisible();
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]?.aborted).toBe(false);
    view.rerender(<Directory account={owner} active={enabled} />);
    await waitFor(() => expect(requests[0]?.aborted).toBe(true));
    expect(screen.queryByRole('dialog')).toBeNull();
    view.rerender(<Directory account="7" />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(requests).toHaveLength(1);
  });

  it('rechecks a missing source without generating content or requiring a key display', async () => {
    const modelName = '[公益]example/model';
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = new URL(input, window.location.origin);
        calls.push([init?.method ?? 'GET', url.pathname, url.searchParams.get('model')].join(' '));
        const available = calls.length > 1;
        return Response.json({
          model: modelName,
          scope: 'charity',
          found: true,
          has_caller_key: true,
          feature_enabled: true,
          charity_suspended: false,
          model_enabled: true,
          user_level: 1,
          allowed_levels: [1],
          level_allowed: true,
          pricing_mode: 'per_request',
          required_milli: 0,
          balance_sufficient: true,
          currently_available: available,
          availability: available ? 'available' : 'no_usable_key',
          model_types: ['chat_completions'],
          usable_types: available ? ['chat_completions'] : [],
          requested_type_supported: true,
        });
      }),
    );
    const { user } = await renderWithProviders(
      <ModelPreflightSheet open onClose={vi.fn()} accountId="7" modelName={modelName} />,
      { station: 'user' },
    );
    const checks = within(await screen.findByRole('region', { name: 'Before you call' }));
    expect(await checks.findByText(/No donated key is available/)).toBeVisible();
    expect(checks.getByText('A site API key has been created.')).toBeVisible();
    expect(checks.queryByText(/Create a site API key/)).toBeNull();
    await user.click(checks.getByRole('button', { name: 'Check again' }));
    expect(await checks.findByText('A provider key is available')).toBeVisible();
    expect(checks.queryByText(/No donated key is available/)).toBeNull();
    expect(calls).toEqual(Array(2).fill('GET /api/model-preflight ' + modelName));
  });

  it.each([
    [false, 'not_found', 'Model not found'],
    [true, 'reserve_unconfigured', 'This model has no credit reserve configured.'],
  ] as const)('renders the admission reason %s/%s', async (found, availability, message) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          model: '[公益]example/model',
          scope: 'charity',
          found,
          has_caller_key: false,
          feature_enabled: true,
          charity_suspended: false,
          model_enabled: found,
          user_level: 1,
          allowed_levels: [],
          level_allowed: true,
          pricing_mode: 'per_token',
          required_milli: 0,
          balance_sufficient: false,
          currently_available: false,
          availability,
          model_types: found ? ['chat_completions'] : [],
          usable_types: [],
          requested_type_supported: false,
        }),
      ),
    );
    await renderWithProviders(
      <ModelPreflightSheet open onClose={vi.fn()} accountId="7" modelName="[公益]example/model" />,
      { station: 'user' },
    );
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText(message)).toBeVisible();
    expect(dialog.queryByText('Free request · 0 credit reserve')).not.toBeInTheDocument();
    expect(dialog.queryByRole('link', { name: 'Go to check-in' })).not.toBeInTheDocument();
  });

  it('renders zero-cost preflight checks, recovery links, and 4 client setup presets', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = new URL(input, window.location.origin);
        expect(url.pathname).toBe('/api/model-preflight');
        expect(url.searchParams.get('model')).toBe('[公益]openai/gpt-5.4');
        return Response.json({
          model: '[公益]openai/gpt-5.4',
          scope: 'charity',
          found: true,
          has_caller_key: false,
          feature_enabled: true,
          charity_suspended: false,
          model_enabled: true,
          user_level: 2,
          allowed_levels: [1, 2, 3, 4, 5, 6],
          level_allowed: true,
          pricing_mode: 'per_token',
          required_milli: 2500,
          balance_sufficient: false,
          currently_available: true,
          availability: 'available',
          model_types: ['chat_completions', 'responses'],
          usable_types: ['chat_completions', 'responses'],
          chat_minimum_chars: 20,
          auto_ignore_unsupported_parameters: true,
          requested_type_supported: true,
        });
      }),
    );

    const onClose = vi.fn();
    const view = await renderWithProviders(
      <ModelPreflightSheet
        open
        onClose={onClose}
        accountId="7"
        modelName="[公益]openai/gpt-5.4"
        modelTypes={['chat_completions', 'responses']}
      />,
      { station: 'user' },
    );

    const dialog = within(await screen.findByRole('dialog'));
    expect(
      await dialog.findByText('Create a site API key, then enter it in your client.'),
    ).toBeVisible();
    expect(await dialog.findByText('Unsupported sampling parameters may be ignored')).toBeVisible();
    expect(dialog.getByRole('link', { name: 'Create key' })).toHaveAttribute('href', '/keys');
    expect(dialog.getByText(/Allowed at L2/)).toBeVisible();
    expect(
      dialog.getByText((_, node) => node?.classList.contains('nb-amount') ?? false),
    ).toHaveTextContent('2.5');
    expect(dialog.getByRole('link', { name: 'Go to check-in' })).toHaveAttribute('href', '/');
    expect(dialog.getByText('A provider key is available')).toBeVisible();

    // Switch across all 4 client setup presets.
    expect(dialog.getByText(/API root URL/)).toBeVisible();
    await view.user.click(dialog.getByRole('radio', { name: 'SillyTavern' }));
    expect(dialog.getByText('Custom Endpoint (with /v1)')).toBeVisible();

    await view.user.click(dialog.getByRole('radio', { name: 'Coding & CLI' }));
    expect(dialog.getByText('Responses (/v1/responses) enabled')).toBeVisible();

    await view.user.click(dialog.getByRole('radio', { name: 'cURL & JSON' }));
    expect(dialog.getByRole('button', { name: 'Copy cURL' })).toBeVisible();
    expect(dialog.getByRole('link', { name: 'Open request debugging' })).toHaveAttribute(
      'href',
      `/debug?model=${encodeURIComponent('[公益]openai/gpt-5.4')}&model_type=chat_completions`,
    );
  });
});
