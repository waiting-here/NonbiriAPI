import { StationReadState } from '@shared/components/StationReadState';
import type { ReactNode } from 'react';
import { AuthRequired } from '@shared/components/States';
import { isNotFoundError, isUnauthorized } from '@shared/query/http';
import { useUserSession } from '../data';

export function UserPageGate({ children }: { children: ReactNode }) {
  const session = useUserSession();
  if (session.isPending || (session.error && !session.data?.user)) {
    if (isUnauthorized(session.error) || isNotFoundError(session.error))
      return <AuthRequired station="user" />;
    return <StationReadState query={session} />;
  }
  if (!session.data?.user) return <AuthRequired station="user" />;
  return <>{children}</>;
}
