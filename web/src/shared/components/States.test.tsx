import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { Card } from './States';

it('keeps names supplied on the card or by a heading without naming unrelated panels', () => {
  render(
    <>
      <Card aria-label="Access details">First note</Card>
      <Card className="history" aria-labelledby="requests-title">
        <h2 id="requests-title">Requests</h2>
        Trace details
      </Card>
      <Card>Other information</Card>
    </>,
  );
  expect(screen.getByRole('region', { name: 'Access details' })).toHaveTextContent('First note');
  const history = screen.getByRole('region', { name: 'Requests' });
  expect(history).toHaveClass('card', 'history');
  expect(history).toHaveTextContent('Trace details');
  expect(screen.getAllByRole('region')).toHaveLength(2);
});
