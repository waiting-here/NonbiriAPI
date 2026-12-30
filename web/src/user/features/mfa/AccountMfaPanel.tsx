import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { withWordBreaks } from '@shared/components/messageText';
import { Button, Note, Panel, PanelBody, PanelHead } from '@shared/components/ui';
import { ErrorState, LoadingState } from '@shared/components/States';
import { isTemporaryReadError } from '@shared/query/http';
import { getMfa, type MfaStatus } from '@shared/operations/mfa';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { useUserSession } from '../../data';
import { MfaChallenge, MfaSessionNotice } from './MfaChallenge';

function authenticatorText(text: string) {
  return withWordBreaks(text, ['验证器', '浏览器', '开启', '操作', '登录']);
}

export function AccountMfaPanel() {
  const sessionCheck = useUserSession(false).data?.mfaSession;
  return sessionCheck ? (
    <MfaSettings key={sessionCheck} sessionCheck={sessionCheck} />
  ) : (
    <MfaSessionNotice />
  );
}

function MfaSettings({ sessionCheck }: { sessionCheck: string }) {
  const formatDateTime = useDateTimeFormatter();
  const { t } = useTranslation();
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [mode, setMode] = useState<'enable' | 'disable' | 'verify' | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const retryRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (button === document.activeElement) heading.current?.focus();
    };
  }, []);
  const [loading, setLoading] = useState(false);
  const active = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    try {
      const next = await getMfa(sessionCheck, controller.signal);
      if (!controller.signal.aborted) {
        setStatus(next);
        setError(null);
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setLoading(false);
      }
    }
  }, [sessionCheck]);
  useEffect(() => {
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed) void load();
    });
    return () => {
      disposed = true;
      active.current?.abort();
      active.current = null;
    };
  }, [load]);
  return (
    <Panel className="account-mfa">
      <PanelHead
        headingRef={heading}
        title={authenticatorText(t('mfa.accountTitle'))}
        description={authenticatorText(t('mfa.accountDescription'))}
      />
      <PanelBody>
        <div className="mfa-stack">
          {error ? (
            <ErrorState
              error={error}
              retryRef={retryRef}
              retryPending={loading}
              onRetry={isTemporaryReadError(error) ? load : undefined}
            />
          ) : !status ? (
            <LoadingState />
          ) : (
            <>
              <p>{authenticatorText(t(status.enrolled ? 'mfa.enabled' : 'mfa.notEnabled'))}</p>
              {status.required ? <Note>{authenticatorText(t('mfa.requiredPolicy'))}</Note> : null}
              {status.enrolled && status.verified_until ? (
                <p className="mfa-help">
                  {authenticatorText(
                    t('mfa.verifiedUntil', { time: formatDateTime(status.verified_until) }),
                  )}
                </p>
              ) : null}
              <div className="mfa-actions">
                {!status.enrolled ? (
                  <Button type="button" variant="primary" onClick={() => setMode('enable')}>
                    {authenticatorText(t('mfa.enable'))}
                  </Button>
                ) : (
                  <>
                    {!status.verified ? (
                      <Button type="button" variant="primary" onClick={() => setMode('verify')}>
                        {authenticatorText(t('mfa.verify'))}
                      </Button>
                    ) : null}
                    {!status.required ? (
                      <Button
                        type="button"
                        variant="danger-outline"
                        onClick={() => setMode('disable')}
                      >
                        {authenticatorText(t('mfa.disable'))}
                      </Button>
                    ) : null}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </PanelBody>
      {mode ? (
        <MfaChallenge
          sessionCheck={sessionCheck}
          mode={mode}
          dialog
          onCancel={() => setMode(null)}
          onSuccess={(next) => {
            setStatus(next);
            setMode(null);
          }}
        />
      ) : null}
    </Panel>
  );
}
