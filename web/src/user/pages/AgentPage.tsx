import { AgentWorkspace } from '@shared/agent/AgentWorkspace';
import { StationReadState } from '@shared/components/StationReadState';
import { StewardPermissionNotice } from '@shared/components/StewardPermissionNotice';
import { TimeContextProvider } from '@shared/components/TimeContext';
import { StewardWorkspaceNav } from '../components/StewardWorkspaceNav';
import { UserPageGate } from '../components/UserPageGate';
import { useUserSession } from '../data';
export function AgentPage() {
  const session = useUserSession();
  if (session.isPending || session.error)
    return (
      <div className="page">
        <StationReadState query={session} />
      </div>
    );
  const user = session.data?.user;
  if (!user || ![5, 6].includes(user.effective_level) || user.is_banned)
    return (
      <div className="page">
        <StewardPermissionNotice />
      </div>
    );
  const account = [user.id, user.effective_level, user.steward_permissions?.revision ?? '0'].join(
    ':',
  );
  return (
    <UserPageGate>
      <TimeContextProvider station="steward">
        <AgentWorkspace
          key={account}
          role="steward"
          account={account}
          subnav={<StewardWorkspaceNav user={user} />}
        />
      </TimeContextProvider>
    </UserPageGate>
  );
}
