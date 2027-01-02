import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import type { Campaign, Input, Preview } from '@shared/rewards/api';
import { RewardsPage } from './RewardsPage';

const at = 1_800_000_000;
const existing: Campaign = {
  id: 'rw_abcdefghijklmnopqrstuv',
  title: 'Blue tickets',
  kind: 'code',
  funding: 'fund',
  code: 'BLUE',
  quota: 3,
  enabled: true,
  claimed: 1,
  reserved_milli: '2002',
  revision: 1,
  matched: 0,
  pending: 0,
  failed: 0,
  skipped: 0,
  created_at: at,
  rewards: [{ asset: 'general', quantity: '1.001' }],
  conditions: { op: 'all' },
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fail = (code: string, status: number) =>
  reply({ error: { code, message: 'Synthetic failure' } }, status);

async function open(campaign?: Campaign) {
  const api = {
    balance: '3003',
    sessionFailed: false,
    lookupFailed: false,
    reads: 0,
    rewards: campaign ? [{ ...campaign }] : [],
    preview: {
      matched: 3,
      banned: 1,
      at,
      required_milli: '3003',
      preview_token: 'original',
    } as Preview,
    previews: [] as Input[],
    writes: [] as { body: Input & { preview_token?: string }; key: string | null }[],
    updates: [] as Partial<Campaign>[],
    failures: [] as (() => Response)[],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith('/session'))
        return api.sessionFailed
          ? fail('service_unavailable', 503)
          : reply({ admin: { username: 'admin' } });
      if (path.endsWith('/time-context')) return reply({ mode: 'site', offset_minutes: 0 });
      if (path.endsWith('/assets'))
        return reply(
          ['general', 'game'].map((id) => ({
            id,
            name: id,
            name_en: id === 'game' ? 'Game credits' : 'General credits',
            precision: 3,
            group: 'credits',
            maximum: '9000000000000',
          })),
        );
      if (path.endsWith('/credit-fund')) {
        api.reads++;
        return api.balance
          ? reply({ at, available_milli: api.balance })
          : fail('service_unavailable', 503);
      }
      if (path.endsWith('/preview')) {
        api.previews.push(JSON.parse(String(init?.body)));
        return reply(api.preview);
      }
      if (path.endsWith('/create')) {
        const body = JSON.parse(String(init?.body));
        api.writes.push({ body, key: new Headers(init?.headers).get('Idempotency-Key') });
        const failure = api.failures.shift();
        if (failure) return failure();
        return reply({
          ...existing,
          ...body,
          code: body.kind === 'code' ? 'BONUS' : undefined,
          matched: api.preview.matched,
        });
      }
      if (path.endsWith('/update')) {
        const body = JSON.parse(String(init?.body));
        api.updates.push(body);
        const failure = api.failures.shift();
        if (failure) return failure();
        const code = api.rewards[0];
        Object.assign(code, body, {
          revision: code.revision + 1,
          reserved_milli: body.enabled ? String((body.quota - code.claimed) * 1001) : '0',
        });
        return reply(code);
      }
      if (path.includes('campaign_id=') && api.lookupFailed)
        return fail('service_unavailable', 503);
      return reply({ items: api.rewards, next_cursor: '' });
    }),
  );
  const { user, queryClient } = await renderWithProviders(<RewardsPage />, {
    station: 'admin',
    route: '/rewards',
    role: 'admin',
  });
  await screen.findByLabelText('Reward name');
  return { api, user, queryClient };
}

const fill = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
const button = (name: string) => screen.getByRole('button', { name });
const source = (name = 'Use fund') => screen.getByRole('radio', { name });
const dialog = () => within(screen.getByRole('alertdialog'));
const confirm = (name: string) => dialog().getByRole('button', { name });

