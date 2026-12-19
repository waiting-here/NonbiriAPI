import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { numberedPage } from '../../../../test/e2e/numbered-fixtures';
import { renderWithProviders } from '../../../../test/unit/support';
import { ChannelBindingPresets } from './ChannelBindingPresets';

const channel = {
  channel_id: `mch_${'A'.repeat(22)}`,
  name: 'Reef service',
  connector_type: 'openai-compatible',
  base_url: 'https://reef.example.test/v1',
  enabled: true,
  state: 'active',
  channel_revision: '1',
  preset_revision: '0',
  mapping_count: '0',
};

async function openList(search: string) {
  const requests: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        'https://example.test',
      );
      requests.push(url);
      if (url.pathname !== '/admin/api/charity-binding-presets')
        return new Response('', { status: 404 });
      return Response.json(numberedPage([channel], url.searchParams));
    }),
  );
  const view = await renderWithProviders(
    <ChannelBindingPresets role="admin" accountId="admin:one" />,
    { station: 'admin', role: 'admin', route: '/charity/channel-presets?' + search },
  );
  return { user: view.user, requests };
}

describe('channel preset links', () => {
  it('requires an explicit search and state instead of choosing the first value', async () => {
    const { user, requests } = await openList('q=reef&q=cove&state=retired&state=all');
    const query = screen.getByRole('searchbox', { name: 'Search channels' });
    const state = screen.getByRole('combobox', { name: 'Status' });
    expect(query).toHaveAccessibleDescription(/more than once/);
    expect(state).toHaveAccessibleDescription(/invalid option/);
    await user.selectOptions(state, 'all');
    expect(requests).toHaveLength(0);
    await user.type(query, 'reef{Enter}');
    await screen.findByText(channel.name);
    expect(requests.length).toBeGreaterThan(0);
    for (const { searchParams } of requests) {
      expect(searchParams.getAll('q')).toEqual(['reef']);
      expect(searchParams.getAll('state')).toEqual(['all']);
    }
  });

  it('preserves the search when replacing an obsolete status', async () => {
    const { user, requests } = await openList('q=reef&state=old');
    expect(screen.getByRole('searchbox')).toHaveValue('reef');
    expect(requests).toHaveLength(0);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'active');
    await screen.findByText(channel.name);
    expect(requests[0]?.searchParams.get('q')).toBe('reef');
    expect(requests[0]?.searchParams.get('state')).toBe('active');
  });

  it('opens a single channel with empty optional filters', async () => {
    const { requests } = await openList(`q=&state=&preset_channel=${channel.channel_id}`);
    await waitFor(() =>
      expect(requests.some((r) => r.pathname.endsWith('/' + channel.channel_id))).toBe(true),
    );
    expect(requests[0]?.searchParams.get('state')).toBe('active');
    expect(screen.getByRole('button', { name: 'Back to channels' })).toBeVisible();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it('explains that the selected channel is not on this page', async () => {
    const { requests, user } = await openList(`q=reef&preset_channel=mch_${'B'.repeat(21)}A`);
    const warning = await screen.findByRole('alert');
    expect(warning).toHaveTextContent(/missing from this page/);
    expect(requests.every((r) => r.pathname.endsWith('/charity-binding-presets'))).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.getByRole('searchbox')).toHaveValue('reef');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the list usable without opening a preset from an ambiguous link', async () => {
    const { user, requests } = await openList(
      `q=reef&state=all&preset_channel=${channel.channel_id}&preset_channel=other`,
    );
    await screen.findByText(channel.name);
    expect(screen.getByRole('alert')).toHaveTextContent(/more than one channel/);
    await user.click(screen.getByRole('button', { name: 'Clear selection' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByRole('searchbox')).toHaveValue('reef');
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('all');
    expect(requests.every((r) => r.pathname.endsWith('/charity-binding-presets'))).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Configure preset' }));
    await waitFor(() =>
      expect(requests.some((r) => r.pathname.endsWith('/' + channel.channel_id))).toBe(true),
    );
  });
});
