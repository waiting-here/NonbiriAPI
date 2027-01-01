import { useEffectEvent, useLayoutEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  captureStationSession,
  clearStationSession,
  stationSessionMatches,
  type StationSessionSnapshot,
} from '@shared/charityManagement';
import { Button, Note } from '@shared/components/ui';
import { NoticePage } from '@shared/components/States';
import { isMfaRequired } from '@shared/query/http';
import { observeSessionChallenge } from '@shared/query/sessionChallenge';
import { useUserSession, userKeys, type UserSessionResponse } from '../../data';
import { isPublicReadingPage } from '../../publicReading';
import { MfaChallenge } from './MfaChallenge';

type LoginSnapshot = StationSessionSnapshot & { mfaSession?: string };

function currentLogin(client: ReturnType<typeof useQueryClient>, snapshot: LoginSnapshot) {
  return (
    stationSessionMatches(client, 'steward', snapshot) &&
    client.getQueryData<UserSessionResponse>(userKeys.session)?.mfaSession === snapshot.mfaSession
  );
}

export function MfaRecovery({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const { t } = useTranslation();
  // Disabled observer tracks account changes without an additional bootstrap request.
  const session = useUserSession(false);
  const [pending, setPending] = useState<LoginSnapshot | null>(null);
  const [open, setOpen] = useState(false);
  const [accountChanged, setAccountChanged] = useState(false);
  const [recovered, setRecovered] = useState<LoginSnapshot | null>(null);
  const { pathname } = useLocation();
  const handleAccountChange = useEffectEvent(() => {
    // Public notices can stay mounted as a guest. Never reopen a live
    // claim or report form under the next account.
    if (isPublicReadingPage(pathname)) clearStationSession(client, 'steward');
    else setAccountChanged(true);
  });
  // Subscribe before a child starts an account stream in its mount effect.
  useLayoutEffect(
    () =>
      observeSessionChallenge((account) => {
        let snapshot: LoginSnapshot;
        try {
          const login = client.getQueryData<UserSessionResponse>(userKeys.session);
          if (account !== undefined && login?.user.id !== account) return;
          snapshot = {
            ...captureStationSession(client, 'steward'),
            mfaSession: login?.mfaSession,
          };
        } catch {
          return;
        }
        return (code) => {
          if (!currentLogin(client, snapshot)) return;
          if (code === 'unauthorized') {
            clearStationSession(client, 'steward');
            return;
          }
          if (code === 'account_changed') {
            handleAccountChange();
            return;
          }
          if (code !== 'mfa_required') {
            // A late denial must not freeze an account that has already recovered.
            void client.refetchQueries(
              { queryKey: ['user', 'session'], exact: true },
              { cancelRefetch: false },
            );
            return;
          }
          setRecovered(null);
          setPending(snapshot);
          setOpen(true);
        };
      }),
    [client],
  );
  if (accountChanged) {
    return (
      <main id="main" className="mfa-recovery" tabIndex={-1}>
        <NoticePage
          titleKey="common.gachaAccountChanged"
          bodyKey="common.checkAccountBeforeRetry"
          icon="account"
          actions={
            <Button type="button" variant="primary" onClick={() => window.location.reload()}>
              {t('common.reload')}
            </Button>
          }
        />
      </main>
    );
  }
  const current = Boolean(session.data && pending && currentLogin(client, pending));
  const recover = async () => {
    const snapshot = pending;
    setPending(null);
    setOpen(false);
    await client.refetchQueries({ queryKey: ['user', 'session'], exact: true });
    if (!snapshot || !currentLogin(client, snapshot)) return;
    // Only reads blocked by MFA resume. Mutation observers retain their original failure.
    await client.refetchQueries({
      predicate: (query) => query.isActive() && isMfaRequired(query.state.error),
    });
    if (currentLogin(client, snapshot)) setRecovered(snapshot);
  };
  return (
    <>
      {current && !open ? (
        <div className="mfa-recovery">
          <Note
            tone="warn"
            action={
              <Button type="button" variant="primary" onClick={() => setOpen(true)}>
                {t('mfa.verify')}
              </Button>
            }
          >
            {t('mfa.recoveryDescription')}
          </Note>
        </div>
      ) : null}
      {recovered && session.data && currentLogin(client, recovered) ? (
        <div className="mfa-recovery">
          <Note tone="ok">{t('mfa.recovered')}</Note>
        </div>
      ) : null}
      {children}
      {current && open ? (
        <MfaChallenge
          key={`${pending?.subject}:${pending?.generation}:${pending?.mfaSession}`}
          sessionCheck={pending?.mfaSession}
          dialog
          onCancel={() => setOpen(false)}
          onSuccess={recover}
        />
      ) : null}
    </>
  );
}
