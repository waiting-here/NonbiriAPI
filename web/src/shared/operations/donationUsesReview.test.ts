import { describe, expect, it, vi } from 'vitest';
import { NATIVE_SERVICES } from '@shared/nativeServices';
import { QueryClient } from '@tanstack/react-query';
import { donationUseBatches, refreshKeyUses } from './useDonationUses';
import type { DonationUse, UsePage } from './donationUses';
import { collectDonationUses } from './donationUsesReview';

const row = (id: number, canReview = true) =>
  ({
    id: String(id),
    donation_id: '3',
    donation_key_id: String(Math.ceil(id / NATIVE_SERVICES.length)),
    revision: '7',
    native_service: NATIVE_SERVICES[(id - 1) % NATIVE_SERVICES.length],
    pending: { expected_review_revision: '9' },
    capabilities: { can_review: canReview },
  }) as DonationUse;
const page = (number: number, rows: DonationUse[], total: number): UsePage => ({
  data: rows,
  pagination: {
    page: String(number),
    page_size: 100,
    total_items: String(total),
    total_pages: String(Math.max(1, Math.ceil(total / 100))),
  },
});
const controller = () => new AbortController();

describe('services for a visible key group', () => {
  it('keeps all services for each key together and rejects rows for other members', async () => {
    const keys = Array.from({ length: 100 }, (_, i) => String(i + 1));
    const batches = donationUseBatches(keys);
    const groups = [...new Set(batches.values())];
    expect(groups.flat()).toEqual(keys);
    expect(groups).toHaveLength(20);
    const ids = batches.get('5')!;
    const rows = Array.from({ length: ids.length * NATIVE_SERVICES.length }, (_, index) =>
      row(index + 1),
    );
    expect(rows).toHaveLength(95);
    const read = vi.fn(async () => page(1, rows, rows.length));
    const scope = { donationId: '3', keyIds: ids };
    const result = await collectDonationUses(read, controller().signal, scope);
    expect(result.at(-1)?.donation_key_id).toBe('5');
    expect(read).toHaveBeenCalledOnce();
    read.mockResolvedValueOnce(page(1, [row(96)], 1));
    await expect(collectDonationUses(read, controller().signal, scope)).rejects.toMatchObject({
      code: 'conflict',
    });
  });

  it('invalidates earlier groupings and ignores a late read without invalidating another account or donation', async () => {
    const client = new QueryClient();
    const prefix = ['user', 'donation-uses', '8', '3', 'owner'];
    const previous = [...prefix, ['1', '2', '3']];
    const all = [...prefix, 'all'];
    const overlaps = [...prefix, ['3', '4']];
    const other = [
      [...prefix, ['5', '6']],
      ['user', 'donation-uses', '9', '3', 'owner', ['3']],
      ['user', 'donation-uses', '8', '4', 'owner', ['3']],
      ['admin', 'operations', 'donation-uses', '8', '3', 'admin', ['3']],
    ];
    for (const key of [previous, all, overlaps, ...other]) client.setQueryData(key, 'old');
    let resolve!: (value: string) => void;
    const delayed = new Promise<string>((finish) => {
      resolve = finish;
    });
    const pending = client
      .fetchQuery({ queryKey: previous, queryFn: () => delayed })
      .catch(() => undefined);
    await refreshKeyUses(client, {
      role: 'owner',
      accountId: '8',
      donationId: '3',
      donationKeyId: '3',
    });
    resolve('late');
    await pending;
    for (const key of [previous, all, overlaps])
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    for (const key of other) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    expect(client.getQueryData(previous)).toBe('old');
    client.clear();
  });
});

describe('cross-page donation review', () => {
  it('collects the complete pending set, including blocked material, before the atomic review', async () => {
    const rows = Array.from({ length: 205 }, (_, index) => row(index + 1, index !== 204));
    const read = vi.fn(async (number: string) =>
      page(
        Number(number),
        rows.slice((Number(number) - 1) * 100, Number(number) * 100),
        rows.length,
      ),
    );
    const snapshot = await collectDonationUses(read, controller().signal, {
      donationId: '3',
      pendingOnly: true,
    });
    expect(read.mock.calls.map((call) => call[0])).toEqual(['1', '2', '3']);
    expect(snapshot).toHaveLength(205);
    expect(snapshot[204]!.capabilities.can_review).toBe(false);
  });
  it('rejects changing page counts and cancellation before any write', async () => {
    const signal = controller();
    const read = vi
      .fn()
      .mockResolvedValueOnce(
        page(
          1,
          Array.from({ length: 100 }, (_, index) => row(index + 1)),
          101,
        ),
      )
      .mockResolvedValueOnce(page(2, [], 100));
    await expect(
      collectDonationUses(read, signal.signal, { donationId: '3', pendingOnly: true }),
    ).rejects.toMatchObject({
      code: 'conflict',
    });
    signal.abort();
    const untouched = vi.fn();
    await expect(
      collectDonationUses(untouched, signal.signal, { donationId: '3', pendingOnly: true }),
    ).rejects.toBeDefined();
    expect(untouched).not.toHaveBeenCalled();
  });
});
