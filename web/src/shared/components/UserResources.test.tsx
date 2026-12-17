import { screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useAdminSession } from '../../admin/data';
import { renderWithProviders } from '../../../test/unit/support';
import en from '../i18n/common/en.json';
import zh from '../i18n/common/zh.json';
import { UserResources } from './UserResources';
import {
  resourceAdjustmentLimit,
  resourceAdjustmentPreview,
  type ManagedResource,
} from '../operations/managedResources';

const copy = en.management.resources;
const resource: ManagedResource = {
  id: 'lake:coins',
  name: '垂钓金币',
  name_en: 'Lake coins',
  group: 'lake',
  precision: 0,
  quantity: '9007199254740992',
  maximum: '9007199254740991',
  capacity: '340282366920938463463374607431768211455',
  minimum: '0',
};

function Session({ children }: { children: ReactNode }) {
  return useAdminSession().data ? children : null;
}

interface Probe {
  applied: boolean;
  checks: unknown[];
}
function server(loseFirst = false, additional: ManagedResource[] = [], probe?: Probe) {
  const writes: { key: string | null; body: Record<string, unknown> }[] = [];
  let current = { ...resource };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
      const reply = (value: unknown) =>
        new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
      if (url.pathname === '/admin/api/session')
        return reply({ admin: { username: 'fixture-admin' } });
      if (
        probe &&
        url.pathname === '/admin/api/users/51/resources/status' &&
        options?.method === 'POST'
      ) {
        probe.checks.push({
          key: new Headers(options.headers).get('Idempotency-Key'),
          body: JSON.parse(String(options.body)),
        });
        return reply({ status: probe.applied ? 'applied' : 'not_recorded' });
      }
      if (url.pathname !== '/admin/api/users/51/resources')
        throw new Error(`Unexpected request: ${url.pathname}`);
      if (options?.method === 'PATCH') {
        const body = JSON.parse(String(options.body)) as Record<string, unknown>;
        writes.push({ key: new Headers(options.headers).get('Idempotency-Key'), body });
        if (loseFirst && writes.length === 1) throw new TypeError('Lost response');
        current = { ...current, quantity: '9007199254740993' };
        return reply({
          resources: [current],
          changes: [{ field: 'lake:coins', before: resource.quantity, after: current.quantity }],
        });
      }
      return reply({ resources: [current, ...additional] });
    }),
  );
  return writes;
}

