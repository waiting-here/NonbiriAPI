import { createContext, useEffect, useEffectEvent, useRef } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { responseOutcomeUnknown } from '@shared/operations/api';
import { invalidResponse } from '@shared/operations/wire';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { useUserSession, userKeys, type UserSessionResponse } from '../../data';
import { patchCharityProfile, patchGameProfile } from '../../features/core/api';
import { coreKeys } from '../../features/core/queries';

export type ProfileField = 'game_profile_public' | 'charity_profile_public';

const currentUser = (client: QueryClient) =>
  client.getQueryData<UserSessionResponse>(userKeys.session)?.user;

async function recheckPrivacy(client: QueryClient, account: string) {
  if (currentUser(client)?.id !== account) return;
  await client.invalidateQueries({ queryKey: userKeys.session, exact: true });
  const fresh = currentUser(client);
  if (fresh?.id !== account || client.getQueryState(userKeys.session)?.isInvalidated) return;
  void client.invalidateQueries({ queryKey: coreKeys.me(account), exact: true });
  return fresh;
}

export function useProfileVisibility(field: ProfileField, notify?: () => void) {
  const client = useQueryClient();
  const session = useUserSession(false);
  const account = session.data?.user.id;
  const save = useRetainedOperation(
    async (value: boolean, key, context) => {
      const patch = field === 'game_profile_public' ? patchGameProfile : patchCharityProfile;
      if (!account) invalidResponse('profile account');
      try {
        const { user } = await patch(
          account,
          value,
          { idempotencyKey: key, actionId: key },
          context.signal,
        );
        context.commit(() => {
          if (account !== user.id) invalidResponse('saved profile identity');
          // Mounted pages re-read the live session below. An old receipt must
          // never briefly enable a public action after another tab opted out.
          const query = client.getQueryCache().find({ queryKey: userKeys.session, exact: true });
          if (!query?.isActive()) {
            client.setQueryData<UserSessionResponse>(userKeys.session, (old) =>
              old?.user.id === user.id
                ? { ...old, user: { ...old.user, [field]: user[field] } }
                : old,
            );
          }
        });
      } catch (error) {
        if (context.isCurrent() && responseOutcomeUnknown(error)) notify?.();
        throw error;
      }
      notify?.();
    },
    async (value, error, context) => {
      if (!account) return;
      const fresh = await recheckPrivacy(client, account);
      context.assertCurrent();
      void client.invalidateQueries({
        queryKey:
          field === 'game_profile_public' ? ['user', 'games'] : ['user', 'games', 'rankings'],
      });
      if (responseOutcomeUnknown(error) && fresh?.[field] === value)
        return { operationConfirmed: true };
    },
    ['user'],
  );
  // Another tab or a session refresh may also reveal the result of a lost
  // response. Finish that intent before a later choice can reuse its key.
  const observed =
    save.outcome === 'unknown' &&
    !save.isPending &&
    !session.error &&
    !!session.data &&
    session.data.user[field] === save.variables;
  const confirm = useEffectEvent(() => void save.check());
  useEffect(() => {
    if (observed) confirm();
  }, [observed]);
  return {
    session,
    save,
    checking: save.isChecking || observed,
    visible: save.isPending ? save.variables : session.data?.user[field],
  };
}

export type ProfileSetting = ReturnType<typeof useProfileVisibility>;
export const VisibilitySettings = createContext<Record<ProfileField, ProfileSetting> | null>(null);

export function useVisibilitySettings() {
  const client = useQueryClient();
  const channel = useRef<BroadcastChannel | null>(null);
  const notify = () => {
    // Peers read their own authenticated session. No account or choice leaves the tab.
    try {
      channel.current?.postMessage('changed');
    } catch {
      // A closing or restricted channel cannot change the outcome of the write.
    }
  };
  const game = useProfileVisibility('game_profile_public', notify);
  const charity = useProfileVisibility('charity_profile_public', notify);
  const account = game.session.data?.user.id;
  useEffect(() => {
    if (!account) return;
    const refresh = async () => {
      const previous = currentUser(client);
      const user = await recheckPrivacy(client, account);
      if (!user || !previous) return;
      if (user.game_profile_public !== previous.game_profile_public)
        void client.invalidateQueries({ queryKey: ['user', 'games'] });
      else if (user.charity_profile_public !== previous.charity_profile_public)
        void client.invalidateQueries({ queryKey: ['user', 'games', 'rankings'] });
    };
    try {
      const peer = new BroadcastChannel('nb.profile.visibility');
      channel.current = peer;
      peer.onmessage = ({ data }) => {
        if (data === 'changed') void refresh();
      };
      return () => {
        channel.current = null;
        peer.close();
      };
    } catch {
      // In a browser without a usable channel, recheck when returning to a setting.
      const onFocus = () => {
        if (document.querySelector('#game-privacy, .rank-privacy')) void refresh();
      };
      window.addEventListener('focus', onFocus);
      return () => window.removeEventListener('focus', onFocus);
    }
  }, [account, client]);
  return { game_profile_public: game, charity_profile_public: charity };
}
