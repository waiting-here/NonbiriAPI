import { createContext, startTransition, useCallback, useContext, useRef } from 'react';
import { useSearchState } from '@shared/operations/useSearchState';
import type { TaskKind } from './api';
import { clearSelection, setWindow, type ReviewSearch } from './auditWindow';
import type { Cursor, ReviewTime } from './livePage';

export interface Position {
  identity: string;
  time: ReviewTime;
  pages: Cursor[];
}

// A shared-IP page cursor can itself be an address. Keep page boundaries
// in the mounted review only, including trips to an account and back.
export const Paging = createContext<{
  current?: Position;
  set: (page: Position) => void;
  generation: number;
  restart: () => void;
}>({ set: () => {}, generation: 0, restart: () => {} });

// Commit the new URL and page reset together. Otherwise the old filters
// can briefly start another first-page request while the router is updating.
export function useReviewSearch(kind: TaskKind) {
  const [, setParams] = useSearchState();
  const { restart } = useContext(Paging);
  return (
    value: ReviewSearch = { kind: 'total', signal: kind === 'users' ? 'any' : undefined },
  ) => {
    startTransition(() => {
      restart();
      setParams((previous) => {
        const p = new URLSearchParams(previous);
        clearSelection(p, kind);
        setWindow(p, value);
        return p;
      });
    });
  };
}

// Only a deliberate page turn should move focus. Polling, history navigation
// and trips back from individual accounts also mount a new list.
export function useReviewPageTurn() {
  const origin = useRef<Element | null>(null);
  const request = () => {
    origin.current = document.activeElement;
  };
  const reveal = useCallback((node: HTMLElement | null) => {
    if (!node || !origin.current) return;
    const previous = origin.current;
    origin.current = null;
    if (document.activeElement !== document.body && document.activeElement !== previous) return;
    node.focus({ preventScroll: true });
    node.scrollIntoView?.({ block: 'start', behavior: 'instant' });
  }, []);
  return { request, reveal };
}
