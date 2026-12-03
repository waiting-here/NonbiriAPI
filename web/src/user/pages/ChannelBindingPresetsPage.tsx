import { useQueryClient } from '@tanstack/react-query';
import { hasStewardPermission } from '@shared/operations/stewardPermissions';
import { StewardPermissionNotice } from '@shared/components/StewardPermissionNotice';
import { ChannelBindingPresets } from '@shared/components/charity/ChannelBindingPresets';
import { ErrorState, LoadingState } from '@shared/components/States';
import { useUserSession } from '../data';
import { StewardWorkspaceNav } from '../components/StewardWorkspaceNav';
import { UserPageGate } from '../components/UserPageGate';
import '@shared/operations/operations.css';
export function ChannelBindingPresetsPage() {
  const session = useUserSession();
  const client = useQueryClient();
  if (session.isPending) return <LoadingState />;
  if (session.error)
    return <ErrorState error={session.error} onRetry={() => void session.refetch()} />;
  const user = session.data?.user;
  return (
    <UserPageGate>
      {user && hasStewardPermission(user, 'charity.presets') ? (
        <ChannelBindingPresets
          key={user.id}
          role="steward"
          accountId={`steward:${user.id}`}
          subnav={<StewardWorkspaceNav user={user} />}
          onCapabilityLoss={() => {
            void client.invalidateQueries({ queryKey: ['user', 'session'] });
          }}
        />
      ) : (
        <div className="page nb-stack">
          <StewardWorkspaceNav user={user} />
          <StewardPermissionNotice />
        </div>
      )}
    </UserPageGate>
  );
}
