import { useCallback, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, isApiError } from '@shared/query/http';
import {
  captureStationSession,
  stationSessionMatches,
  StationSessionChangedError,
} from '@shared/charityManagement';
import {
  AppearanceContext,
  appearanceKey,
  eligibleMoment,
  type AppearancePort,
  type AppearanceState,
} from './context';
import { BackgroundPlayback } from './playback';
import { AppearanceBackdrop } from './AppearanceBackdrop';
import './appearance.css';
import { ConfiguredArtworkPolicy } from '@shared/artwork/policy';
import { useArtworkPolicy } from '@shared/artwork/context';

const defaults: AppearanceState = { selected: 'default', unlocked: ['default'], updated_at: null };

export function AppearanceProvider({
  port,
  children,
  backdropInShell = false,
}: {
  port: AppearancePort | null;
  backdropInShell?: boolean;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const scope = port?.scope ?? 'anonymous';
  const key = appearanceKey(scope);
  const query = useQuery({
    queryKey: key,
    queryFn: () => port!.load(),
    enabled: port !== null,
    staleTime: 60_000,
    retry: false,
  });
  const mutation = useMutation({
    mutationFn: ({ id, moment }: { id: string; moment?: string }) => port!.select(id, moment),
    onSuccess: (state) => client.setQueryData(key, state),
  });
  const state = port && !query.error ? (query.data ?? defaults) : defaults;
  const policy = useArtworkPolicy();
  const effectiveMoment = eligibleMoment(state);
  const effectiveSelected =
    state.unlocked.includes(state.selected) && policy.allowed('appearance:' + state.selected)
      ? state.selected
      : 'default';
  useLayoutEffect(() => {
    document.documentElement.dataset.appearance = effectiveSelected;
    return () => {
      delete document.documentElement.dataset.appearance;
    };
  }, [effectiveSelected]);
  const refresh = useCallback(() => {
    void client.invalidateQueries({ queryKey: appearanceKey(scope) });
  }, [client, scope]);
  return (
    <BackgroundPlayback
      sceneKey={
        scope + '/' + effectiveSelected + '/' + (state.moment ?? '') + '/' + policy.disabled
      }
    >
      <AppearanceContext
        value={
          port
            ? {
                state,
                pending: query.isPending,
                error: query.error,
                saving: mutation.isPending,
                select: async (id, moment) => {
                  await mutation.mutateAsync({ id, moment });
                },
                refresh,
              }
            : null
        }
      >
        {!backdropInShell && (
          <AppearanceBackdrop selected={effectiveSelected} moment={effectiveMoment} />
        )}
        {children}
      </AppearanceContext>
    </BackgroundPlayback>
  );
}

export function AccountAppearance({
  account,
  children,
}: {
  account?: string;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const port = useMemo<AppearancePort | null>(() => {
    if (!account) return null;
    const sessionKey = ['user', 'session'] as const;
    const bound = async (selection?: { selected: string; moment?: string }) => {
      const owner = client.getQueryData<{ user: { id: string } }>(sessionKey);
      if (owner?.user.id !== account) throw new StationSessionChangedError();
      const session = captureStationSession(client, 'steward');
      try {
        const state = await apiFetch<AppearanceState>('/api/appearance', {
          headers: { 'X-Expected-User-ID': account },
          method: selection ? 'POST' : 'GET',
          json: selection,
        });
        if (!stationSessionMatches(client, 'steward', session))
          throw new StationSessionChangedError();
        return state;
      } catch (error) {
        if (
          isApiError(error) &&
          error.status === 409 &&
          stationSessionMatches(client, 'steward', session)
        ) {
          // Another tab signed in to a different account. Refresh identity, never replay a choice.
          void client.invalidateQueries({ queryKey: sessionKey, exact: true });
        }
        throw error;
      }
    };
    return {
      scope: account,
      load: () => bound(),
      select: (selected, moment) => bound({ selected, moment }),
    };
  }, [account, client]);
  return (
    <ConfiguredArtworkPolicy>
      <AppearanceProvider backdropInShell key={account ?? 'anonymous'} port={port}>
        {children}
      </AppearanceProvider>
    </ConfiguredArtworkPolicy>
  );
}
