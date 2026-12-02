import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { ModelPreflightSheet } from './ModelPreflightSheet';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ModelPreflightSheet and ClientSetupPresets', () => {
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
    expect(await dialog.findByText('No station API key created yet.')).toBeVisible();
    expect(dialog.getByRole('link', { name: 'Create key' })).toHaveAttribute('href', '/keys');
    expect(dialog.getByText(/Allowed at L2/)).toBeVisible();
    expect(
      dialog.getByText((_, node) => node?.classList.contains('nb-amount') ?? false),
    ).toHaveTextContent('2.5');
    expect(dialog.getByRole('link', { name: 'Go to check-in' })).toHaveAttribute('href', '/');
    expect(dialog.getByText('Usable upstream key available now')).toBeVisible();

    // Switch across all 4 client setup presets.
    expect(dialog.getByText(/API root URL/)).toBeVisible();
    await view.user.click(dialog.getByRole('radio', { name: 'SillyTavern' }));
    expect(dialog.getByText('Custom Endpoint (with /v1)')).toBeVisible();

    await view.user.click(dialog.getByRole('radio', { name: 'Coding & CLI' }));
    expect(dialog.getByText('Responses (/v1/responses) enabled')).toBeVisible();

    await view.user.click(dialog.getByRole('radio', { name: 'cURL & JSON' }));
    expect(dialog.getByRole('button', { name: 'Copy cURL' })).toBeVisible();
    expect(dialog.getByRole('link', { name: 'Open live debug observer' })).toHaveAttribute(
      'href',
      `/debug?model=${encodeURIComponent('[公益]openai/gpt-5.4')}`,
    );
  });
});
