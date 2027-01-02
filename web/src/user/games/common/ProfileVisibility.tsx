import { useContext, type ReactNode } from 'react';
import { ErrorState } from '@shared/components/States';
import { Toggle } from '@shared/components/ui/Toggle';
import { useGameCopy } from '../copy';
import {
  useProfileVisibility,
  VisibilitySettings,
  type ProfileField,
  type ProfileSetting,
} from './useProfileVisibility';

interface Props {
  field: ProfileField;
  label: ReactNode;
  description: ReactNode;
}

export function ProfileVisibility(props: Props) {
  const shared = useContext(VisibilitySettings);
  return shared ? (
    <Setting {...props} state={shared[props.field]} />
  ) : (
    <StandaloneSetting {...props} />
  );
}

function StandaloneSetting(props: Props) {
  const state = useProfileVisibility(props.field);
  return <Setting {...props} state={state} />;
}

function Setting({ label, description, state }: Props & { state: ProfileSetting }) {
  const { session, save, visible, checking } = state;
  const { text } = useGameCopy();
  if (!session.data?.user) return null;
  if (session.error)
    return (
      <ErrorState
        error={session.error}
        onRetry={
          session.isFetching || checking || save.isPending
            ? undefined
            : () => {
                // Resolve the original intent before a later edit can reuse its identity.
                if (save.outcome === 'unknown') void save.check();
                else void session.refetch();
              }
        }
        retryLabel={text('common.checkPrivacy')}
      />
    );
  return (
    <>
      <Toggle
        label={label}
        description={description}
        checked={!visible}
        disabled={save.isPending || checking || session.isFetching}
        onChange={(checked) => save.mutate(!checked)}
      />
      {save.isPending && <p role="status">{text('common.savingPrivacy')}</p>}
      {save.isSuccess && !session.isFetching && visible !== save.variables && (
        <p role="status">{text('common.privacyChanged')}</p>
      )}
      {save.error && !checking && <ErrorState error={save.error} />}
    </>
  );
}