describe('funded rewards', () => {
  it('keeps regular issuance independent and never changes the source after removing credits', async () => {
    const { api, user } = await open();
    expect(source('Standard')).toBeChecked();
    expect(api.reads).toBe(0);
    fill('Reward name', 'Chess club');
    api.balance = '';
    await user.click(source());
    await screen.findByText(/Unavailable/);
    await user.selectOptions(screen.getByLabelText('Reward'), 'game');
    expect(source()).toBeChecked();
    expect(button('Preview reward')).toBeDisabled();
    await user.click(source('Standard'));
    await user.click(button('Preview reward'));
    await screen.findByRole('alertdialog');
    await user.click(confirm('Send reward'));
    await screen.findByText(/Reward created · Chess club/);
    expect(api.reads).toBe(1);
    expect(api.writes[0].body).not.toHaveProperty('funding');
    expect(api.writes[0].body).not.toHaveProperty('preview_token');
  });
  it('prices only general credits, refreshes a stale audience, and repeats a lost request verbatim', async () => {
    const { api, user, queryClient } = await open();
    fill('Reward name', 'Welcome');
    fill('Quantity', '1.001');
    await user.click(button('Add reward'));
    await user.click(screen.getByText('Eligibility'));
    await user.selectOptions(screen.getByLabelText('Logic'), 'compare');
    fill('Threshold', '4');
    await user.click(source());
    await user.click(button('Preview reward'));
    const prompt = await screen.findByRole('alertdialog');
    expect(prompt).toHaveTextContent('3.003 general credits');
    expect(prompt).toHaveTextContent('3 game credits');
    expect(prompt).toHaveTextContent('The fund covers general credits only');
    expect(prompt).toHaveTextContent('including 1 banned');
    api.failures.push(
      () => fail('refresh_required', 409),
      () => {
        throw new TypeError('Lost response');
      },
    );
    await user.click(confirm('Send reward'));
    await screen.findByText(/Recipients or settings changed/);
    expect(api.previews[0].conditions).toMatchObject({ op: 'compare', field: 'level', value: '4' });
    expect(api.writes[0].body).toEqual({
      ...api.previews[0],
      funding: 'fund',
      preview_token: 'original',
    });
    api.preview = { ...api.preview, matched: 2, preview_token: 'new', required_milli: '2002' };
    await user.click(confirm('Preview again'));
    await screen.findByText(/Previous preview counted 3/);
    expect(prompt).toHaveTextContent('2.002 general credits');
    expect(api.previews).toEqual([api.previews[0], api.previews[0]]);
    expect(api.previews[1]).not.toHaveProperty('preview_token');
    expect(api.writes).toHaveLength(1);
    await user.click(confirm('Send reward'));
    await screen.findByText(/No confirmation yet/);
    expect(api.writes[1].body.preview_token).toBe('new');
    // A temporary session refresh failure must not discard the submitted
    // operation key or enable a second, independent request.
    api.sessionFailed = true;
    const checkSession = async () =>
      act(async () => {
        await queryClient.invalidateQueries({ queryKey: ['admin', 'session'] });
      });
    await checkSession();
    await waitFor(() => expect(confirm('Check original request')).toBeDisabled());
    expect(dialog().getByText(/No confirmation yet/)).toBeVisible();
    api.sessionFailed = false;
    await user.click(confirm('Retry'));
    await waitFor(() => expect(confirm('Check original request')).toBeEnabled());
    api.balance = '0';
    const before = api.reads;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['admin', 'credit-fund'] });
    });
    expect(api.reads).toBeGreaterThan(before);
    await user.click(confirm('Check original request'));
    await screen.findByText(/Reward created · Welcome/);
    expect(api.writes[1].key).toBeTruthy();
    expect(api.writes[2]).toEqual(api.writes[1]);
  });

  it('will not fund an unverified preview or silently switch after a concurrent withdrawal', async () => {
    const { api, user } = await open();
    fill('Reward name', 'Gift');
    fill('Quantity', '1.001');
    await user.click(source());
    api.preview.preview_token = undefined;
    await user.click(button('Preview reward'));
    await screen.findByText(/Preview again to verify/);
    expect(api.writes).toHaveLength(0);
    api.preview.preview_token = 'verified';
    await user.click(confirm('Preview again'));
    await screen.findByText(/Review the new preview/);
    api.balance = '3002';
    api.failures.push(() => fail('insufficient_credits', 403));
    await user.click(confirm('Send reward'));
    await dialog().findByText(/The fund was short/);
    await dialog().findByText(/Short by/);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('0.001 general credits');
    expect(confirm('Send reward')).toBeDisabled();
    expect(dialog().getByRole('link', { name: 'Manage fund' })).toHaveAttribute('target', '_blank');
    api.balance = '3003';
    await user.click(confirm('Refresh balance'));
    await waitFor(() => expect(confirm('Send reward')).toBeEnabled());
    await user.click(confirm('Send reward'));
    await screen.findByText(/Reward created · Gift/);
    expect(api.writes.map((x) => x.body.funding)).toEqual(['fund', 'fund']);
  });

  it('keeps each delivery method separate and requires a quota even for a disabled funded code', async () => {
    const { api, user } = await open();
    await user.click(screen.getByRole('tab', { name: 'Redemption code' }));
    fill('Reward name', 'April');
    fill('Quantity', '1.001');
    expect(button('Preview reward')).toBeEnabled();
    await user.click(source());
    expect(button('Preview reward')).toBeDisabled();
    fill('Total recipients', '3');
    await user.click(screen.getByRole('switch', { name: 'Enabled' }));
    await user.click(screen.getByRole('tab', { name: 'Site-wide reward' }));
    expect(source('Standard')).toBeChecked();
    await user.click(screen.getByRole('tab', { name: 'Redemption code' }));
    expect(source()).toBeChecked();
    api.balance = '0';
    api.preview = { matched: 1234, banned: 345, at, required_milli: '0' };
    await user.click(button('Preview reward'));
    const prompt = await screen.findByRole('alertdialog');
    expect(prompt).toHaveTextContent('3.003 general credits');
    expect(prompt).toHaveTextContent('Total reserve0 general credits');
    await user.click(confirm('Create code'));
    await screen.findByText(/Reward created · April/);
    expect(api.writes[0].body).toMatchObject({ funding: 'fund', quota: 3, enabled: false });
    expect(api.writes[0].body).not.toHaveProperty('preview_token');
  });
  it('charges only the change in the reserve and keeps edits when the fund runs short', async () => {
    const { api, user } = await open({ ...existing, quota: 4, claimed: 2 });
    api.balance = '1001';
    await user.click(await screen.findByRole('button', { name: 'Adjust settings' }));
    const limit = dialog().getByLabelText('Total recipients');
    const change = (value: string) => fireEvent.change(limit, { target: { value } });
    change('');
    expect(confirm('Save')).toBeDisabled();
    change('1');
    expect(limit).toBeInvalid();
    expect(confirm('Save')).toBeDisabled();
    change('2');
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Return to fund2.002 general credits',
    );
    expect(confirm('Save')).toBeEnabled();
    change('6');
    await dialog().findByText(/Short by/);
    expect(confirm('Save')).toBeDisabled();
    change('5');
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Add to reserve1.001 general credits',
    );
    expect(confirm('Save')).toBeEnabled();
    api.failures.push(() => fail('insufficient_credits', 403));
    await user.click(confirm('Save'));
    await dialog().findByText(/The fund was short/);
    expect(limit).toHaveValue('5');
    await user.click(confirm('Save'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(api.updates[1]).toEqual({
      id: existing.id,
      revision: 1,
      title: existing.title,
      quota: 5,
      enabled: true,
    });
  });

  it('keeps the code draft when a lookup fails and merges an updated quota before retry', async () => {
    const { api, user } = await open(existing);
    api.lookupFailed = true;
    await user.click(await screen.findByRole('button', { name: 'Adjust settings' }));
    const title = dialog().getByLabelText('Reward name');
    fireEvent.change(title, { target: { value: 'Tickets for two' } });
    await dialog().findByRole('button', { name: 'Retry' });
    expect(confirm('Save')).toBeDisabled();
    api.lookupFailed = false;
    api.rewards[0] = { ...existing, revision: 4, quota: 5, reserved_milli: '4004' };
    await user.click(confirm('Retry'));
    await user.click(await dialog().findByRole('button', { name: 'Keep edits and review' }));
    expect(title).toHaveValue('Tickets for two');
    expect(dialog().getByLabelText('Total recipients')).toHaveValue('5');
    await user.click(confirm('Save'));
    await waitFor(() => expect(api.updates).toHaveLength(1));
    expect(api.updates[0]).toMatchObject({ title: 'Tickets for two', revision: 4, quota: 5 });
  });
  it('leaves the current draft alone until a template replacement is confirmed', async () => {
    const { api, user } = await open(existing);
    await user.click(screen.getByRole('tab', { name: 'Redemption code' }));
    fill('Reward name', 'Unfinished draft');
    await user.click(button('Use as template'));
    await user.click(confirm('Cancel'));
    expect(screen.getByLabelText('Reward name')).toHaveValue('Unfinished draft');
    await user.click(button('Use as template'));
    await user.click(confirm('Replace draft'));
    expect(screen.getByLabelText('Reward name')).toHaveValue(existing.title);
    expect(screen.getByRole('textbox', { name: 'Redemption code' })).toHaveValue('');
    expect(api.writes).toEqual([]);
    expect(api.updates).toEqual([]);
  });

  it('shows the release on disable, reserves the unclaimed slots to reopen, and keeps the source on copy', async () => {
    const { api, user } = await open(existing);
    await user.click(await screen.findByRole('button', { name: 'Disable' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Return to fund2.002 general credits',
    );
    await user.click(confirm('Disable'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    api.balance = '2001';
    await user.click(button('Enable'));
    await dialog().findByText(/Short by/);
    expect(confirm('Enable')).toBeDisabled();
    expect(api.updates).toHaveLength(1);
    api.balance = '2002';
    await user.click(confirm('Refresh balance'));
    await waitFor(() => expect(confirm('Enable')).toBeEnabled());
    await user.click(confirm('Enable'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(api.updates[1]).toMatchObject({ revision: 2, enabled: true });
    await user.click(button('Use as template'));
    expect(source()).toBeChecked();
    expect(screen.getByLabelText('Total recipients')).toHaveValue('3');
    expect(screen.getByRole('textbox', { name: 'Redemption code' })).toHaveValue('');
    expect(screen.getByRole('region', { name: 'Funding details' })).toHaveTextContent(
      '3.003 general credits',
    );
  });
});
