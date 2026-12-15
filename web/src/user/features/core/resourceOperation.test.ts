import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Binding, BindingTargetInput } from './types';
import { matchesBindingReceipt } from './models/bindingIdentity';
import {
  matchesManualChange,
  resourceStatus,
  readResourceResult,
  type ResourceStatus,
} from './resourceOperation';

afterEach(() => vi.unstubAllGlobals());
describe('Resource operation recovery', () => {
  it('matches a manual change to the exact saved row and ordered routing choices', () => {
    const result = {
      endpoint_id: '11',
      endpoint_key_id: '21',
      catalog_entry_ids: ['31'],
      binding_ids: ['51', '53'],
    };
    const receipt = { status: 'recorded', stage: 'catalog_manual', result } as const;
    const choices = result.binding_ids.map((binding_id) => ({
      binding_id,
      replacement_upstream_model_id: 'New',
    }));
    const matches = (status: ResourceStatus) =>
      matchesManualChange(status, '11', '21', '31', choices);
    expect(matches(receipt)).toBe(true);
    for (const wrong of [
      { endpoint_id: '12' },
      { endpoint_key_id: '22' },
      { catalog_entry_ids: ['31', '32'] },
      { catalog_entry_ids: [] },
      { binding_ids: ['53', '51'] },
      { binding_ids: ['51'] },
      { binding_ids: ['51', '51'] },
      { binding_ids: '51' },
    ])
      expect(matches({ ...receipt, result: { ...result, ...wrong } })).toBe(false);
    expect(matches({ ...receipt, status: 'in_progress' })).toBe(false);
    expect(matches({ ...receipt, stage: 'binding_batch' })).toBe(false);
    expect(matches({ status: 'expired' })).toBe(false);
    expect(matches({ status: 'not_recorded' })).toBe(false);
    const note = {
      ...receipt,
      result: { endpoint_id: '11', endpoint_key_id: '21', catalog_entry_ids: ['31'] },
    };
    expect(matches(note)).toBe(false);
    expect(matchesManualChange(note, '11', '21', '31', [])).toBe(true);
  });

  it('queries only the original key without starting a new write identity', async () => {
    const fetcher = vi.fn(
      async () => new Response(JSON.stringify({ status: 'not_recorded' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetcher);
    const key = 'original_operation_0000001';
    expect(await resourceStatus(key)).toEqual({ status: 'not_recorded' });
    const [path, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe('/api/resource-operation-status');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ operation_key: key });
    expect(new Headers(init.headers).has('Idempotency-Key')).toBe(false);
    expect(init.cache).toBe('no-store');
  });
  it('does not turn missing or expired receipts into success or issue resource reads', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const intent = { kind: 'model' as const, row: 'x', input: { provider: 'mine', model: 'chat' } };
    expect(
      await readResourceResult(intent, { status: 'not_recorded' }, new AbortController().signal),
    ).toBeNull();
    expect(
      await readResourceResult(intent, { status: 'expired' }, new AbortController().signal),
    ).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('checks the original binding and service set before clearing a model selection', () => {
    const receipt: ResourceStatus = {
      status: 'recorded',
      stage: 'binding_batch',
      result: { model_id: '41', binding_ids: ['51'] },
    };
    const target: BindingTargetInput = {
      endpoint_key_id: '21',
      upstream_model_id: 'chat',
      native_services: ['chat_completions', 'responses'],
    };
    const current = {
      id: '51',
      targets: [{ ...target, native_services: ['responses', 'chat_completions'] }],
    } as Binding;
    expect(matchesBindingReceipt(receipt, '41', [target], [current])).toBe(true);
    expect(matchesBindingReceipt(undefined, '41', [target], [current])).toBe(false);
    expect(matchesBindingReceipt(receipt, '41', [target], [{ ...current, id: '52' }])).toBe(false);
    expect(
      matchesBindingReceipt(
        receipt,
        '41',
        [{ ...target, native_services: ['responses'] }],
        [current],
      ),
    ).toBe(false);

    const other = { ...target, endpoint_key_id: '22' };
    const grouped = { ...target, targets: [target, other] };
    const saved = { ...current, targets: [target, other] } as Binding;
    expect(matchesBindingReceipt(receipt, '41', [grouped], [saved])).toBe(true);
    expect(
      matchesBindingReceipt(
        receipt,
        '41',
        [grouped],
        [{ ...saved, targets: [...saved.targets].reverse() }],
      ),
    ).toBe(false);
  });
  it('rejects a receipt for another selected service or key before reading its resources', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const intent = { kind: 'refresh' as const, endpointId: '1', keyId: '2' };
    const status: ResourceStatus = {
      status: 'recorded',
      stage: 'catalog_refresh',
      result: { endpoint_id: '3', endpoint_key_id: '2', operation_id: 'op_AAAAAAAAAAAAAAAAAAAAAA' },
    };
    await expect(
      readResourceResult(intent, status, new AbortController().signal),
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
