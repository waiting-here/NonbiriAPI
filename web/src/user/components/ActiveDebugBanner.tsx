import { useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { conflictOrUnknown, operationKey } from '@shared/operations/api';
import { clearStationSession } from '@shared/charityManagement';
import { ApiError, isAccountChanged, isForbidden, isUnauthorized } from '@shared/query/http';
import {
  debugV2Keys,
  useCurrentDebugAccount,
  useDebugConfirmation,
} from '../features/debug/useDebugV2';
import {
  type ActiveDebugSession,
  getDebugSession,
  sameDebugTarget,
  stopDebugSession,
} from '../features/debug/v2api';
import type { DebugSessionMetadata } from '../features/debug/v2types';

export function ActiveDebugBanner({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const location = useLocation();
  const client = useQueryClient();
  const [stopping, setStopping] = useState(false);
  const [message, setMessage] = useState<
    'sessionChanged' | 'resultUnknown' | 'operationFailed' | null
  >(null);
  const retry = useRef<{ target: ActiveDebugSession; key: string } | null>(null);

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
  const { pending, changed, setConfirmation } = useDebugConfirmation(
    sessionQuery.error ? undefined : session,
  );
  if (!session || !session.active || sessionQuery.error) return null;

  const executeStop = async (target: ActiveDebugSession) => {
    if (stopping || !currentAccount()) return;
    setStopping(true);
    try {
      const previous = retry.current;
      const key =
        previous &&
        sameDebugTarget(previous.target, target) &&
        previous.target.inflight_count === target.inflight_count
          ? previous.key
          : operationKey();
      retry.current = { target, key };
      await stopDebugSession(accountId, target, target.inflight_count > 0, key);
      if (!currentAccount()) return;
      retry.current = null;
      setConfirmation(null);
      const queryKey = debugV2Keys.session(accountId);
      if (!sameDebugTarget(target, client.getQueryData<DebugSessionMetadata>(queryKey))) {
        await sessionQuery.refetch();
        return;
      }
      void client.cancelQueries({ queryKey, exact: true });
      client.setQueryData(queryKey, { active: false } satisfies DebugSessionMetadata);
    } catch (error) {
      if (!currentAccount() || isAccountChanged(error)) return;
      if (isUnauthorized(error) || isForbidden(error)) {
        client.setQueryData(debugV2Keys.session(accountId), {
          active: false,
        } satisfies DebugSessionMetadata);
        if (isUnauthorized(error)) clearStationSession(client, 'steward');
      } else if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        retry.current = null;
        setMessage('sessionChanged');
        await sessionQuery.refetch();
      } else if (conflictOrUnknown(error)) {
        setMessage('resultUnknown');
        await sessionQuery.refetch();
      } else {
        retry.current = null;
        setMessage('operationFailed');
      }
      if (currentAccount()) setConfirmation(null);
    } finally {
      if (currentAccount()) setStopping(false);
    }
  };

  const onStopClick = () => {
    setMessage(null);
    if (session.inflight_count > 0) {
      setConfirmation({ action: 'stop', session });
      return;
    }
    void executeStop(session);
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
            {changed || message ? (
              <span className="field-error" role="alert">
                {' '}
                {t(`user.debug.error.${changed ? 'sessionChanged' : message}`)}
              </span>
            ) : null}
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
      {pending ? (
        <ConfirmDialog
          open
          danger
          busy={stopping}
          title={t('user.debug.confirm.stopTitle')}
          description={t('user.debug.confirm.stopInflightBody')}
          confirmLabel={t('user.debug.confirm.stopAction')}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => void executeStop(pending.session)}
        />
      ) : null}
    </>
  );
}
