import { useState } from 'react';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { CloudflareProxyField, CloudflareProxySummary } from './CloudflareProxyField';
import type { CloudflareProxyMode } from '@shared/cloudflareProxy';

function Editor({ mode }: { mode?: CloudflareProxyMode }) {
  const [enabled, setEnabled] = useState(true);
  return (
    <>
      <CloudflareProxyField enabled={enabled} mode={mode} onChange={setEnabled} />
      {mode && (
        <dl>
          <CloudflareProxySummary enabled={enabled} mode={mode} />
        </dl>
      )}
    </>
  );
}
describe('Cloudflare forwarding status', () => {
  it.each([
    [
      'direct',
      'On, but no forwarding service is configured. Model calls, model lists and key checks go directly to the provider.',
      'Off. Calls to this model go directly to the provider. This switch does not affect model lists or key checks.',
    ],
    [
      'legacy',
      'On. Calls to this model use matching legacy routes. Model lists and key checks use matching routes even when this switch is off.',
      'Off. Calls to this model go directly to the provider. Model lists and key checks still use matching legacy routes.',
    ],
    [
      'worker',
      'On. Calls to this model use the Cloudflare Worker. Model lists and key checks use it even when this switch is off.',
      'Off. Calls to this model go directly to the provider. Model lists and key checks still use the Cloudflare Worker.',
    ],
    [
      undefined,
      'When on, model calls use forwarding if configured. This switch does not affect model lists or key checks.',
      'Off. Calls to this model go directly to the provider. This switch does not affect model lists or key checks.',
    ],
  ] as const)('reports %s mode separately from the switch', async (mode, on, off) => {
    const view = await renderWithProviders(<Editor mode={mode} />, { station: 'user' });
    const toggle = screen.getByRole('switch', { name: 'Cloudflare forwarding' });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription(on);
    if (mode) expect(screen.getByRole('definition')).toHaveTextContent(on);
    await view.user.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(off);
    if (mode) expect(screen.getByRole('definition')).toHaveTextContent(off);
  });
});
