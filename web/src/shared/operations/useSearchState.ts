import { useCallback, useContext, useEffectEvent, useLayoutEffect } from 'react';
import {
  createSearchParams,
  UNSAFE_DataRouterContext,
  useLocation,
  useSearchParams,
  type SetURLSearchParams,
} from 'react-router';

interface PendingSearchUpdate {
  params: URLSearchParams;
  state: unknown;
}

type SearchEntry = ReturnType<typeof useLocation>;
type RestoreFields = (attempted: URLSearchParams, actual: URLSearchParams) => void;
const pending = new WeakMap<SearchEntry, PendingSearchUpdate>();
const observers = new WeakMap<SearchEntry, { listeners: Set<RestoreFields>; stop: () => void }>();

/** Back can restore the very same entry before React renders the intermediate URL.
 * In that case neither the location nor its search string changes during render. */
export function useSearchEntry(onReturn?: RestoreFields) {
  const location = useLocation();
  const router = useContext(UNSAFE_DataRouterContext)?.router;
  const restore = useEffectEvent((attempted: URLSearchParams, actual: URLSearchParams) =>
    onReturn?.(attempted, actual),
  );
  useLayoutEffect(() => {
    if (!router) return;
    let observer = observers.get(location);
    if (!observer) {
      const listeners = new Set<RestoreFields>();
      let lastKey = router.state.location.key;
      const stop = router.subscribe(({ historyAction, location: next }) => {
        const previous = lastKey;
        lastKey = next.key;
        if (historyAction !== 'POP' || next.key !== location.key || previous === next.key) return;
        const abandoned = pending.get(location);
        if (!abandoned) return;
        pending.delete(location);
        const actual = new URLSearchParams(location.search);
        for (const listener of listeners) listener(abandoned.params, actual);
      });
      observer = { listeners, stop };
      observers.set(location, observer);
    }
    const listener: RestoreFields = (attempted, actual) => restore(attempted, actual);
    observer.listeners.add(listener);
    return () => {
      observer.listeners.delete(listener);
      if (!observer.listeners.size) {
        observer.stop();
        observers.delete(location);
        pending.delete(location);
      }
    };
  }, [router, location]);
  return location;
}

export function pendingFilterValues(location: SearchEntry, name: string) {
  return pending.get(location)?.params.getAll(name);
}

export function discardPendingSearchState(location: SearchEntry): void {
  pending.delete(location);
}

/** Compose successive control edits before a router transition has rendered. */
export function useSearchState(): readonly [URLSearchParams, SetURLSearchParams] {
  const location = useSearchEntry();
  const [params, setParams] = useSearchParams();
  const update = useCallback<SetURLSearchParams>(
    (value, options) => {
      const pendingUpdate = pending.get(location);
      const previous = pendingUpdate?.params ?? params;
      const next = createSearchParams(
        typeof value === 'function' ? value(new URLSearchParams(previous)) : value,
      );
      const hasExplicitState =
        options !== undefined && Object.prototype.hasOwnProperty.call(options, 'state');
      if (next.toString() === previous.toString() && !hasExplicitState) return;
      const state = hasExplicitState
        ? options?.state
        : pendingUpdate
          ? pendingUpdate.state
          : location.state;
      pending.set(location, { params: next, state });
      setParams(next, { ...(options ?? {}), state });
    },
    [location, params, setParams],
  );
  return [params, update];
}
