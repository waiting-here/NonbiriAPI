import { useEffect, useState } from 'react';
import { useBatchStepFocus, useDetailNavigation } from './useDetailNavigation';
import type { PagePager } from './usePagePager';
import { useSearchState } from './useSearchState';

/** The detail lists the keys in the same order as the paged read. */
export function useDonationKeyPage(
  keys: readonly { id: string }[],
  pager: Pick<PagePager, 'page' | 'pageSize'>,
) {
  const [params, setParams] = useSearchState();
  const [visit, setVisit] = useState(0);
  const selected = params.getAll('donation_key');
  const index = selected.length === 1 ? keys.findIndex((key) => key.id === selected[0]) : -1;
  const focusKey = keys[index]?.id;
  const pageFor = (position: number) => String(Math.floor(position / pager.pageSize) + 1);
  const page = focusKey ? pageFor(index) : pager.page;

  // The key can move as others expire or the saved page size changes.
  // Read its page immediately, then correct the link without adding a history entry.
  useEffect(() => {
    if (!focusKey || params.get('donation_keys_page') === page) return;
    setParams(
      (next) => {
        if (next.get('donation_key') === focusKey) next.set('donation_keys_page', page);
        return next;
      },
      { replace: true },
    );
  }, [focusKey, page, params, setParams]);

  function pageForKey(id: string) {
    const target = keys.findIndex((key) => key.id === id);
    return target < 0 ? undefined : pageFor(target);
  }

  function choose(id: string, reset?: (params: URLSearchParams) => void) {
    const targetPage = pageForKey(id);
    if (!targetPage) return;
    if (id === focusKey) setVisit((current) => current + 1);
    setParams((next) => {
      reset?.(next);
      next.set('donation_key', id);
      next.set('donation_keys_page', targetPage);
      return next;
    });
  }

  return {
    page,
    pageForKey,
    focusKey,
    missing: selected.length > 0 && !focusKey,
    selection: focusKey ? `${focusKey}:${visit}` : '',
    choose,
  };
}

export function useDonationKeyTarget(
  lookup: ReturnType<typeof useDonationKeyPage>,
  query: {
    data: { data: readonly { id: string }[] } | undefined;
    error: unknown;
    isPlaceholderData: boolean;
    isPending: boolean;
  },
  { ready = true, enabled = true } = {},
) {
  // A font or viewport change can reflow the donation above the key
  // after the first reveal. Stop following it as soon as the reader moves.
  const onHeadingFocus = useBatchStepFocus();
  const settled = !query.isPlaceholderData && !query.isPending;
  const found = !query.error && query.data?.data.some((key) => key.id === lookup.focusKey);
  const { detailRef } = useDetailNavigation<HTMLDivElement, HTMLElement>(
    enabled ? lookup.selection : '',
    // Browser Back can restore the old position of the return button just
    // after focus moves to a key. Reveal it once layout has settled.
    ready && settled ? 'after-layout' : false,
  );
  // A stale directory or a failed read should take the reader to the notice,
  // never to a different key at the same position on the page.
  return {
    missing: lookup.missing || Boolean(lookup.focusKey && !found && settled && !query.error),
    resultsRef: found ? undefined : detailRef,
    targetFor: (id: string) =>
      found && id === lookup.focusKey
        ? { selection: lookup.selection, headingRef: detailRef, onHeadingFocus }
        : undefined,
  };
}
