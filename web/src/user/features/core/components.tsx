import { StationReadState, type StationReadQuery } from '@shared/components/StationReadState';
import { useLongPending } from '@shared/components/QueryFeedback';
import { useTranslation } from 'react-i18next';
import { CreditNumber } from '@shared/components/CreditNumber';
import type { ReactNode } from 'react';
import { AuthRequired, ErrorState, RequestErrorText } from '@shared/components/States';
import { Icon, type IconName } from '@shared/components/Icon';
import { Illustration, type IllustrationName } from '@shared/components/Illustration';
import { CopyStatus } from '@shared/components/CopyValue';
import { useCopyFeedback } from '@shared/components/useCopyFeedback';
import { isApiError, isNotFoundError, isUnauthorized } from '@shared/query/http';
import { CONNECTOR_COPY_KEYS, DISCOVERY_REASON_KEYS, useCoreCopy } from './copy';
import { Note, OutcomeNote } from '@shared/components/ui';
import { useCoreMe, useCoreSession, type CoreSessionBoundary } from './queries';
import type { ConnectorType, DiscoveryEvidence, DiscoverySafeClass, UserProfile } from './types';

export function CoreLoading({ compact = false }: { compact?: boolean }) {
  const { t } = useCoreCopy();
  const { t: sharedCopy } = useTranslation();
  const long = useLongPending(true);
  return (
    <div
      className={`core-state core-state--loading${compact ? ' core-state--compact' : ''}`}
      role="status"
    >
      <Icon name="spark" />
      <span>{long ? sharedCopy('common.query.stillLoading') : t('common.loading')}</span>
    </div>
  );
}