describe('managed resources', () => {
  it.each(['en', 'zh'] as const)('filters both Whale Haven currencies in %s', async (locale) => {
    const whaleResources = [
      ['whale:pearls', '小鲸币', 'Whale coins'],
      ['whale:conch_shards', '海螺碎片', 'Conch shards'],
    ].map(([id, name, name_en]) => ({
      ...resource,
      id,
      name,
      name_en,
      group: 'whale',
      quantity: '0',
      capacity: '9000000000000',
      maximum: '9000000000000',
    }));
    server(false, whaleResources);
    const { user } = await renderWithProviders(
      <Session>
        <UserResources role="admin" account="fixture-admin" userId="51" userName="Mira" editable />
      </Session>,
      { station: 'admin', locale },
    );
    const labels = (locale === 'en' ? en : zh).management.resources;
    const group = await screen.findByRole('combobox', { name: labels.group });
    expect(within(group).getByRole('option', { name: labels.groups.whale })).toHaveValue('whale');
    await user.selectOptions(group, 'whale');
    for (const asset of whaleResources)
      expect(screen.getByText(locale === 'en' ? asset.name_en : asset.name)).toBeVisible();
    expect(screen.queryByText(locale === 'en' ? 'Lake coins' : '垂钓金币')).toBeNull();
  });

  it('shows inventory without adjustment controls when read only', async () => {
    const writes = server();
    await renderWithProviders(
      <Session>
        <UserResources
          role="admin"
          account="fixture-admin"
          userId="51"
          userName="Mira"
          editable={false}
        />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    expect(await screen.findByText(resource.quantity)).toBeVisible();
    expect(screen.getByText(copy.readOnly)).toBeVisible();
    expect(screen.queryByRole('button', { name: copy.adjust })).not.toBeInTheDocument();
    expect(writes).toHaveLength(0);
  });

  it('previews wide integers exactly and retries an uncertain intent with its original key', async () => {
    const probe: Probe = { applied: false, checks: [] };
    const writes = server(true, [], probe);
    const { user } = await renderWithProviders(
      <Session>
        <UserResources role="admin" account="fixture-admin" userId="51" userName="Mira" editable />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    await user.click(await screen.findByRole('button', { name: copy.adjust }));
    await user.type(screen.getByRole('textbox', { name: copy.quantity }), '1');
    await user.type(screen.getByRole('textbox', { name: copy.reason }), 'Missing event grant');
    await user.click(screen.getByRole('button', { name: copy.review }));
    const confirm = screen.getByRole('alertdialog');
    expect(within(confirm).getByText(/9007199254740992 → 9007199254740993/)).toBeVisible();
    expect(confirm).toHaveTextContent('#51');
    expect(confirm).toHaveTextContent('Mira');
    expect(confirm).toHaveTextContent('Increase 1');
    expect(writes).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: copy.confirm }));
    await screen.findByText(en.common.outcome.unknownTitle);
    expect(screen.getByRole('textbox', { name: copy.quantity })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: en.common.outcome.recheck }));
    await waitFor(() => expect(probe.checks).toEqual([writes[0], writes[0]]));
    expect(writes).toHaveLength(1);
    const inspect = await screen.findByRole('button', { name: copy.inspect });
    await user.click(inspect);
    const retry = screen.getByRole('alertdialog');
    expect(retry).toHaveTextContent(copy.caution);
    expect(retry).toHaveTextContent('Missing event grant');
    await user.click(within(retry).getByRole('button', { name: copy.again }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(probe.checks).toHaveLength(3);
    expect(probe.checks[2]).toEqual(writes[0]);
    expect(writes[1]).toEqual(writes[0]);
    expect(writes[0].body).toMatchObject({
      expected_quantity: resource.quantity,
      quantity: '1',
      reason: 'Missing event grant',
    });
    await screen.findByText(en.common.outcome.saved);
  });

  it('reads the original receipt again before retrying, even after the operator confirms', async () => {
    const probe: Probe = { applied: false, checks: [] };
    const writes = server(true, [], probe);
    const { user } = await renderWithProviders(
      <Session>
        <UserResources role="admin" account="fixture-admin" userId="51" userName="Mira" editable />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    await user.click(await screen.findByRole('button', { name: copy.adjust }));
    await user.type(screen.getByRole('textbox', { name: copy.quantity }), '7');
    await user.type(screen.getByRole('textbox', { name: copy.reason }), 'Missing event grant');
    await user.click(screen.getByRole('button', { name: copy.review }));
    await user.click(screen.getByRole('button', { name: copy.confirm }));
    await user.click(await screen.findByRole('button', { name: copy.inspect }));
    probe.applied = true;
    await user.click(screen.getByRole('button', { name: copy.again }));
    await screen.findByText(en.common.outcome.saved);
    expect(probe.checks).toEqual([writes[0], writes[0]]);
    // Inventory can change independently and may even be back at the original quantity.
    expect(await screen.findByText(resource.quantity)).toBeVisible();
    expect(writes).toHaveLength(1);
  });

  it('keeps the full amount and reason for correction and counts Unicode characters', async () => {
    const writes = server();
    const { user } = await renderWithProviders(
      <Session>
        <UserResources role="admin" account="fixture-admin" userId="51" userName="Mira" editable />
      </Session>,
      { station: 'admin', locale: 'en' },
    );
    await user.click(await screen.findByRole('button', { name: copy.adjust }));
    const quantity = screen.getByRole('textbox', { name: copy.quantity });
    await user.click(quantity);
    await user.paste('8'.repeat(41));
    expect(quantity).toHaveValue('8'.repeat(41));
    await user.clear(quantity);
    await user.type(quantity, '2');
    const reason = screen.getByRole('textbox', { name: copy.reason });
    const go = screen.getByRole('button', { name: copy.review });
    for (const [input, error] of [
      ['🐋'.repeat(512) + 'x', copy.reasonLong],
      ['   ', copy.reasonRequired],
      ['one\ntwo', copy.reasonControl],
    ]) {
      await user.clear(reason);
      await user.click(reason);
      await user.paste(input);
      expect(reason).toHaveValue(input);
      expect(screen.getByText(error)).toBeVisible();
      expect(go).toBeDisabled();
    }
    await user.clear(reason);
    await user.paste('🐋'.repeat(512));
    await user.click(go);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('🐋'.repeat(512));
    expect(writes).toEqual([]);
  });

  it('shows the usable quantity after applying both inventory and adjustment limits', () => {
    const gear = { ...resource, quantity: '3', minimum: '1', maximum: '4', capacity: '10' };
    expect(resourceAdjustmentLimit(gear, 'decrease')).toBe('2');
    expect(resourceAdjustmentLimit(gear, 'increase')).toBe('4');
    expect(resourceAdjustmentLimit({ ...gear, quantity: '10' }, 'increase')).toBe('0');
    expect(resourceAdjustmentLimit({ ...gear, quantity: '9' }, 'increase')).toBe('1');
  });

  it('rejects fractional, zero, overflow and unavailable quantities before confirmation', () => {
    for (const quantity of ['0', '01', '-1', '1.5', '1e3', '9007199254740992'])
      expect(resourceAdjustmentPreview(resource, 'increase', quantity)).toBeNull();
    expect(resourceAdjustmentPreview({ ...resource, quantity: '0' }, 'decrease', '1')).toBeNull();
    expect(resourceAdjustmentPreview(resource, 'increase', '1')).toBe('9007199254740993');
    expect(
      resourceAdjustmentPreview({ ...resource, quantity: resource.capacity }, 'increase', '1'),
    ).toBeNull();
  });
});
