import { mapConcurrent } from '@shared/query/mapConcurrent';
import { throwIfAborted } from '@shared/query/cancellation';
import { ApiError } from '@shared/query/http';
import { NATIVE_SERVICES, type NativeService } from '@shared/nativeServices';
import type { DonationUse, UsePage } from './donationUses';

export interface ReviewedUseLabel {
  use_id: string;
  donation_key_id: string;
  native_service: NativeService;
  display_head: string;
  display_tail: string;
  decision: 'approve' | 'reject';
}

export function reviewedUseLabels(
  rows: DonationUse[],
  decision: 'approve' | 'reject',
): ReviewedUseLabel[] {
  return rows.map((row) => ({
    use_id: row.id,
    donation_key_id: row.donation_key_id,
    native_service: row.native_service,
    display_head: row.pending?.display_head ?? row.approved?.display_head ?? '',
    display_tail: row.pending?.display_tail ?? row.approved?.display_tail ?? '',
    decision,
  }));
}

type UseScope = { donationId: string } & (
  | { pendingOnly: true; keyIds?: never }
  | { pendingOnly?: false; keyIds?: readonly string[] | undefined }
);

export async function collectDonationUses(
  read: (page: string) => Promise<UsePage>,
  signal: AbortSignal,
  { donationId, pendingOnly, keyIds }: UseScope,
): Promise<DonationUse[]> {
  throwIfAborted(signal);
  const first = await read('1');
  throwIfAborted(signal);
  const total = Number(first.pagination.total_items);
  const pages = Math.max(1, Math.ceil(total / 100));
  const seen = new Set<string>();
  const changed = () =>
    new ApiError('conflict', 'Donation services changed. Refresh the list.', 409);
  // A donation has at most 100 keys with one use per native service.
  if (total > (keyIds?.length ?? 100) * NATIVE_SERVICES.length) throw changed();
  const accept = ({ data, pagination }: UsePage, page: number) => {
    if (
      pagination.page !== String(page) ||
      pagination.page_size !== 100 ||
      pagination.total_items !== String(total) ||
      pagination.total_pages !== String(pages) ||
      data.length !== Math.min(100, total - (page - 1) * 100)
    )
      throw changed();
    for (const row of data) {
      if (
        seen.has(row.id) ||
        row.donation_id !== donationId ||
        (keyIds && !keyIds.includes(row.donation_key_id)) ||
        (pendingOnly && !row.pending)
      )
        throw changed();
      seen.add(row.id);
    }
    return data;
  };
  const rows = accept(first, 1);
  if (pages === 1) return rows;
  const rest = await mapConcurrent(
    Array.from({ length: pages - 1 }, (_, i) => i + 2),
    signal,
    async (page) => accept(await read(String(page)), page),
  );
  return rows.concat(...rest);
}
