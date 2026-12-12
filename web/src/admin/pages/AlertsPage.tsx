import { InspectionWorkspace } from '@shared/components/log/InspectionWorkspace';
import { TableCheckbox } from '@shared/components/ui/TableCheckbox';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSearchState } from '@shared/operations/useSearchState';
import { clearStationSession } from '@shared/charityManagement';
import { Card, EmptyState, ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import {
  Button,
  DataTable,
  Field,
  FilterBar,
  Fold,
  StatusBadge,
  Note,
} from '@shared/components/ui';
import { HeaderCapacitySummary } from '@shared/observability/HeaderCapacitySummary';
import { resumeRetention } from '../features/operations/maintenance';
import './alerts.css';
import { ApiError, isForbidden, isUnauthorized } from '@shared/query/http';
import { PagePagination } from '@shared/operations/PagePagination';
import { queryPath } from '@shared/operations/api';
import {
  AttemptReason,
  AttemptService,
  FailureStreak,
} from '@shared/components/log/ManagementAttemptFailures';
import { ATTEMPT_SEQ_PARAM } from '@shared/components/log/managementFailures';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { useDisplayTimeContext } from '@shared/components/timeContextValue';
import { fixedOffsetZone } from '@shared/time';
import { useAdminSession } from '../data';
import { ButtonLink } from '../features/operations/ButtonLink';
import {
  setAdminAlertResolved,
  resolveAdminAlerts,
  ALERT_KINDS,
  type AdminAlert,
} from '../features/operations/core';
import {
  adminAlertPageKeys,
  useAdminAlertPage,
  type AdminAlertResolvedFilter,
  type AlertKindFilter,
} from '../features/operations/alertPage';
import {
  isDiagnosticTarget,
  useAdminAlertDetail,
  useAdminTargetDiagnostic,
  validAlertID,
  type AdminAlertDetail,
  type AlertTriggerAttempt,
  type AlertTarget,
  type DiagnosticTargetKind,
} from '../features/operations/alertDetail';
import { alertDetailCopy } from './alertDetailCopy';

const ALERTS_LIST_TYPE = 'alerts';
const RESOLVED_PARAM = 'resolved';

function resolvedFilter(searchParams: URLSearchParams): AdminAlertResolvedFilter {
  const values = searchParams.getAll(RESOLVED_PARAM);
  const value = values.length === 1 ? values[0] : undefined;
  return value === 'all' || value === 'true' || value === 'false' ? value : 'false';
}

function needsResolvedNormalization(searchParams: URLSearchParams): boolean {
  const values = searchParams.getAll(RESOLVED_PARAM);
  return values.length !== 1 || !['all', 'true', 'false'].includes(values[0] ?? '');
}

function isAuthorityError(error: unknown): boolean {
  return isUnauthorized(error) || isForbidden(error);
}

export function validAlertReturnTo(value: string | null): string | null {
  if (value === null || value.length === 0 || value.length > 2048 || value.startsWith('//'))
    return null;
  if (
    Array.from(value).some(
      (character) =>
        character === '\\' || character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    return null;
  const [path] = value.split('?');
  if (
    ![
      '/users',
      '/alerts',
      '/charity',
      '/reports',
      '/logs',
      '/settings',
      '/abuse-audit',
      '/games',
    ].includes(path)
  )
    return null;
  return value;
}

function targetPath(target: AlertTarget, targets: AlertTarget[]): string | null {
  if (!target.available) return null;
  switch (target.kind) {
    case 'deleted_account':
      return `/users?deleted=${target.id}`;
    case 'user':
      return `/users?user=${target.id}`;
    case 'donation':
      return `/charity?donation_id=${target.id}`;
    case 'donation_key': {
      const donation = targets.find((item) => item.kind === 'donation' && item.available);
      return donation ? `/charity?donation_id=${donation.id}&donation_key=${target.id}` : null;
    }
    case 'report_case':
      return `/reports/${target.id}`;
    case 'request_log':
      return `/logs?request_id=${target.id}`;
    case 'maintenance_event':
      return '/settings?group=maintenance';
    default:
      return null;
  }
}

function disablementDescriptionKey(detail: AdminAlertDetail): string {
  if (detail.context_version > 0) {
    if (detail.occurred_facts.some((fact) => fact.key === 'use_id' && validAlertID(fact.value))) {
      return 'admin.alerts.disablement.service';
    }
    if (
      /^donation-key:[1-9]\d*:(?:generation:[1-9]\d*:fold:[1-9]\d*|policy:[1-9]\d*)$/.test(
        detail.alert.ref ?? '',
      )
    ) {
      return 'admin.alerts.disablement.key';
    }
  }
  return 'admin.alerts.kindDescription.donationFailureDisabled';
}

function TriggerAttempt({ attempt, returnTo }: { attempt: AlertTriggerAttempt; returnTo: string }) {
  const { t } = useTranslation();
  return (
    <section className="nb-stack nb-stack--sm" aria-label={t('admin.alerts.triggerAttempt.title')}>
      <h3>{t('admin.alerts.triggerAttempt.title')}</h3>
      <dl className="nb-facts nb-facts--inline">
        <div>
          <dt>{t('common.operations.logs.attemptNumber', { number: attempt.attempt_seq })}</dt>
          <dd>
            <AttemptService observation={attempt} />
          </dd>
        </div>
        <div>
          <dt>{t('common.operations.logs.failureReason')}</dt>
          <dd>
            <AttemptReason failure={attempt} />
          </dd>
        </div>
      </dl>
      <p className="alert-trigger-streak">
        <FailureStreak observation={attempt} />
      </p>
      {attempt.available ? (
        <div className="nb-actions">
          <ButtonLink
            variant="secondary"
            to={queryPath('/logs', {
              request_id: attempt.request_id,
              return_to: returnTo,
              [ATTEMPT_SEQ_PARAM]: attempt.attempt_seq,
            })}
          >
            {t('admin.alerts.triggerAttempt.view')}
          </ButtonLink>
        </div>
      ) : (
        <p className="nb-muted">{t('admin.alerts.triggerAttempt.unavailable')}</p>
      )}
    </section>
  );
}

export function AlertsPage() {
  const formatDateTime = useDateTimeFormatter();
  const timeContext = useDisplayTimeContext();
  const { t, i18n } = useTranslation();
  const copy = i18n.language.startsWith('zh') ? alertDetailCopy.zh : alertDetailCopy.en;
  const workerLabel = (status: string) =>
    copy.workerStatus[status as keyof typeof copy.workerStatus] ?? status;
  const domainLabel = (name: string) =>
    copy.activityDomains[name as keyof typeof copy.activityDomains] ?? name;
  const failureLabel = (code: string) => copy.failures[code as keyof typeof copy.failures] ?? code;
  function workerFact(key: string, value: string) {
    if (key === 'worker_domain') return domainLabel(value);
    if (key === 'worker_failure') {
      const parts = value.split(' / ');
      if (parts.length === 2) return `${domainLabel(parts[0])} · ${failureLabel(parts[1])}`;
    }
    return value;
  }
  const client = useQueryClient();
  const session = useAdminSession();
  const [searchParams, setSearchParams] = useSearchState();
  const resolved = resolvedFilter(searchParams);
  const alertPath = '/alerts?' + searchParams.toString();
  const rawKind = searchParams.get('kind');
  const kind: AlertKindFilter = ALERT_KINDS.includes(rawKind as AdminAlert['kind'])
    ? (rawKind as AdminAlert['kind'])
    : 'all';
  const accountID = session.data ? `admin:${session.data.admin.username}` : undefined;
  const scopeReady = Boolean(accountID) && !session.error;
  const rawFocusedID = searchParams.getAll('alert_id');
  const focusedID =
    rawFocusedID.length === 1 && validAlertID(rawFocusedID[0]) ? rawFocusedID[0] : null;
  const returnToValues = searchParams.getAll('return_to');
  const returnTo = returnToValues.length === 1 ? validAlertReturnTo(returnToValues[0]) : null;
  const detail = useAdminAlertDetail(
    accountID,
    focusedID,
    scopeReady && !session.isPending && !session.isFetching,
  );
  const rawTargetKind = searchParams.getAll('target_kind');
  const rawTargetID = searchParams.getAll('target_id');
  const selectedTarget =
    rawTargetKind.length === 1 &&
    rawTargetID.length === 1 &&
    isDiagnosticTarget(rawTargetKind[0], rawTargetID[0])
      ? detail.data?.targets.find(
          (target) =>
            target.id === rawTargetID[0] &&
            target.available &&
            (target.kind === rawTargetKind[0] ||
              (rawTargetKind[0] === 'issue_user' &&
                detail.data.alert.kind === 'issue_projection_incomplete' &&
                target.kind === 'user')),
        )
      : undefined;
  const diagnosticKind = selectedTarget ? (rawTargetKind[0] as DiagnosticTargetKind) : undefined;
  const diagnostic = useAdminTargetDiagnostic(
    accountID,
    diagnosticKind ?? null,
    selectedTarget?.id ?? null,
    scopeReady && !session.isPending && !session.isFetching && Boolean(focusedID),
  );
  const pager = useUrlPagePager({
    station: 'admin',
    listType: ALERTS_LIST_TYPE,
    scopeKey: accountID ?? 'anonymous',
    scopeReady,
    resetKey: resolved + kind,
  });
  const result = useAdminAlertPage(
    accountID,
    resolved,
    pager.page,
    pager.pageSize,
    scopeReady && !session.isPending && !session.isFetching,
    kind,
  );
  const handledAuthorityError = useRef<unknown>(null);
  const [authorityError, setAuthorityError] = useState<unknown>(null);

  useEffect(() => {
    if (!needsResolvedNormalization(searchParams)) return;
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete(RESOLVED_PARAM);
        next.set(RESOLVED_PARAM, 'false');
        return next;
      },
      { replace: true },
    );
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    const currentError = result.error ?? detail.error ?? diagnostic.error;
    if (!isAuthorityError(currentError)) {
      if (!currentError) handledAuthorityError.current = null;
      return;
    }
    if (handledAuthorityError.current === currentError) return;
    handledAuthorityError.current = currentError;
    setAuthorityError(currentError);
    if (isUnauthorized(currentError)) clearStationSession(client, 'admin');
  }, [client, result.error, detail.error, diagnostic.error]);

  const refreshAlerts = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: adminAlertPageKeys.root }),
      client.invalidateQueries({ queryKey: ['admin', 'operations', 'alert-detail', accountID] }),
    ]);
  const resume = useMutation({
    retry: false,
    mutationFn: resumeRetention,
    onError: (error) => {
      if (isAuthorityError(error)) {
        setAuthorityError(error);
        if (isUnauthorized(error)) clearStationSession(client, 'admin');
      }
    },
    onSettled: (_data, error) => {
      if (!isAuthorityError(error)) return refreshAlerts();
    },
  });
  const mutation = useMutation({
    retry: false,
    mutationFn: ({ id, value }: { id: string; value: boolean }) => setAdminAlertResolved(id, value),
    onError: (error) => {
      if (isAuthorityError(error)) {
        setAuthorityError(error);
        if (isUnauthorized(error)) clearStationSession(client, 'admin');
      }
    },
    onSettled: (_data, error) => {
      if (!isAuthorityError(error)) return refreshAlerts();
    },
  });

  const selectionScope = [accountID, resolved, kind, pager.page, pager.pageSize].join(':');
  const [selection, setSelection] = useState<{ scope: string; ids: string[] }>({
    scope: '',
    ids: [],
  });
  const selectable =
    result.data?.data.filter((alert) => !alert.resolved).map((alert) => alert.id) ?? [];
  const selected =
    selection.scope === selectionScope ? selection.ids.filter((id) => selectable.includes(id)) : [];
  const [confirmBulk, setConfirmBulk] = useState<string[] | null>(null);
  const bulk = useMutation({
    mutationFn: resolveAdminAlerts,
    retry: false,
    onSuccess: () => {
      setSelection({ scope: '', ids: [] });
      setConfirmBulk(null);
    },
    onError: (error) => {
      if (isAuthorityError(error)) {
        setAuthorityError(error);
        if (isUnauthorized(error)) clearStationSession(client, 'admin');
      }
    },
    onSettled: (_data, error) => {
      if (!isAuthorityError(error)) return refreshAlerts();
    },
  });
  const resetFilters = () =>
    setSearchParams((previous) => {
      for (const name of ['kind', 'alert_id', 'return_to', 'target_kind', 'target_id'])
        previous.delete(name);
      previous.set(RESOLVED_PARAM, 'false');
      previous.set('page', '1');
      return previous;
    });
  const selectKind = (value: string) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set('kind', value);
      for (const name of ['alert_id', 'return_to', 'target_kind', 'target_id']) next.delete(name);
      next.set('page', '1');
      return next;
    });
  };
  const focusAlert = (id: string | null) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (id) next.set('alert_id', id);
      else {
        next.delete('alert_id');
        next.delete('return_to');
      }
      next.delete('target_kind');
      next.delete('target_id');
      return next;
    });
  };
  const focusTarget = (target: AlertTarget | null, diagnosticTargetKind?: DiagnosticTargetKind) =>
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      const selectedKind = diagnosticTargetKind ?? target?.kind ?? '';
      if (
        target &&
        isDiagnosticTarget(selectedKind, target.id) &&
        target.available &&
        (selectedKind === target.kind ||
          (selectedKind === 'issue_user' &&
            detail.data?.alert.kind === 'issue_projection_incomplete' &&
            target.kind === 'user'))
      ) {
        next.set('target_kind', selectedKind);
        next.set('target_id', target.id);
      } else {
        next.delete('target_kind');
        next.delete('target_id');
      }
      return next;
    });
  const toggleSelection = (id: string) =>
    setSelection({
      scope: selectionScope,
      ids: selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id],
    });

  const selectResolved = (nextResolved: AdminAlertResolvedFilter) => {
    if (nextResolved !== 'all' && nextResolved !== 'true' && nextResolved !== 'false') return;
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete(RESOLVED_PARAM);
      next.set(RESOLVED_PARAM, nextResolved);
      for (const name of ['alert_id', 'return_to', 'target_kind', 'target_id']) next.delete(name);
      next.delete('page');
      next.set('page', '1');
      next.delete('page_size');
      next.set('page_size', String(pager.pageSize));
      return next;
    });
  };

  const kindLabels: Record<AdminAlert['kind'], string> = {
    fetch_failed: t('admin.alerts.kindValue.fetchFailed'),
    forward_error: t('admin.alerts.kindValue.forwardError'),
    registration_rejected: t('admin.alerts.kindValue.registrationRejected'),
    maintenance_enabled: t('admin.alerts.kindValue.maintenanceEnabled'),
    donation_failure_disabled: t('admin.alerts.kindValue.donationFailureDisabled'),
    issue_projection_incomplete: t('admin.alerts.kindValue.issueProjectionIncomplete'),
    report_retry_exhausted: t('admin.alerts.kindValue.reportRetryExhausted'),
    fishing_retry_exhausted: t('admin.alerts.kindValue.fishingRetryExhausted'),
    rps_terminal_retrying: t('admin.alerts.kindValue.rpsTerminalRetrying'),
    worker_checkpoint_failed: t('admin.alerts.presentation.worker'),
    risk_minute_capacity: t('admin.alerts.kindValue.riskMinuteCapacity'),
    invariant_violation: t('admin.alerts.kindValue.invariantViolation'),
    account_deleted: t('admin.alerts.kindValue.accountDeleted'),
  };
  const kindGroups = [
    {
      label: t('admin.alerts.presentation.running'),
      kinds: [
        'fetch_failed',
        'forward_error',
        'maintenance_enabled',
        'donation_failure_disabled',
        'issue_projection_incomplete',
        'report_retry_exhausted',
        'worker_checkpoint_failed',
        'risk_minute_capacity',
      ],
    },
    { label: t('admin.alerts.presentation.security'), kinds: ['invariant_violation'] },
    {
      label: t('admin.alerts.presentation.games'),
      kinds: ['fishing_retry_exhausted', 'rps_terminal_retrying'],
    },
    {
      label: t('admin.alerts.presentation.accounts'),
      kinds: ['registration_rejected', 'account_deleted'],
    },
  ] satisfies { label: string; kinds: AdminAlert['kind'][] }[];
  const kindDescriptions: Record<AdminAlert['kind'], string> = {
    fetch_failed: t('admin.alerts.kindDescription.fetchFailed'),
    forward_error: t('admin.alerts.kindDescription.forwardError'),
    registration_rejected: t('admin.alerts.kindDescription.registrationRejected'),
    maintenance_enabled: t('admin.alerts.kindDescription.maintenanceEnabled'),
    donation_failure_disabled: t('admin.alerts.kindDescription.donationFailureDisabled'),
    issue_projection_incomplete: t('admin.alerts.kindDescription.issueProjectionIncomplete'),
    report_retry_exhausted: t('admin.alerts.kindDescription.reportRetryExhausted'),
    fishing_retry_exhausted: t('admin.alerts.kindDescription.fishingRetryExhausted'),
    rps_terminal_retrying: t('admin.alerts.kindDescription.rpsTerminalRetrying'),
    worker_checkpoint_failed: t('admin.alerts.kindDescription.workerCheckpointFailed'),
    risk_minute_capacity: t('admin.alerts.kindDescription.riskMinuteCapacity'),
    invariant_violation: t('admin.alerts.kindDescription.invariantViolation'),
    account_deleted: t('admin.alerts.kindDescription.accountDeleted'),
  };
  const disablement =
    detail.data?.alert.kind === 'donation_failure_disabled' ? detail.data : undefined;
  const trigger = disablement?.trigger_attempt;
  const structuredDisablement =
    disablement !== undefined &&
    (trigger !== undefined ||
      (disablement.context_version > 0 && disablement.occurred_facts.length > 0));
  const minuteCapacity = detail.data?.alert.kind === 'risk_minute_capacity';
  const foldMessage = structuredDisablement || minuteCapacity;
  const eventFacts =
    detail.data?.occurred_facts.filter(
      (fact) =>
        !trigger ||
        !(
          (fact.key === 'failure_streak' && fact.value === trigger.streak_after) ||
          (fact.key === 'failure_threshold' && fact.value === trigger.threshold)
        ),
    ) ?? [];
  const originalMessage = <p className="alert-original-message">{detail.data?.alert.message}</p>;
  const technicalReference = (
    <div>
      <dt>{copy.technicalReference}</dt>
      <dd>
        <code className="alert-technical-reference">{detail.data?.alert.ref ?? '—'}</code>
      </dd>
    </div>
  );
  const pageData = result.data;
  const maintenance = pageData?.maintenance;
  const retention = maintenance?.retention;
  const revision = retention?.revision;
  const paused = retention?.status === 'blocked' || retention?.status === 'partially_blocked';
  const detailIndex = pageData?.data.findIndex((row) => row.id === focusedID) ?? -1;
  const previousAlert = detailIndex > 0 ? pageData?.data[detailIndex - 1] : undefined;
  const nextAlert = detailIndex >= 0 ? pageData?.data[detailIndex + 1] : undefined;
  const busy = session.isFetching || result.isFetching;
  const actionDisabled = busy || result.isPlaceholderData || mutation.isPending || bulk.isPending;
  const sessionError = session.error;
  const closedError =
    authorityError ??
    [result.error, detail.error, diagnostic.error, mutation.error, bulk.error].find(
      isAuthorityError,
    );
  const retryClosed = async () => {
    const reads = await Promise.all([
      result.refetch({ cancelRefetch: false }),
      focusedID ? detail.refetch({ cancelRefetch: false }) : Promise.resolve(),
      selectedTarget ? diagnostic.refetch({ cancelRefetch: false }) : Promise.resolve(),
    ]);
    const failed = reads.find((read) => read && read.error);
    if (failed) setAuthorityError(failed.error);
    else {
      mutation.reset();
      resume.reset();
      bulk.reset();
      setSelection({ scope: '', ids: [] });
      setAuthorityError(null);
    }
  };
  if (closedError)
    return (
      <ErrorState
        error={closedError}
        onRetry={isUnauthorized(closedError) ? undefined : () => void retryClosed()}
      />
    );

  return (
    <div className="page alerts-page">
      <PageHeader title={t('admin.alerts.title')} description={t('admin.alerts.description')} />
      {maintenance?.headers?.near_limit && (
        <HeaderCapacitySummary value={maintenance.headers} role="admin" />
      )}
      {maintenance?.unavailable && <Note tone="warn">{copy.statusUnavailable}</Note>}
      {retention?.status === 'scheduled' && retention.last_success_at != null && (
        <div className="nb-inline alerts-schedule nb-small nb-muted">
          <span>
            {copy.cleanup} · {workerLabel(retention.status)}
          </span>
          <span>
            {copy.lastSuccess} {formatDateTime(retention.last_success_at)}
          </span>
          {retention.next_attempt_at != null && (
            <span>
              {copy.nextRun} {formatDateTime(retention.next_attempt_at)}
            </span>
          )}
        </div>
      )}
      {retention && retention.status !== 'scheduled' && (
        <Note
          tone={paused ? 'warn' : 'info'}
          title={`${copy.cleanup} · ${workerLabel(retention.status)}`}
        >
          <div className="nb-stack nb-stack--sm">
            {paused && (
              <span>{retention.status === 'blocked' ? copy.pausedHelp : copy.partialHelp}</span>
            )}
            {retention.status === 'queued' && <span>{copy.queuedHelp}</span>}
            {retention.failures.length > 0 && (
              <div className="nb-inline">
                {retention.failures.map(({ domain, code }) => (
                  <span key={domain}>
                    {domainLabel(domain)} · {failureLabel(code)}
                  </span>
                ))}
              </div>
            )}
            <div className="nb-inline alerts-schedule nb-small">
              {retention.last_success_at != null && (
                <span>
                  {copy.lastSuccess} {formatDateTime(retention.last_success_at)}
                </span>
              )}
              {retention.next_attempt_at != null && (
                <span>
                  {copy.nextRun} {formatDateTime(retention.next_attempt_at)}
                </span>
              )}
            </div>
            <div className="nb-actions">
              {paused && revision && (
                <Button
                  size="sm"
                  disabled={actionDisabled || resume.isPending || result.isError}
                  onClick={() => resume.mutate(revision)}
                >
                  {copy.resume}
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || resume.isPending}
                onClick={() => {
                  resume.reset();
                  void refreshAlerts();
                }}
              >
                {t('common.refresh')}
              </Button>
            </div>
          </div>
        </Note>
      )}
      {resume.error &&
        (resume.error instanceof ApiError && resume.error.status === 409 ? (
          <Note tone="warn">{copy.changed}</Note>
        ) : (
          <ErrorState error={resume.error} />
        ))}
      {confirmBulk && (
        <ConfirmDialog
          open
          title={t('admin.alerts.resolveSelected', { count: confirmBulk.length })}
          description={t('admin.audit.alertBatchScope', { count: confirmBulk.length })}
          confirmLabel={t('admin.alerts.resolve')}
          busy={bulk.isPending}
          confirmDisabled={actionDisabled || !confirmBulk.every((id) => selected.includes(id))}
          onConfirm={() => bulk.mutate(confirmBulk)}
          onCancel={() => setConfirmBulk(null)}
        >
          {bulk.error && <ErrorState error={bulk.error} />}
        </ConfirmDialog>
      )}
      <InspectionWorkspace
        selected={focusedID}
        title={copy.details + ' #' + focusedID}
        closeLabel={copy.close}
        onClose={() => focusAlert(null)}
        navigation={
          (previousAlert || nextAlert) && (
            <>
              {' '}
              {previousAlert && (
                <Button variant="secondary" onClick={() => focusAlert(previousAlert.id)}>
                  {t('admin.audit.openPrevious')}
                </Button>
              )}
              {nextAlert && (
                <Button variant="secondary" onClick={() => focusAlert(nextAlert.id)}>
                  {t('admin.audit.openNext')}
                </Button>
              )}
            </>
          )
        }
        detail={
          <div className="nb-stack">
            {returnTo && (
              <ButtonLink variant="secondary" size="sm" to={returnTo}>
                {copy.back}
              </ButtonLink>
            )}
            {detail.isPending ? (
              <LoadingState />
            ) : detail.error ? (
              <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
            ) : detail.data ? (
              <div className="nb-stack">
                <div className="nb-actions">
                  <Button
                    variant="secondary"
                    disabled={actionDisabled || detail.isFetching}
                    onClick={() =>
                      detail.data &&
                      mutation.mutate({
                        id: detail.data.alert.id,
                        value: !detail.data.alert.resolved,
                      })
                    }
                  >
                    {t(detail.data.alert.resolved ? 'admin.alerts.reopen' : 'admin.alerts.resolve')}
                  </Button>
                </div>
                {mutation.error && <ErrorState error={mutation.error} />}
                <p>
                  {disablement
                    ? t(disablementDescriptionKey(disablement))
                    : detail.data.alert.subtype === 'return_detected'
                      ? `${t('admin.alerts.kindValue.returnDetected')} · ${t('admin.alerts.kindDescription.returnDetected')}`
                      : `${kindLabels[detail.data.alert.kind]} · ${kindDescriptions[detail.data.alert.kind]}`}
                </p>
                {trigger && <TriggerAttempt attempt={trigger} returnTo={alertPath} />}
                {!foldMessage && originalMessage}
                <dl className="nb-facts nb-facts--inline">
                  <div>
                    <dt>{copy.occurred}</dt>
                    <dd>{formatDateTime(detail.data.alert.created_at)}</dd>
                  </div>
                  <div>
                    <dt>{copy.resolution}</dt>
                    <dd>
                      {detail.data.alert.resolved
                        ? `${t('admin.alerts.resolvedValue')} ${detail.data.alert.resolved_at !== null ? formatDateTime(detail.data.alert.resolved_at) : ''} ${detail.data.resolution_kind}`
                        : copy.unresolved}
                    </dd>
                  </div>
                  {!foldMessage && technicalReference}
                </dl>
                {eventFacts.length > 0 ? (
                  <>
                    <h3>{copy.facts}</h3>
                    <dl className="nb-facts nb-facts--inline">
                      {eventFacts.map((fact, index) => (
                        <div key={`${fact.key}:${index}`}>
                          <dt>
                            {detail.data.alert.subtype === 'return_detected'
                              ? t(`admin.alerts.returnDetectedFacts.${fact.key}`, {
                                  defaultValue: fact.key,
                                })
                              : (copy.factNames[fact.key as keyof typeof copy.factNames] ??
                                fact.key)}
                          </dt>
                          <dd>
                            {detail.data.alert.subtype === 'return_detected' &&
                            fact.key === 'subtype'
                              ? t('admin.alerts.kindValue.returnDetected')
                              : detail.data.alert.subtype === 'return_detected' &&
                                  fact.key === 'marker_issued_at'
                                ? formatDateTime(Number(fact.value))
                                : workerFact(fact.key, fact.value)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </>
                ) : !trigger && !minuteCapacity ? (
                  <>
                    <h3>{copy.facts}</h3>
                    <p className="nb-muted">{copy.noFacts}</p>
                  </>
                ) : null}
                <h3>{copy.targets}</h3>
                {minuteCapacity ? (
                  <Link to="/abuse-audit">{t('admin.alerts.openRiskAudit')}</Link>
                ) : detail.data.targets.length === 0 ? (
                  <p className="nb-muted">{copy.noTarget}</p>
                ) : (
                  <ul className="nb-stack nb-stack--sm alerts-target-list">
                    {detail.data.targets.map((target) => {
                      const path = targetPath(target, detail.data.targets);
                      const issueUser =
                        detail.data.alert.kind === 'issue_projection_incomplete' &&
                        target.kind === 'user' &&
                        target.available &&
                        isDiagnosticTarget('issue_user', target.id);
                      return (
                        <li key={`${target.kind}:${target.id}`}>
                          {copy.targetNames[target.kind]} #{target.id} ·{' '}
                          {target.available
                            ? target.kind === 'worker_checkpoint'
                              ? workerLabel(target.status)
                              : target.status
                            : copy.missing}{' '}
                          {path ? (
                            <Link
                              to={
                                target.kind === 'request_log'
                                  ? path + '&return_to=' + encodeURIComponent(alertPath)
                                  : path
                              }
                              state={{ returnTo: alertPath }}
                            >
                              {copy.openObject}
                            </Link>
                          ) : null}{' '}
                          {target.available && isDiagnosticTarget(target.kind, target.id) ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => focusTarget(target)}
                            >
                              {copy.inspectObject}
                            </Button>
                          ) : null}{' '}
                          {issueUser ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => focusTarget(target, 'issue_user')}
                            >
                              {copy.projectionDiagnostic}
                            </Button>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {selectedTarget ? (
                  <Card className="alerts-diagnostic-card">
                    <div className="alerts-diagnostic-head">
                      <h3>
                        {copy.diagnostic}: {copy.targetNames[selectedTarget.kind]} #
                        {selectedTarget.id}
                      </h3>
                      <Button variant="ghost" size="sm" onClick={() => focusTarget(null)}>
                        {copy.closeDiagnostic}
                      </Button>
                    </div>
                    {diagnostic.isPending ? (
                      <LoadingState />
                    ) : diagnostic.error ? (
                      <ErrorState
                        error={diagnostic.error}
                        onRetry={() => void diagnostic.refetch()}
                      />
                    ) : diagnostic.data ? (
                      <>
                        <dl className="nb-facts nb-facts--inline">
                          {diagnostic.data.facts.map((fact) => (
                            <div key={fact.key}>
                              <dt>
                                {copy.factNames[fact.key as keyof typeof copy.factNames] ??
                                  fact.key}
                              </dt>
                              <dd>
                                {fact.key === 'projection_phase'
                                  ? (copy.projectionPhases[
                                      fact.value as keyof typeof copy.projectionPhases
                                    ] ?? copy.unknown)
                                  : /_at$/.test(fact.key) && /^[0-9]+$/.test(fact.value)
                                    ? formatDateTime(Number(fact.value))
                                    : fact.value}
                              </dd>
                            </div>
                          ))}
                        </dl>
                        {diagnosticKind === 'issue_user' ? (
                          <>
                            <h4>{copy.relatedIssues}</h4>
                            {diagnostic.data.related_issue_ids.length === 0 ? (
                              <p className="nb-muted">{copy.noRelatedIssues}</p>
                            ) : (
                              <ul>
                                {diagnostic.data.related_issue_ids.map((id) => (
                                  <li key={id}>
                                    <code>{id}</code>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </>
                        ) : null}
                      </>
                    ) : null}
                  </Card>
                ) : null}
                {detail.data.current_state.length > 0 ? (
                  <>
                    <h3>{copy.current}</h3>
                    <dl className="nb-facts nb-facts--inline">
                      {detail.data.current_state.map((fact, index) => (
                        <div key={`${fact.key}:${index}`}>
                          <dt>
                            {copy.factNames[fact.key as keyof typeof copy.factNames] ?? fact.key}
                          </dt>
                          <dd>
                            {fact.value === 'unknown'
                              ? copy.unknown
                              : /_at$/.test(fact.key) && /^[0-9]+$/.test(fact.value)
                                ? formatDateTime(Number(fact.value))
                                : fact.key === 'next_attempt_at'
                                  ? workerLabel(fact.value)
                                  : fact.value}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </>
                ) : null}
                {detail.data.alert.kind === 'donation_failure_disabled' ? (
                  <>
                    <h3>{copy.logs}</h3>
                    {detail.data.related_logs?.available ? (
                      <p>
                        <Link
                          to={`/logs?endpoint_key_id=${detail.data.related_logs.endpoint_key_id}&from=${detail.data.related_logs.from}&to=${detail.data.related_logs.to}&return_to=${encodeURIComponent(alertPath)}`}
                        >
                          {copy.eventWindow}
                        </Link>
                      </p>
                    ) : (
                      <p className="nb-muted">{copy.noLogs}</p>
                    )}
                  </>
                ) : null}
                {foldMessage && (
                  <Fold
                    key={detail.data.alert.id}
                    plain
                    title={t('common.operations.logs.presentation.technical')}
                  >
                    {originalMessage}
                    {!minuteCapacity && (
                      <dl className="nb-facts nb-facts--inline">{technicalReference}</dl>
                    )}
                  </Fold>
                )}
              </div>
            ) : null}
          </div>
        }
      >
        <Card>
          <FilterBar
            query={result}
            activeCount={Number(resolved !== 'false') + Number(kind !== 'all')}
            onReset={resolved !== 'false' || kind !== 'all' ? resetFilters : undefined}
            search={
              <>
                <Field size="short" label={t('admin.alerts.filterResolved')}>
                  {(props) => (
                    <select
                      {...props}
                      value={resolved}
                      onChange={(event) =>
                        selectResolved(event.target.value as AdminAlertResolvedFilter)
                      }
                    >
                      <option value="false">{t('admin.alerts.open')}</option>
                      <option value="true">{t('admin.alerts.resolvedValue')}</option>
                      <option value="all">{t('common.all')}</option>
                    </select>
                  )}
                </Field>
                <Field label={t('admin.alerts.filterKind')}>
                  {(props) => (
                    <select
                      {...props}
                      value={kind}
                      onChange={(event) => selectKind(event.target.value)}
                    >
                      <option value="all">{t('common.all')}</option>
                      {kindGroups.map((group) => (
                        <optgroup key={group.label} label={group.label}>
                          {group.kinds.map((value) => (
                            <option key={value} value={value}>
                              {value === 'forward_error'
                                ? t('admin.alerts.filterForwardErrorsAndReturns')
                                : kindLabels[value]}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  )}
                </Field>
              </>
            }
          />
          <div className="alerts-bulk-bar">
            <div className="nb-actions">
              {selected.length > 0 ? (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={actionDisabled}
                  onClick={() => setConfirmBulk([...selected])}
                >
                  {t('admin.alerts.resolveSelected', { count: selected.length })}
                </Button>
              ) : null}
            </div>
            <p className="field-help time-context-notice" role="status">
              {timeContext.mode === 'site' && timeContext.offset_minutes !== null
                ? t('common.time.zone', { zone: fixedOffsetZone(timeContext.offset_minutes) })
                : t('common.time.siteUnavailable')}
            </p>
          </div>
          {bulk.error && !isAuthorityError(bulk.error) ? <ErrorState error={bulk.error} /> : null}
          {mutation.error && !isAuthorityError(mutation.error) ? (
            <ErrorState error={mutation.error} />
          ) : null}
          {sessionError ? (
            <ErrorState error={sessionError} onRetry={() => void session.refetch()} />
          ) : !session.data || session.isPending ? (
            <LoadingState />
          ) : result.error ? (
            <ErrorState error={result.error} onRetry={() => void result.refetch()} />
          ) : !pageData ? (
            <LoadingState />
          ) : (
            <div aria-busy={busy}>
              {busy ? <LoadingState /> : null}
              {pageData.data.length === 0 ? (
                <EmptyState title={t('admin.alerts.empty')} body={t('admin.alerts.emptyBody')} />
              ) : (
                <DataTable
                  caption={t('admin.alerts.title')}
                  rows={pageData.data}
                  rowKey={(alert) => alert.id}
                  columns={[
                    {
                      key: 'select',
                      header: (
                        <TableCheckbox
                          title={t('admin.alerts.selectPage')}
                          text={t('admin.alerts.selectPage')}
                          indeterminate={selected.length > 0 && selected.length < selectable.length}
                          aria-label={t('admin.alerts.selectPage')}
                          disabled={actionDisabled || selectable.length === 0}
                          checked={selectable.length > 0 && selected.length === selectable.length}
                          onChange={() =>
                            setSelection({
                              scope: selectionScope,
                              ids: selected.length === selectable.length ? [] : selectable,
                            })
                          }
                        />
                      ),
                      cell: 'select',
                      render: (alert) => (
                        <TableCheckbox
                          aria-label={t('admin.alerts.selectAlert', { id: alert.id })}
                          checked={selected.includes(alert.id)}
                          disabled={actionDisabled || alert.resolved}
                          onChange={() => toggleSelection(alert.id)}
                        />
                      ),
                    },
                    {
                      key: 'kind',
                      header: t('admin.alerts.kind'),
                      cell: 'title',
                      render: (alert) =>
                        alert.subtype === 'return_detected'
                          ? t('admin.alerts.kindValue.returnDetected')
                          : kindLabels[alert.kind],
                    },
                    {
                      key: 'message',
                      header: t('admin.alerts.message'),
                      mobileLabel: t('admin.alerts.message'),
                      cell: 'meta',
                      render: (alert) => (
                        <div>
                          <p className="alert-description">
                            <span>{t('admin.audit.alertRecord', { id: alert.id })} · </span>
                            {alert.subtype === 'return_detected'
                              ? t('admin.alerts.kindDescription.returnDetected')
                              : kindDescriptions[alert.kind]}
                          </p>
                          {alert.account_deletion ? (
                            <Fold plain title={t('admin.alerts.presentation.deletionSnapshot')}>
                              <p>{t('admin.alerts.deletionSnapshot')}</p>
                              <dl className="nb-facts nb-facts--inline alert-deletion-facts">
                                <div>
                                  <dt>Discord ID</dt>
                                  <dd>{alert.account_deletion.discord_id || '—'}</dd>
                                </div>
                                <div>
                                  <dt>{t('admin.alerts.deletedUser')}</dt>
                                  <dd>{alert.account_deletion.user_id}</dd>
                                </div>
                                <div>
                                  <dt>{t('admin.alerts.generalBalance')}</dt>
                                  <dd>{alert.account_deletion.general_balance}</dd>
                                </div>
                                <div>
                                  <dt>{t('admin.alerts.gameBalance')}</dt>
                                  <dd>{alert.account_deletion.game_balance}</dd>
                                </div>
                                <div>
                                  <dt>{t('admin.alerts.donationCredit')}</dt>
                                  <dd>{alert.account_deletion.donation_credit}</dd>
                                </div>
                                <div>
                                  <dt>{t('admin.alerts.sketchAssets')}</dt>
                                  <dd>
                                    {alert.account_deletion.sketch_paper} /{' '}
                                    {alert.account_deletion.sketch_brush}
                                  </dd>
                                </div>
                              </dl>
                            </Fold>
                          ) : null}
                        </div>
                      ),
                    },
                    {
                      key: 'subject',
                      header: t('admin.alerts.subject'),
                      mobileLabel: t('admin.alerts.subject'),
                      cell: 'meta',
                      render: (alert) =>
                        alert.subject_user_id === null ? (
                          '—'
                        ) : (
                          <Link
                            to={
                              alert.account_deletion
                                ? `/users?deleted=${alert.subject_user_id}`
                                : `/users?user=${alert.subject_user_id}`
                            }
                          >
                            {t('admin.alerts.subjectUser', { id: alert.subject_user_id })}
                          </Link>
                        ),
                    },
                    {
                      key: 'created',
                      header: t('admin.alerts.created'),
                      mobileLabel: t('admin.alerts.created'),
                      cell: 'meta',
                      render: (alert) => formatDateTime(alert.created_at),
                    },
                    {
                      key: 'resolved',
                      header: t('admin.alerts.resolved'),
                      cell: 'status',
                      render: (alert) => (
                        <StatusBadge tone={alert.resolved ? 'neutral' : 'warn'}>
                          {alert.resolved
                            ? `${t('admin.alerts.resolvedValue')}${alert.resolved_at !== null ? ` · ${formatDateTime(alert.resolved_at)}` : ''}`
                            : t('admin.alerts.open')}
                        </StatusBadge>
                      ),
                    },
                    {
                      key: 'action',
                      header: t('admin.alerts.action'),
                      cell: 'action',
                      align: 'action',
                      render: (alert) => (
                        <div className="alert-actions">
                          <Button
                            variant="secondary"
                            size="sm"
                            data-inspect-trigger=""
                            data-inspect-id={alert.id}
                            aria-current={focusedID === alert.id || undefined}
                            onClick={() => focusAlert(alert.id)}
                          >
                            {copy.open}
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={actionDisabled}
                            onClick={() =>
                              mutation.mutate({ id: alert.id, value: !alert.resolved })
                            }
                          >
                            {alert.resolved ? t('admin.alerts.reopen') : t('admin.alerts.resolve')}
                          </Button>
                        </div>
                      ),
                    },
                  ]}
                />
              )}
              <PagePagination
                metadata={pageData.pagination}
                requestedPage={pager.page}
                busy={busy}
                onPageChange={pager.setPage}
                onPageSizeChange={pager.setPageSize}
              />
            </div>
          )}
        </Card>
      </InspectionWorkspace>
    </div>
  );
}
