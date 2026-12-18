import { useQuery } from '@tanstack/react-query';
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ApiError } from '@shared/query/http';
import { renderWithProviders } from '../../../../test/unit/support';
import { DonationDetailState } from './DonationDetailState';

it('keeps a stale editor on a temporary error but hides it when the donation is unavailable', async () => {
  const read = vi
    .fn<() => Promise<string>>()
    .mockRejectedValueOnce(new ApiError('network_error', 'Interrupted', 0))
    .mockRejectedValueOnce(new ApiError('not_found', 'Not found', 404))
    .mockResolvedValueOnce('Updated');
  function Detail() {
    const query = useQuery({
      queryKey: ['donation', '7'],
      initialData: 'Original',
      queryFn: read,
      retry: false,
      staleTime: 0,
    });
    return (
      <DonationDetailState query={query}>
        {(description) => <input aria-label="Note" defaultValue={description} />}
      </DonationDetailState>
    );
  }
  const { user } = await renderWithProviders(<Detail />, { station: 'user' });
  await screen.findByRole('alert');
  expect(screen.getByDisplayValue('Original')).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText('You cannot view this donation right now');
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByDisplayValue('Updated')).toBeEnabled();
  expect(read).toHaveBeenCalledTimes(3);
});
