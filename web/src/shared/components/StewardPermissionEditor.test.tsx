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
  changedAfterCommit?: StewardPermissions,
  checks: unknown[] = [],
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
      if (url.pathname === path + '/status' && options?.method === 'POST') {
        checks.push({
          key: new Headers(options.headers).get('Idempotency-Key'),
          body: JSON.parse(String(options.body)),
        });
        return response({ status: changedAfterCommit ? 'applied' : 'not_recorded', policy });
      }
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
        if (loseFirstResponse && writes.length === 1) {
          if (changedAfterCommit) policy = changedAfterCommit;
          throw new TypeError('Connection interrupted');
        }
        policy = {
          revision: String(Number(body.expected_revision) + 1),
          donation_scope: body.donation_scope,
          permissions: body.permissions,
          limits: body.limits,
        } as StewardPermissions;
        const receipt = policy;
        if (changedAfterCommit && policy.revision === '1') policy = changedAfterCommit;
        return response(receipt);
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
    const game = screen.getByRole('spinbutton', {
      name: copy.limits.users_game_balance_adjustment_max_milli,
    });
    fireEvent.change(game, { target: { value: '8999999999999.999' } });
    expect(screen.getByRole('button', { name: en.management.users.banOneDay })).toBeInTheDocument();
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
      limits: {
        'users.balance_adjustment_max_milli': '12345',
        'users.game_balance_adjustment_max_milli': '8999999999999999',
      },
    });
    await screen.findByText(en.common.outcome.saved);
  });

  it('offers a single read-only recovery when the saved policy refresh fails', async () => {
    const writes = installServer();
    const server = vi.mocked(fetch).getMockImplementation()!;
    let reads = 0;
    vi.mocked(fetch).mockImplementation(async (input, options) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
      if (url.pathname === path && options?.method !== 'PUT' && ++reads === 2)
        throw new TypeError('Policy read interrupted');
      return server(input, options);
    });
    const { user } = await renderWithProviders(
      <Session>
        <StewardPermissionEditor role="admin" account="fixture-admin" userId="51" />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    const limit = await screen.findByRole('spinbutton', { name: copy.limits.users_rpm_limit_max });
    fireEvent.change(limit, { target: { value: '800' } });
    await user.click(screen.getByRole('button', { name: copy.save }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: copy.save }),
    );
    expect(await screen.findByText(en.common.outcome.savedRefreshFailed)).toBeVisible();
    expect(screen.queryByRole('button', { name: en.common.retry })).toBeNull();
    expect(limit).toBeDisabled();
    await user.click(screen.getByRole('button', { name: en.common.outcome.recheck }));
    await screen.findByText(en.common.outcome.saved);
    expect(writes).toHaveLength(1);
    expect(reads).toBe(3);
    expect(limit).toBeEnabled();
    expect(limit).toHaveValue(800);
  });

  it('retains an uncertain write and retries the same intent with the same key', async () => {
    const checks: unknown[] = [];
    const writes = installServer(true, undefined, undefined, undefined, checks);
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
    await waitFor(() => expect(checks).toEqual([writes[0], writes[0]]));
    expect(writes).toHaveLength(1);
    await user.click(await screen.findByRole('button', { name: copy.reviewRetry }));
    const retry = screen.getByRole('alertdialog');
    expect(retry).toHaveTextContent('#51');
    expect(retry).toHaveTextContent(copy.retryHelp);
    expect(within(retry).queryByRole('button', { name: copy.restore })).toBeNull();
    await user.click(within(retry).getByRole('button', { name: copy.retrySave }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toEqual(writes[0]);
    expect(checks).toEqual([writes[0], writes[0], writes[0]]);
    await screen.findByText(en.common.outcome.saved);
  });

  it.each(['unavailable', 'updated', 'late'] as const)(
    'stops the confirmed retry when the last receipt check is %s',
    async (mode) => {
      const current = defaultStewardPermissions(5);
      current.limits['users.rpm_limit_max'] = '70';
      const writes = installServer(true, current);
      const { user } = await renderWithProviders(
        <Session>
          <StewardPermissionEditor
            role="admin"
            account="fixture-admin"
            userId="51"
            userName="Mira"
          />
        </Session>,
        { station: 'admin', locale: 'en' },
      );
      const limit = await screen.findByRole('spinbutton', {
        name: copy.limits.users_rpm_limit_max,
      });
      fireEvent.change(limit, { target: { value: '800' } });
      await user.click(screen.getByRole('button', { name: copy.save }));
      const review = await screen.findByRole('alertdialog');
      expect(review).toHaveTextContent('Mira');
      expect(review).toHaveTextContent('#51');
      await user.click(within(review).getByRole('button', { name: copy.save }));
      await user.click(await screen.findByRole('button', { name: copy.reviewRetry }));
      const latest = defaultStewardPermissions(5);
      latest.revision = '1';
      latest.limits['users.rpm_limit_max'] = mode === 'late' ? '800' : '30';
      vi.mocked(fetch).mockResolvedValueOnce(
        mode === 'unavailable'
          ? Response.json(
              { error: { code: 'temporarily_unavailable', message: 'Try later' } },
              { status: 503 },
            )
          : Response.json({ status: mode === 'late' ? 'applied' : 'not_recorded', policy: latest }),
      );
      await user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: copy.retrySave }),
      );
      expect(
        await screen.findByText(
          mode === 'unavailable'
            ? copy.checkFailed
            : mode === 'late'
              ? en.common.outcome.saved
              : copy.newer,
        ),
      ).toBeVisible();
      expect(writes).toHaveLength(1);
      expect(screen.queryByRole('button', { name: copy.reviewRetry })).toBeNull();
      if (mode === 'updated') {
        const conflict = screen.getByRole('button', { name: copy.take });
        expect(conflict).toBeEnabled();
        await user.click(conflict);
        expect(limit).toHaveValue(30);
      }
      if (mode === 'unavailable') {
        await user.click(screen.getByRole('button', { name: en.common.outcome.recheck }));
        expect(await screen.findByRole('button', { name: copy.reviewRetry })).toBeEnabled();
        expect(writes).toHaveLength(1);
      }
    },
  );

  it('closes a revoked policy even when the follow-up read fails', async () => {
    installServer();
    const refreshUser = vi.fn(async () => undefined);
    const dirty = vi.fn();
    const { user } = await renderWithProviders(
      <Session>
        <StewardPermissionEditor
          role="admin"
          account="fixture-admin"
          userId="51"
          refreshUser={refreshUser}
          onDirtyChange={dirty}
        />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    await user.click(await screen.findByText(copy.allSettings));
    await user.click(screen.getByRole('button', { name: copy.none }));
    await user.click(screen.getByRole('button', { name: copy.save }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dirty).toHaveBeenLastCalledWith(true);
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        Response.json({ error: { code: 'forbidden', message: 'Level changed' } }, { status: 403 }),
      )
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: 'service_unavailable', message: 'No read' } },
          { status: 503 },
        ),
      );
    await user.click(within(dialog).getByRole('button', { name: copy.save }));
    await waitFor(() => expect(refreshUser).toHaveBeenCalledTimes(1));
    expect(dirty).toHaveBeenLastCalledWith(false);
    expect(screen.queryByRole('navigation', { name: copy.categories })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: copy.save })).not.toBeInTheDocument();
  });

  it('keeps a limit editable while clearing it or typing its old value in a filtered list', async () => {
    const initial = defaultStewardPermissions(5);
    initial.limits['users.rpm_limit_max'] = '12';
    installServer(false, initial);
    const { user } = await renderWithProviders(
      <Session>
        <StewardPermissionEditor role="admin" account="fixture-admin" userId="51" />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    await user.click(await screen.findByRole('button', { name: copy.enabledOnly }));
    const amount = screen.getByRole('spinbutton', { name: copy.limits.users_rpm_limit_max });
    await user.clear(amount);
    expect(amount).toHaveFocus();
    await user.type(amount, '125');
    await user.click(screen.getByRole('button', { name: en.common.governance.onlyChanges }));
    const changed = screen.getByRole('spinbutton', { name: copy.limits.users_rpm_limit_max });
    await user.clear(changed);
    await user.type(changed, '129');
    expect(changed).toHaveFocus();
    expect(changed).toHaveValue(129);
  });

  it('does not carry a submitted change into the next save if someone already reversed it', async () => {
    const initial = defaultStewardPermissions(5);
    initial.limits['users.rpm_limit_max'] = '70';
    const latest = { ...initial, revision: '2' };
    const writes = installServer(true, initial, undefined, latest);
    const onDirty = vi.fn();
    const { user } = await renderWithProviders(
      <Session>
        <StewardPermissionEditor
          role="admin"
          account="fixture-admin"
          userId="51"
          onDirtyChange={onDirty}
        />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    const limit = await screen.findByRole('spinbutton', { name: copy.limits.users_rpm_limit_max });
    const save = async () => {
      await user.click(screen.getByRole('button', { name: copy.save }));
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', { name: copy.save }),
      );
    };
    fireEvent.change(limit, { target: { value: '800' } });
    await save();
    expect(await screen.findByText(copy.savedThenUpdated)).toBeVisible();
    expect(limit).toHaveValue(70);
    expect(onDirty).toHaveBeenLastCalledWith(false);
    expect(writes).toHaveLength(1);
    await user.click(screen.getByRole('radio', { name: copy.scope.enhanced.label }));
    await save();
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1].body).toMatchObject({
      expected_revision: '2',
      limits: { 'users.rpm_limit_max': '70' },
    });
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
