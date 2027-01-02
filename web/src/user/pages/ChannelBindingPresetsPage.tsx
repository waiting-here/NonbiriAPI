import { useQueryClient } from '@tanstack/react-query';
import { hasStewardPermission } from '@shared/operations/stewardPermissions';
import { StewardPermissionNotice } from '@shared/components/StewardPermissionNotice';
import { ChannelBindingPresets } from '@shared/components/charity/ChannelBindingPresets';
import { StationReadState } from '@shared/components/StationReadState';
import { useUserSession } from '../data';
import { StewardWorkspaceNav } from '../components/StewardWorkspaceNav';
import { UserPageGate } from '../components/UserPageGate';
import '@shared/operations/operations.css';
export function ChannelBindingPresetsPage() {
  const session = useUserSession();
  const client = useQueryClient();
  if (session.isPending || session.error) return <StationReadState query={session} />;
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
