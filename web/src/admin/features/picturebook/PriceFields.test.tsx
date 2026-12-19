import { useState } from 'react';
import { fireEvent, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { PriceFields } from './PriceFields';
import type { PriceDraft } from './prices';

function Editor({ tiers = false }: { tiers?: boolean }) {
  const catalog = tiers
    ? [
        { tier: 'current', paper: '1', brush: '0' },
        { tier: 'legacy', paper: '0', brush: '1' },
      ]
    : [];
  const [prices, setPrices] = useState<PriceDraft>({
    paper: '1',
    brush: '0',
    fallback: 'default',
    tiers: catalog,
    sizes: [{ width: '512', height: '512', paper: '2', brush: '0' }],
  });
  return (
    <PriceFields
      model={{
        pricing: {
          default: { paper: '1', brush: '0' },
          fallback: 'default',
          tiers: catalog,
          sizes: [],
        },
      }}
      value={prices}
      onChange={setPrices}
    />
  );
}

it('keeps the optional price panel open after removing its last active override', async () => {
  const view = await renderWithProviders(<Editor />, { station: 'admin', role: 'admin' });
  const remove = screen.getByRole('button', { name: 'Remove size price 1' });
  const panel = remove.closest('details');
  expect(panel).toHaveAttribute('open');
  await view.user.click(remove);
  expect(panel).toHaveAttribute('open');
  await view.user.click(screen.getByText(/0 tiers, 0 exact sizes/));
  expect(panel).not.toHaveAttribute('open');
});

it('keeps a saved legacy tier selectable after a duplicate choice', async () => {
  const view = await renderWithProviders(<Editor tiers />, { station: 'admin', role: 'admin' });
  const tier = screen.getByLabelText('Price tier 2');
  await view.user.selectOptions(tier, 'current');
  expect(tier).toHaveAccessibleDescription(/tier price 1/i);
  await view.user.selectOptions(tier, 'legacy');
  expect(tier).toHaveValue('legacy');
  expect(tier).not.toHaveAttribute('aria-invalid', 'true');
});

it('preserves the exact price, rejects a dimension rounded to 512, and accepts zero on either side', async () => {
  const view = await renderWithProviders(<Editor />, { station: 'admin', role: 'admin' });
  const main = screen.getByLabelText('Sketch paper per image');
  const pasted = '1701411834604692317316873037158841057280';
  await view.user.clear(main);
  await view.user.paste(pasted);
  expect(main).toHaveValue(pasted);
  expect(main).toHaveAccessibleDescription(/170141183460469231731687303715884105/);
  await view.user.clear(main);
  await view.user.type(main, '0');
  expect(main).toHaveAccessibleDescription(/both be zero/i);
  const brush = screen.getByLabelText('Brushes per image');
  await view.user.clear(brush);
  await view.user.type(brush, '1');
  expect(main).not.toHaveAttribute('aria-invalid', 'true');
  expect(brush).not.toHaveAttribute('aria-invalid', 'true');
  const width = screen.getByLabelText('Price width 1');
  await view.user.clear(width);
  // user-event normalizes number inputs through Number() before React receives the text.
  fireEvent.change(width, { target: { value: '511.9999999999999999' } });
  expect((width as HTMLInputElement).value).toBe('511.9999999999999999');
  expect(width).toHaveAccessibleDescription(/65,?536/);
  await view.user.clear(width);
  await view.user.type(width, '512');
  expect(width).not.toHaveAttribute('aria-invalid', 'true');
});