export function CoreErrorPanel({
  title,
  error,
  onRetry,
  retryPending,
  keepTogether,
  compact = false,
}: {
  title?: string;
  error: unknown;
  onRetry?: () => void;
  retryPending?: boolean;
  keepTogether?: readonly string[];
  compact?: boolean;
}) {
  const { t } = useCoreCopy();
  if (isUnauthorized(error)) return <ErrorState error={error} />;
  let body: ReactNode = t('common.errorBody');
  if (isApiError(error)) {
    if (error.code === 'maintenance') body = t('common.maintenance');
    else if (error.code === 'forbidden') body = t('common.permissionLost');
    else if (error.code === 'conflict' || error.status === 409) body = t('common.conflict');
    else body = <RequestErrorText error={error} keepTogether={keepTogether} />;
  }
  return (
    <div
      className={`core-state core-state--error${compact ? ' core-state--compact' : ''}`}
      role="alert"
      tabIndex={-1}
    >
      <Icon name="error" />
      <div>
        <strong>{title ?? t('common.errorTitle')}</strong>
        <p>{body}</p>
        {onRetry ? (
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            aria-busy={retryPending}
            aria-disabled={retryPending}
            onClick={retryPending ? undefined : onRetry}
          >
            {t('common.retry')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function CoreUnavailable({ compact = false }: { compact?: boolean }) {
  const { t } = useCoreCopy();
  return (
    <div
      className={`core-state core-state--warning${compact ? ' core-state--compact' : ''}`}
      role="status"
    >
      <Icon name="info" />
      <div>
        <strong>{t('common.unavailableTitle')}</strong>
        <p>{t('common.unavailableBody')}</p>
      </div>
    </div>
  );
}

export function CoreEmpty({
  title,
  body,
  action,
  illustration = 'empty',
}: {
  title: string;
  body: string;
  action?: ReactNode;
  /** `search` suits "no results for these filters". */
  illustration?: IllustrationName;
}) {
  return (
    <div className="core-state core-state--empty">
      <span className="core-state__art" aria-hidden="true">
        <Illustration name={illustration} />
      </span>
      <div>
        <strong>{title}</strong>
        <p>{body}</p>
        {action ? <div className="core-state__actions">{action}</div> : null}
      </div>
    </div>
  );
}

export function CoreReadState({ query }: { query: StationReadQuery }) {
  return <StationReadState query={query} loading={<CoreLoading />} Failure={CoreErrorPanel} />;
}

export function CoreProfileGate({
  session,
  children,
  signedOut,
}: {
  session: CoreSessionBoundary;
  children: (user: UserProfile) => ReactNode;
  signedOut?: ReactNode;
}) {
  const me = useCoreMe(session.accountId, session.profile === undefined);
  if (session.profile) return children(session.profile);
  if (me.isPending || me.error) {
    if (isUnauthorized(me.error) || isNotFoundError(me.error)) {
      return <>{signedOut ?? <AuthRequired station="user" />}</>;
    }
    return <CoreReadState key={session.accountId} query={me} />;
  }
  return children(me.data.user);
}

export function CoreUserGate({ children }: { children: (user: UserProfile) => ReactNode }) {
  const session = useCoreSession();
  if (session.isPending || session.error) {
    if (isUnauthorized(session.error) || isNotFoundError(session.error))
      return <AuthRequired station="user" />;
    return <CoreReadState query={session} />;
  }
  if (session.data === null) return <AuthRequired station="user" />;
  return <CoreProfileGate session={session.data}>{children}</CoreProfileGate>;
}

function groupInteger(value: string): string {
  let output = '';
  for (let index = 0; index < value.length; index += 1) {
    if (index > 0 && (value.length - index) % 3 === 0) output += ',';
    output += value[index];
  }
  return output;
}

function formatExactDecimal(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [whole = '0', fraction] = unsigned.split('.');
  return `${negative ? '-' : ''}${groupInteger(whole)}${fraction ? `.${fraction}` : ''}`;
}

export function ExactCredits({
  value,
  wrapThousands = false,
}: {
  value: string;
  wrapThousands?: boolean;
}) {
  return (
    <span className="core-number">
      <CreditNumber value={formatExactDecimal(value)} wrapThousands={wrapThousands} />
    </span>
  );
}

export function ExactCount({ value }: { value: string }) {
  return <span className="core-number">{groupInteger(value)}</span>;
}

export function CoreTime({ value }: { value: number | null }) {
  const { language } = useCoreCopy();
  if (value === null) return <span>—</span>;
  return (
    <time className="core-time" dateTime={new Date(value * 1000).toISOString()}>
      {new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(value * 1000))}
    </time>
  );
}

export function SafeCopyValue({ value, label }: { value: string; label: string }) {
  const { t } = useTranslation();
  const { copy, copied, failed } = useCopyFeedback(value);
  return (
    <span className="core-copy-value">
      <code className="core-mono">{value}</code>
      <button
        type="button"
        className="nb-btn nb-btn--ghost core-copy-value__button"
        aria-label={t('common.copyValue', { label })}
        onClick={() => void copy()}
      >
        {copied ? t('common.copied') : t('common.copy')}
      </button>
      <CopyStatus copied={copied} failed={failed} />
    </span>
  );
}

export function StatusPill({
  tone,
  children,
  icon,
}: {
  tone: 'success' | 'neutral' | 'warning' | 'danger';
  children: ReactNode;
  icon?: IconName;
}) {
  return (
    <span className={`core-status core-status--${tone}`}>
      {icon ? <Icon name={icon} /> : null}
      {children}
    </span>
  );
}

export function ConnectorLabel({ value }: { value: ConnectorType }) {
  const { t } = useCoreCopy();
  return <>{t(CONNECTOR_COPY_KEYS[value])}</>;
}

export function DiscoveryFailureNotice({
  failure,
  hint,
}: {
  failure: DiscoverySafeClass;
  hint?: string;
}) {
  const { t } = useCoreCopy();
  return (
    <Note tone={hint ? 'warn' : 'bad'} title={t('endpoints.discoveryFailedTitle')}>
      <span>{t(DISCOVERY_REASON_KEYS[failure === 'none' ? 'protocol' : failure])}</span>
      {hint ? <div>{hint}</div> : null}
    </Note>
  );
}

export function DiscoveryStatus({
  evidence,
  failureHint,
}: {
  evidence: DiscoveryEvidence;
  failureHint?: string;
}) {
  const { t } = useCoreCopy();
  if (evidence.state === 'unknown') {
    return (
      <StatusPill tone="neutral" icon="info">
        {t('endpoints.discoveryUnknown')}
      </StatusPill>
    );
  }
  if (evidence.state === 'checking') {
    return (
      <StatusPill tone="warning" icon="spark">
        {t('endpoints.discoveryChecking')}
      </StatusPill>
    );
  }
  if (evidence.state === 'succeeded' && evidence.result === 'empty') {
    return (
      <StatusPill tone="neutral" icon="check">
        {t('endpoints.discoveryEmpty')}
      </StatusPill>
    );
  }
  if (evidence.state === 'succeeded') {
    return (
      <StatusPill tone="success" icon="check">
        {t('endpoints.discoveryNonempty', { count: evidence.count ?? '0' })}
      </StatusPill>
    );
  }
  return <DiscoveryFailureNotice failure={evidence.safe_class} hint={failureHint} />;
}

export function PendingCheck({
  operation,
}: {
  operation: {
    isPending: boolean;
    isChecking: boolean;
    refreshError: unknown;
    check: () => Promise<void>;
  };
}) {
  const { t } = useCoreCopy();
  return (
    <OutcomeNote
      busy={operation.isPending || operation.isChecking}
      outcome={{ kind: 'unknown', recheck: () => void operation.check() }}
      body={operation.refreshError ? t('common.checkFailed') : undefined}
    />
  );
}

export function MutationNotice({
  outcome,
  onCheck,
  onReload,
  busy,
  body,
}: {
  outcome: 'success' | 'conflict' | 'unknown' | 'error' | null;
  onCheck?: () => void;
  onReload?: () => void;
  busy?: boolean;
  body?: string;
}) {
  const { t } = useCoreCopy();
  return (
    <OutcomeNote
      busy={busy}
      body={body}
      outcome={
        outcome === 'conflict'
          ? { kind: 'conflict', reload: onReload ?? onCheck }
          : outcome === 'unknown'
            ? { kind: 'unknown', recheck: onCheck }
            : outcome === 'error'
              ? { kind: 'failed', message: t('common.errorBody') }
              : { kind: 'idle' }
      }
    />
  );
}
