import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { conflictOrUnknown, operationKey } from '@shared/operations/api';
import { clearStationSession } from '@shared/charityManagement';
import { isAccountChanged, isForbidden, isUnauthorized } from '@shared/query/http';
import { debugV2Keys, useCurrentDebugAccount } from '../features/debug/useDebugV2';
import { getDebugSession, stopDebugSession } from '../features/debug/v2api';
import type { DebugSessionMetadata } from '../features/debug/v2types';

export function ActiveDebugBanner({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const location = useLocation();
  const client = useQueryClient();
  const [stopping, setStopping] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const currentAccount = useCurrentDebugAccount(accountId);
  const sessionQuery = useQuery({
    queryKey: debugV2Keys.session(accountId),
    queryFn: ({ signal }) => getDebugSession(accountId, signal),
    enabled: Boolean(accountId),
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const session = sessionQuery.data;
  if (!session || !session.active || sessionQuery.error) return null;

  const executeStop = async (revision: string, confirmInflight: boolean) => {
    if (stopping || !currentAccount()) return;
    setStopping(true);
    try {
      await stopDebugSession(accountId, revision, confirmInflight, operationKey());
      if (!currentAccount()) return;
      const stopped: DebugSessionMetadata = { active: false };
      client.setQueryData(debugV2Keys.session(accountId), stopped);
      setConfirmOpen(false);
    } catch (error) {
      if (!currentAccount() || isAccountChanged(error)) return;
      if (isUnauthorized(error) || isForbidden(error)) {
        client.setQueryData(debugV2Keys.session(accountId), {
          active: false,
        } satisfies DebugSessionMetadata);
        if (isUnauthorized(error)) clearStationSession(client, 'steward');
      } else if (conflictOrUnknown(error)) {
        await sessionQuery.refetch();
      }
      if (currentAccount()) setConfirmOpen(false);
    } finally {
      if (currentAccount()) setStopping(false);
    }
  };

  const onStopClick = () => {
    if (session.inflight_count > 0) {
      setConfirmOpen(true);
      return;
    }
    void executeStop(session.revision, false);
  };

  const onDebugPage = location.pathname === '/debug';
  if (onDebugPage) return null;

  return (
    <>
      <div className="nb-shell-status user-debug-active-banner" role="status">
        <div className="nb-note nb-note--warn user-debug-active-banner__inner">
          <span className="user-debug-active-banner__text">
            {t(
              session.mode === 'live'
                ? 'user.debug.banner.activeLive'
                : 'user.debug.banner.activeDry',
            )}
          </span>
          <div className="nb-actions">
            <Link className="nb-btn nb-btn--secondary nb-btn--sm" to="/debug">
              {t('user.debug.banner.openDebug')}
            </Link>
            <button
              type="button"
              className="nb-btn nb-btn--danger nb-btn--sm"
              disabled={stopping}
              onClick={onStopClick}
            >
              {stopping ? t('common.working') : t('user.debug.banner.stopNow')}
            </button>
          </div>
        </div>
      </div>
      {confirmOpen ? (
        <ConfirmDialog
          open
          danger
          busy={stopping}
          title={t('user.debug.confirm.stopTitle')}
          description={t('user.debug.confirm.stopInflightBody')}
          confirmLabel={t('user.debug.confirm.stopAction')}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={() => void executeStop(session.revision, true)}
        />
      ) : null}
    </>
  );
}
