import { CancelledError } from '@tanstack/react-query';
import { invalidResponse } from '@shared/operations/wire';
import { announcementDismissalKey } from './data';
import type {
  HomeAnnouncementLoader,
  HomeAnnouncementPage,
  HomeAnnouncementSummary,
} from '../core/types';

function readAnnouncementDismissal(key: string): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function isVisible(
  item: HomeAnnouncementSummary,
  accountId: string,
  dismissedKeys: ReadonlySet<string>,
) {
  if (!item.dismissible) return true;
  const key = announcementDismissalKey(accountId, item);
  return !dismissedKeys.has(key) && !readAnnouncementDismissal(key);
}

export function visibleHomeAnnouncements(
  pages: readonly HomeAnnouncementPage[],
  accountId: string,
  dismissedKeys: ReadonlySet<string>,
  limit = 3,
): HomeAnnouncementSummary[] {
  const visible: HomeAnnouncementSummary[] = [];
  const seen = new Set<string>();
  for (const { data } of pages) {
    for (const item of data) {
      if (seen.has(item.id) || !isVisible(item, accountId, dismissedKeys)) continue;
      visible.push(item);
      seen.add(item.id);
      if (visible.length === limit) return visible;
    }
  }
  return visible;
}

export async function loadHomeAnnouncementWindow(
  loader: HomeAnnouncementLoader,
  accountId: string,
  dismissedKeys: ReadonlySet<string>,
  signal?: AbortSignal,
  cursor: string | null = null,
): Promise<HomeAnnouncementPage> {
  let selected: HomeAnnouncementSummary[] = [];
  // Brent's cycle detector retains one checkpoint, regardless of the number
  // of hidden pages. Cancellation, the end cursor or three visible summaries
  // end a valid scan; a fixed page cap would hide later notices.
  let checkpoint: string | null = null;
  let power = 1;
  let span = 0;
  for (;;) {
    if (signal?.aborted) throw new CancelledError();
    const page = await loader(cursor, signal);
    if (signal?.aborted) throw new CancelledError();
    const combined = selected.length ? { ...page, data: [...selected, ...page.data] } : page;
    selected = visibleHomeAnnouncements([combined], accountId, dismissedKeys);
    // Closing a card can reveal the rest of this response without another GET.
    if (selected.length === 3) return combined;
    const next = page.next_cursor;
    if (next === null) return { data: selected, next_cursor: null };
    if (next === cursor || next === checkpoint) invalidResponse('home announcement cursor');
    span += 1;
    if (span === power) {
      checkpoint = next;
      power = Math.min(power * 2, Number.MAX_SAFE_INTEGER);
      span = 0;
    }
    cursor = next;
  }
}
