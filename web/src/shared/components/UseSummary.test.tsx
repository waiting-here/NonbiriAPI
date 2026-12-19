import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { DonationStatusBadge } from './UseSummary';

describe('donation end labels', () => {
  it.each([
    ['withdrawn', 'Donation withdrawn'],
    ['terminated', 'Donation terminated'],
  ])('shows a consistent %s on a complete donation', async (reason, label) => {
    await renderWithProviders(
      <DonationStatusBadge status="deleted" endReasons={[reason, reason]} />,
      { station: 'user' },
    );
    expect(screen.getByText(label)).toBeVisible();
  });

  it.each([
    { reasons: undefined },
    { reasons: [] },
    { reasons: ['terminated', null] },
    { reasons: ['withdrawn', 'terminated'] },
    { reasons: ['account_deleted'] },
    { reasons: ['member_removed', 'withdrawn'] },
  ])('avoids inferring a cause from $reasons', async ({ reasons }) => {
    await renderWithProviders(<DonationStatusBadge status="deleted" endReasons={reasons} />, {
      station: 'user',
    });
    expect(screen.getByText('Donation ended')).toBeVisible();
  });

  it('preserves the donation status even when a key has ended', async () => {
    await renderWithProviders(
      <DonationStatusBadge status="expired" endReasons={['terminated']} />,
      { station: 'user' },
    );
    expect(screen.getByText('Expired')).toBeVisible();
  });
});
