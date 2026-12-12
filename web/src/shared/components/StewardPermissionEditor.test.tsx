import { screen, waitFor, fireEvent, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useAdminSession } from '../../admin/data';
import { renderWithProviders } from '../../../test/unit/support';
import en from '../i18n/common/en.json';
import {
  defaultStewardPermissions,
  type StewardPermissions,
} from '../operations/stewardPermissions';
import { StewardPermissionEditor } from './StewardPermissionEditor';

const copy = en.management.permissions;
const path = '/admin/api/users/51/steward-permissions';

function Session({ children }: { children: ReactNode }) {
  const session = useAdminSession();
  return session.data ? children : null;
}

function installServer(
  loseFirstResponse = false,
  initial = defaultStewardPermissions(5),
  raced?: StewardPermissions,
) {
  let policy = initial;
  const writes: { key: string | null; body: Record<string, unknown> }[] = [];
  const response = (value: unknown) =>
    new Response(JSON.stringify(value), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
      if (url.pathname === '/admin/api/session')
        return response({ admin: { username: 'fixture-admin' } });
      if (url.pathname !== path) throw new Error(`Unexpected request: ${url.pathname}`);
      if (options?.method === 'PUT') {
        const body = JSON.parse(String(options.body)) as Record<string, unknown>;
        writes.push({ key: new Headers(options.headers).get('Idempotency-Key'), body });
        if (raced && writes.length === 1) {
          policy = raced;
          return new Response(
            JSON.stringify({ error: { code: 'conflict', message: 'revision changed' } }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (loseFirstResponse && writes.length === 1) throw new TypeError('Connection interrupted');
        policy = {
          revision: '1',
          donation_scope: body.donation_scope,
          permissions: body.permissions,
          limits: body.limits,
        } as StewardPermissions;
      }
      return response(policy);
    }),
  );
  return writes;
}

describe('steward permission editor', () => {
  it('browses by responsibility and preserves custom grants until an explicit preset change', async () => {
    const initial = defaultStewardPermissions(5);
    initial.permissions['users.caller_keys.read'] = false;
    initial.permissions['users.caller_keys.revoke'] = true;
    initial.permissions['ai.memory.edit'] = true;
    const writes = installServer(false, initial);
    const { user } = await renderWithProviders(
      <Session>
        <StewardPermissionEditor role="admin" account="fixture-admin" userId="51" />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    await user.click(
      await screen.findByRole('button', { name: new RegExp(copy.groups.safety.title) }),
    );
    expect(
      screen.queryByRole('region', { name: copy.groups.models.title }),
    ).not.toBeInTheDocument();
    const pair = screen.getByRole('radiogroup', { name: copy.pairs.callerKeys });
    expect(within(pair).getByRole('radio', { name: copy.modes.custom })).toBeChecked();
    expect(writes).toHaveLength(0);
    await user.click(within(pair).getByRole('radio', { name: copy.modes.read }));
    await user.click(screen.getByRole('button', { name: copy.save }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: copy.save }),
    );
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].body.permissions).toEqual({
      ...initial.permissions,
      'users.caller_keys.read': true,
      'users.caller_keys.revoke': false,
    });
    expect(writes[0].body.limits).toEqual(initial.limits);
    expect(writes[0].body.donation_scope).toBe(initial.donation_scope);
  });

  it('keeps presets as an editable draft and saves the exact fractional allowance', async () => {
    const writes = installServer();
    const { user } = await renderWithProviders(
      <Session>
        <StewardPermissionEditor role="admin" account="fixture-admin" userId="51" />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    await user.click(await screen.findByText(copy.allSettings));
    await user.click(screen.getByRole('button', { name: copy.none }));
    expect(writes).toHaveLength(0);
    expect(screen.getByRole('radio', { name: copy.scope.none.label })).toBeChecked();
    await user.click(screen.getByText(copy.allSettings));
    await user.click(screen.getByRole('button', { name: copy.all }));
    expect(screen.getByRole('radio', { name: copy.scope.full.label })).toBeChecked();
    const amount = screen.getByRole('spinbutton', {
      name: copy.limits.users_balance_adjustment_max_milli,
    });
    fireEvent.change(amount, { target: { value: '12.345' } });
    await user.click(screen.getByRole('button', { name: copy.save }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: copy.save }),
    );
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].key).toBeTruthy();
    expect(writes[0].body).toMatchObject({
      expected_revision: '0',
      donation_scope: 'full',
      permissions: { 'users.balance': true },
      limits: { 'users.balance_adjustment_max_milli': '12345' },
    });
    await screen.findByText(en.common.outcome.saved);
  });

  it('retains an uncertain write and retries the same intent with the same key', async () => {
    const writes = installServer(true);
    const { user } = await renderWithProviders(
      <Session>
        <StewardPermissionEditor role="admin" account="fixture-admin" userId="51" />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    await user.click(await screen.findByText(copy.allSettings));
    await user.click(screen.getByRole('button', { name: copy.none }));
    await user.click(screen.getByRole('button', { name: copy.save }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: copy.save }),
    );
    await screen.findByText(en.common.outcome.unknownTitle);
    await user.click(screen.getByText(copy.allSettings));
    expect(screen.getByRole('button', { name: copy.all })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: en.common.outcome.recheck }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toEqual(writes[0]);
    await screen.findByText(en.common.outcome.saved);
  });

  it('keeps donation scope visible after a scope-only edit and offers a one-step undo', async () => {
    const writes = installServer();
    const { user } = await renderWithProviders(
      <Session>
        <StewardPermissionEditor role="admin" account="fixture-admin" userId="51" />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    const search = await screen.findByRole('searchbox', { name: copy.search });
    fireEvent.change(search, { target: { value: 'donation_scope' } });
    const group = () => screen.getByRole('radiogroup', { name: copy.scope.title });
    await user.click(within(group()).getByRole('radio', { name: copy.scope.enhanced.label }));
    await user.click(screen.getByRole('button', { name: en.common.governance.onlyChanges }));
    expect(within(group()).getByRole('radio', { name: copy.scope.enhanced.label })).toBeChecked();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: copy.save }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent(copy.scope.standard.label);
    expect(dialog).toHaveTextContent(copy.scope.enhanced.label);
    await user.click(within(dialog).getByRole('button', { name: new RegExp(copy.scope.title) }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: copy.save })).not.toBeInTheDocument();
    expect(writes).toHaveLength(0);
  });

  it('undoes a preset without losing the previous draft or allowing an invalid hidden limit', async () => {
    const writes = installServer();
    const { user } = await renderWithProviders(
      <Session>
        <StewardPermissionEditor role="admin" account="fixture-admin" userId="51" />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    const allowance = () =>
      screen.getByRole('spinbutton', { name: copy.limits.users_rpm_limit_max });
    await screen.findByRole('button', { name: copy.limitsTitle });
    fireEvent.change(allowance(), { target: { value: '4097' } });
    await user.click(screen.getByRole('button', { name: new RegExp(copy.groups.safety.title) }));
    expect(screen.getByRole('button', { name: copy.save })).toBeDisabled();
    await user.click(screen.getByText(copy.allSettings));
    await user.click(screen.getByRole('button', { name: copy.none }));
    expect(allowance()).toHaveValue(0);
    await user.click(screen.getByRole('button', { name: copy.undoPreset }));
    expect(allowance()).toHaveValue(4097);
    expect(screen.getByRole('button', { name: copy.save })).toBeDisabled();
    fireEvent.change(allowance(), { target: { value: '140' } });
    await user.click(screen.getByRole('button', { name: new RegExp(copy.groups.safety.title) }));
    await user.click(screen.getByRole('button', { name: /outside this filter/i }));
    expect(allowance()).toHaveValue(140);
    expect(screen.getAllByRole('spinbutton')).toHaveLength(1);
    expect(writes).toHaveLength(0);
  });

  it('compares conflicting values with the latest policy and accepts unrelated edits', async () => {
    const latest = defaultStewardPermissions(5);
    latest.revision = '3';
    latest.permissions['users.read'] = false;
    latest.limits['users.rpm_limit_max'] = '300';
    latest.donation_scope = 'full';
    const writes = installServer(false, defaultStewardPermissions(5), latest);
    const { user } = await renderWithProviders(
      <Session>
        <StewardPermissionEditor role="admin" account="fixture-admin" userId="51" />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    const input = await screen.findByRole('spinbutton', { name: copy.limits.users_rpm_limit_max });
    fireEvent.change(input, { target: { value: '400' } });
    await user.click(screen.getByRole('radio', { name: copy.scope.enhanced.label }));
    const save = async () => {
      await user.click(screen.getByRole('button', { name: copy.save }));
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', { name: copy.save }),
      );
    };
    await save();
    await user.click(await screen.findByRole('button', { name: en.common.outcome.reload }));
    const mine = await screen.findAllByRole('button', { name: copy.keep });
    expect(mine).toHaveLength(2);
    expect(screen.getByRole('button', { name: copy.save })).toBeDisabled();
    const limit = screen
      .getByText('300', { selector: 'b' })
      .closest('.perm-resolve') as HTMLElement;
    expect(limit).toHaveTextContent('400');
    await user.click(within(limit).getByRole('button', { name: copy.keep }));
    expect(screen.getByRole('button', { name: copy.save })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: copy.take }));
    await save();
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1].body).toMatchObject({
      expected_revision: '3',
      donation_scope: 'full',
      permissions: { 'users.read': false },
      limits: { 'users.rpm_limit_max': '400' },
    });
    expect(writes[1].key).not.toBe(writes[0].key);
  });
});
