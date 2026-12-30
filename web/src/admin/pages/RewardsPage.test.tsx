import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { RewardsPage } from './RewardsPage';

function fixture(extra = 0, history?: (params: URLSearchParams) => unknown) {
  const writes: { key: string | null; body: string }[] = [];
  const reply = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith('/session')) return reply({ admin: { username: 'fixture-admin' } });
      if (path.endsWith('/time-context')) return reply({ mode: 'site', offset_minutes: 0 });
      if (path.endsWith('/assets'))
        return reply([
          {
            id: 'general',
            name: '通用积分',
            name_en: 'General credits',
            group: 'credits',
            precision: 3,
            maximum: '9000000000000',
          },
          ...Array.from({ length: extra }, (_, i) => ({
            id: 'fixture:' + i,
            name: '邮票' + i,
            name_en: 'Stamp ' + i,
            precision: 0,
            maximum: '9007199254740993',
            group: 'items',
          })),
        ]);
      if (path.endsWith('/preview')) return reply({ matched: 2, banned: 0, at: 1800000000 });
      if (path.endsWith('/create')) {
        writes.push({
          key: new Headers(init?.headers).get('Idempotency-Key'),
          body: String(init?.body),
        });
        if (writes.length === 1) throw new TypeError('Disconnected');
        return reply({
          ...JSON.parse(String(init?.body)),
          id: 'rw_abcdefghijklmnopqrstuv',
          revision: 1,
          claimed: 0,
          matched: 2,
          skipped: 0,
          pending: 0,
          failed: 0,
          created_at: 1800000001,
        });
      }
      const url = new URL(path, window.location.origin);
      if (history && url.pathname === '/admin/api/rewards') return reply(history(url.searchParams));
      return reply({ items: [], next_cursor: '' });
    }),
  );
  return writes;
}
async function openEditor() {
  const view = await renderWithProviders(<RewardsPage />, {
    station: 'admin',
    route: '/rewards',
    role: 'admin',
  });
  fireEvent.change(await screen.findByLabelText('Reward name'), {
    target: { value: 'Welcome bonus' },
  });
  fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '1.010' } });
  return view.user;
}
describe('reward management', () => {
  it('opens a direct code link with the code form selected', async () => {
    fixture();
    await renderWithProviders(<RewardsPage />, {
      station: 'admin',
      route: '/rewards?form=code',
      role: 'admin',
    });
    expect(await screen.findByRole('tab', { name: 'Redemption code' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
  it.each(['form', 'filter'])(
    'keeps the reserved filter and draft when the %s is changed first in a single render',
    async (first) => {
      const writes = fixture();
      const user = await openEditor();
      const tab = screen.getByRole('tab', { name: 'Redemption code' });
      const broadcast = screen.getByRole('tab', { name: 'Site-wide reward' });
      await user.click(tab);
      fireEvent.change(screen.getByLabelText('Reward name'), { target: { value: 'Invite' } });
      await user.click(broadcast);
      const reserved = screen.getByRole('switch', { name: 'With reserved funds only' });
      act(() => {
        for (const control of first === 'form' ? [tab, reserved] : [reserved, tab]) control.click();
      });
      await waitFor(() => expect(reserved).toBeChecked());
      expect(tab).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByLabelText('Reward name')).toHaveValue('Invite');
      await user.click(broadcast);
      expect(screen.getByLabelText('Reward name')).toHaveValue('Welcome bonus');
      expect(reserved).toBeChecked();
      expect(writes).toHaveLength(0);
    },
  );

  const campaign = {
    id: 'rw_abcdefghijklmnopqrstuv',
    title: 'Earlier broadcast',
    kind: 'broadcast',
    enabled: true,
    conditions: { op: 'all' },
    rewards: [{ asset: 'general', quantity: '10' }],
    claimed: 1,
    matched: 1,
    skipped: 0,
    pending: 0,
    failed: 0,
    revision: 1,
    created_at: 1800000000,
  };

  it('keeps each delivery count with its label and shows the remaining code quota', async () => {
    const writes = fixture(0, () => ({
      items: [
        { ...campaign, pending: 3, skipped: 2, matched: 6 },
        {
          ...campaign,
          id: 'rw_0000000000000000000002',
          kind: 'code',
          title: 'Earlier code',
          code: 'SPRING',
          quota: 1234,
          claimed: 234,
        },
      ],
      next_cursor: '',
    }));
    await openEditor();
    await screen.findByText(campaign.title);
    for (const label of ['1 recipient', 'Pending 3', 'Failed 0', 'Skipped 2', 'Remaining 1,000'])
      expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByText('234 recipients / 1,234')).toBeVisible();
    expect(writes).toHaveLength(0);
  });

  it('distinguishes an empty filter or page from an empty history without changing drafts', async () => {
    const writes = fixture(0, (params) => {
      if (params.get('kind') === 'code' || params.get('reserved') || params.get('cursor'))
        return { items: [], next_cursor: '' };
      return { items: [campaign], next_cursor: 'next' };
    });
    const user = await openEditor();
    await screen.findByText(campaign.title);
    await user.click(screen.getByRole('radio', { name: 'Redemption code' }));
    expect(await screen.findByText('No matching rewards')).toBeVisible();
    expect(screen.queryByText('No rewards yet')).not.toBeInTheDocument();
    const reserved = screen.getByRole('switch', { name: 'With reserved funds only' });
    await user.click(reserved);
    await user.click(await screen.findByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText(campaign.title)).toBeVisible();
    expect(reserved).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'All' })).toBeChecked();
    expect(document.getElementById('reward-history')).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('No rewards on this page')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText(campaign.title)).toBeVisible();
    expect(screen.getByLabelText('Reward name')).toHaveValue('Welcome bonus');
    expect(writes).toHaveLength(0);
  });

  it('keeps separate drafts and retains the full set of rules when switching AND to OR', async () => {
    fixture();
    const user = await openEditor();
    await user.click(screen.getByRole('tab', { name: 'Redemption code' }));
    expect(screen.getByLabelText('Reward name')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Reward name'), { target: { value: 'Invite' } });
    await user.click(screen.getByRole('tab', { name: 'Site-wide reward' }));
    expect(screen.getByLabelText('Reward name')).toHaveValue('Welcome bonus');
    expect(screen.getByLabelText('Quantity')).toHaveValue('1.010');
    await user.click(screen.getByText('Eligibility'));
    await user.selectOptions(screen.getByLabelText('Logic'), 'and');
    await user.click(screen.getByRole('button', { name: 'Add condition' }));
    fireEvent.change(screen.getAllByLabelText('Threshold')[1], { target: { value: '4' } });
    await user.selectOptions(screen.getAllByLabelText('Logic')[0], 'or');
    expect(screen.getAllByLabelText('Threshold')[1]).toHaveValue('4');
    expect(screen.getByText('Account level ≥ 1 or Account level ≥ 4')).toBeVisible();
    fireEvent.change(screen.getAllByLabelText('Threshold')[1], { target: { value: '7' } });
    expect(screen.getAllByLabelText('Threshold')[1]).toBeInvalid();
  });
  it('keeps the next reward when removing a middle row and the prior one at the end', async () => {
    const writes = fixture(3);
    const user = await openEditor();
    const add = screen.getByRole('button', { name: 'Add reward' });
    const remove = () => screen.getAllByRole('button', { name: 'Remove' });
    const quantities = () => screen.getAllByLabelText('Quantity');
    await user.click(add);
    expect(quantities()[1]).toHaveFocus();
    await user.click(add);
    expect(quantities()[2]).toHaveFocus();
    fireEvent.change(quantities()[2], { target: { value: '41' } });
    await user.click(remove()[1]);
    expect(quantities()[1].closest('.reward-item')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(quantities()).toHaveLength(2);
    expect(quantities()[1]).toHaveValue('41');
    await user.click(remove()[1]);
    expect(quantities()[0].closest('.reward-item')).toHaveFocus();
    expect(quantities()[0]).toHaveValue('1.010');
    expect(remove()[0]).toBeDisabled();
    expect(writes).toHaveLength(0);
  });

  it('searches a large reward catalog and checks a quantity beyond Number precision', async () => {
    fixture(32);
    const user = await openEditor();
    await user.click(screen.getByRole('button', { name: 'Reward · General credits' }));
    await user.type(screen.getByLabelText('Find a reward'), '邮票21');
    await user.click(screen.getByRole('button', { name: 'Stamp 21' }));
    const quantity = screen.getByLabelText('Quantity');
    fireEvent.change(quantity, { target: { value: '9007199254740994' } });
    expect(quantity).toBeInvalid();
    fireEvent.change(quantity, { target: { value: '9007199254740993' } });
    expect(quantity).toBeValid();
  });
  it('can leave the confirmation and then check the original broadcast after a lost response', async () => {
    const writes = fixture();
    const user = await openEditor();
    await user.click(screen.getByRole('button', { name: 'Preview reward' }));
    const prompt = await screen.findByRole('alertdialog');
    expect(prompt).toHaveTextContent('2.02');
    await user.click(within(prompt).getByRole('button', { name: 'Send reward' }));
    await screen.findByText(/No confirmation yet/);
    await user.click(within(prompt).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Reward name')).toBeDisabled();
    expect(writes).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Review pending reward' }));
    const review = await screen.findByRole('alertdialog');
    expect(review).toHaveTextContent('Welcome bonus');
    expect(review).toHaveTextContent('2.02');
    expect(writes).toHaveLength(1);
    await user.click(within(review).getByRole('button', { name: 'Check original request' }));
    await screen.findByText(/Reward created · Welcome bonus/);
    expect(writes).toHaveLength(2);
    expect(writes[0].key).toBeTruthy();
    expect(writes[1]).toEqual(writes[0]);
  });
});
