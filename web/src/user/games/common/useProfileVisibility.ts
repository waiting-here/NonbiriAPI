import { useQueryClient } from '@tanstack/react-query';
import { invalidResponse } from '@shared/operations/wire';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { useUserSession, userKeys, type UserSessionResponse } from '../../data';
import { patchCharityProfile, patchGameProfile } from '../../features/core/api';
import { coreKeys } from '../../features/core/queries';

export function useProfileVisibility(field: 'game_profile_public' | 'charity_profile_public') {
  const client = useQueryClient();
  const session = useUserSession(false);
  const save = useRetainedOperation(
    async (value: boolean, key, context) => {
      const patch = field === 'game_profile_public' ? patchGameProfile : patchCharityProfile;
      const account = session.data?.user.id;
      if (!account) invalidResponse('profile account');
      const { user } = await patch(
        account,
        value,
        { idempotencyKey: key, actionId: key },
        context.signal,
      );
      context.commit(() => {
        if (account !== user.id) invalidResponse('saved profile identity');
        const checkingSession = client.getQueryState(userKeys.session)?.fetchStatus === 'fetching';
        for (const queryKey of [userKeys.session, coreKeys.me(user.id)]) {
          void client.cancelQueries({ queryKey, exact: true });
          client.setQueryData<UserSessionResponse>(queryKey, (old) =>
            old?.user.id === user.id
              ? { ...old, user: { ...old.user, [field]: user[field] } }
              : old,
          );
        }
        if (checkingSession)
          void client.invalidateQueries({ queryKey: userKeys.session, exact: true });
      });
    },
    (_value, error) => {
      if (error) void client.invalidateQueries({ queryKey: userKeys.session, exact: true });
      void client.invalidateQueries({
        queryKey:
          field === 'game_profile_public' ? ['user', 'games'] : ['user', 'games', 'rankings'],
      });
    },
    ['user'],
  );
  return { session, save, visible: save.isPending ? save.variables : session.data?.user[field] };
}
