import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { loanReceipt } from '../../../test/fixtures/loans';
import { LoanFacts } from './LoanDetails';

describe('loan fact projections', () => {
  it('shows the five owner amounts in order and retains management evidence separately', async () => {
    const loan = loanReceipt();
    const view = await renderWithProviders(<LoanFacts loan={loan} projection="owner" />, {
      station: 'user',
    });
    const fields = Array.from(view.container.querySelectorAll('.loan-facts > div'));
    expect(fields.map((field) => field.querySelector('dt')?.textContent)).toEqual([
      'Principal',
      'Fee',
      'Game credits received',
      'Interest',
      'General credits deducted',
    ]);
    expect(fields.map((field) => field.querySelector('dd')?.textContent)).toEqual([
      '10,000',
      '1,000',
      '9,000',
      '3,000',
      '13,000',
    ]);
    expect(view.container).not.toHaveTextContent(/coefficient|before|after|\(|\)/i);
    view.rerender(<LoanFacts loan={loan} projection="management" />);
    expect(screen.getByText('Disbursement coefficient A')).toBeVisible();
    expect(screen.getByText('Repayment coefficient B')).toBeVisible();
    const balances = screen.getByText('General credits: before → after').closest('div')!;
    expect(balances).toHaveTextContent('0 → -13,000');
    view.rerender(
      <LoanFacts
        loan={{ ...loan, game_before: '9999999999999999.123', game_after: '10000000000008999.123' }}
        projection="management"
      />,
    );
    expect(screen.getByText('Game credits: before → after').closest('div')).toHaveTextContent(
      '9,999,999,999,999,999.123 → 10,000,000,000,008,999.123',
    );
  });
});
