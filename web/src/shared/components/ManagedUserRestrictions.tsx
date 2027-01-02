import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import {
  type AdminUser,
  type ManagementRole,
  banManagedUser,
  managementRoot,
  unbanManagedUser,
} from '@shared/operations/managedUsers';
import { conflictOrUnknown } from '@shared/operations/api';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { isForbidden, isUnauthorized } from '@shared/query/http';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { managementReason } from '@shared/utils/textLimits';
import { ConfirmDialog } from './ConfirmDialog';
import { ReasonText } from './ReasonText';
import { Card, ErrorState } from './States';
import { UserActionDescription } from './UserActionDescription';
import { UserReasonField } from './UserReasonField';
import { Button, Field, OutcomeNote } from './ui';
import { WrappingSelect } from './ui/WrappingSelect';
import { Fields, FormActions } from './ui/Fields';

const day = 86400;
type Period = 'days' | 'seconds' | 'permanent';
type Restriction =
  | { kind: 'ban'; revision: string; reason: string; seconds: number | null; unit: Period }
  | { kind: 'unban'; revision: string };
type Limits = { maxSeconds: number; permanent: boolean };

function BanForm({
  limits,
  disabled,
  inputRef,
  onReview,
}: {
  limits: Limits;
  disabled: boolean;
  inputRef: Ref<HTMLTextAreaElement>;
  onReview: (reason: string, seconds: number | null, unit: Period) => void;
}) {
  const { t } = useTranslation();
  const { maxSeconds, permanent } = limits;
  const [rawReason, setReason] = useState('');
  const [rawDuration, setDuration] = useState('');
  const [selection, setSelection] = useState<Period | ''>(
    maxSeconds >= day ? 'days' : maxSeconds > 0 ? 'seconds' : '',
  );
  const reason = managementReason(rawReason);
  const choices: Period[] = [];
  if (maxSeconds >= day) choices.push('days');
  if (maxSeconds > 0) choices.push('seconds');
  if (permanent) choices.push('permanent');
  // Never reinterpret a draft as permanent if the available limits change.
  const unit = selection && choices.includes(selection) ? selection : '';
  const scale = unit === 'days' ? day : 1;
  const max = Math.floor(maxSeconds / scale);
  const duration = rawDuration.trim();
  const value = Number(duration);
  const valid = /^\d+$/.test(duration) && Number.isSafeInteger(value) && value > 0 && value <= max;
  const durationError =
    rawDuration && !valid ? t('management.users.banDurationInvalid', { max }) : undefined;
  const ready = reason !== null && unit !== '' && (unit === 'permanent' || valid);
  if (!choices.length) return <p>{t('management.users.banDurationUnavailable')}</p>;
  return (
    <>
      <Fields>
        <UserReasonField
          inputRef={inputRef}
          label={t('management.users.banReason')}
          disabled={disabled}
          value={rawReason}
          onChange={setReason}
        />
        {(choices.length > 1 || permanent || !unit) && (
          <Field label={t('management.users.banDurationUnit')} size="short">
            {(field) => (
              <WrappingSelect
                {...field}
                value={unit}
                disabled={disabled}
                required
                onChange={(event) =>
                  setSelection(choices.find((value) => value === event.target.value) ?? '')
                }

                options={[
                  ...(!unit
                    ? [
                        {
                          value: '',
                          disabled: true,
                          label: t('management.users.banDurationChoose'),
                        },
                      ]
                    : []),
                  ...choices.map((value) => ({
                    value,
                    label: t(
                      value === 'permanent'
                        ? 'management.users.banPermanent'
                        : value === 'seconds'
                          ? 'management.users.durationUnitSeconds'
                          : 'management.users.durationUnitDays',
                    ),
                  })),
                ]}
              />
            )}
          </Field>
        )}
        {(unit === 'days' || unit === 'seconds') && (
          <Field
            label={t(
              unit === 'days'
                ? 'management.users.banDurationDays'
                : 'management.users.banDurationSeconds',
            )}
            size="short"
            help={durationError ? undefined : t('common.governance.ceiling', { max })}
            error={durationError}
          >
            {(field) => (
              <input
                {...field}
                required
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={rawDuration}
                disabled={disabled}
                onChange={(event) => setDuration(event.target.value)}
              />
            )}
          </Field>
        )}
      </Fields>
      <FormActions>
        <Button
          variant="danger-outline"
          type="button"
          disabled={disabled || !ready}
          onClick={() => {
            if (ready) onReview(reason, unit === 'permanent' ? null : value * scale, unit);
          }}
        >
          {t('management.users.ban')}
        </Button>
      </FormActions>
    </>
  );
}

function RestrictionReview({
  user,
  intent,
  retry,
  busy,
  allowed,
  onClose,
  onConfirm,
  children,
}: {
  user: AdminUser;
  intent: Restriction;
  retry: boolean;
  busy: boolean;
  allowed: boolean;
  onClose: () => void;
  onConfirm: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const formatDateTime = useDateTimeFormatter();
  const ban = intent.kind === 'ban';
  const duration = () => {
    if (intent.kind !== 'ban' || intent.seconds === null) return t('management.users.banPermanent');
    if (intent.unit === 'days')
      return intent.seconds === day
        ? t('management.users.banOneDay')
        : t('management.users.banPresetLabel', { days: intent.seconds / day });
    return intent.seconds === 1
      ? t('management.users.banOneSecond')
      : t('management.users.banSecondsLabel', { seconds: intent.seconds });
  };
  const confirmLabel = () => {
    if (retry) return t('management.users.restrictionRetry');
    if (intent.kind === 'unban') return t('management.users.unbanConfirm');
    return t(
      intent.seconds === null ? 'management.users.banPermanent' : 'management.users.banConfirm',
    );
  };
  return (
    <ConfirmDialog
      open
      title={
        retry
          ? t(ban ? 'management.users.banRetryTitle' : 'management.users.unbanRetryTitle')
          : t(ban ? 'management.users.banTitle' : 'management.users.unbanTitle')
      }
      description={
        <UserActionDescription user={user}>
          {t(ban ? 'management.users.banSummary' : 'management.users.unbanBody')}
        </UserActionDescription>
      }
      confirmLabel={confirmLabel()}
      danger
      busy={busy}
      confirmDisabled={!allowed}
      onCancel={onClose}
      onConfirm={onConfirm}
    >
      {ban ? (
        <dl className="nb-facts nb-facts--inline">
          <div>
            <dt>{t('management.users.banDurationUnit')}</dt>
            <dd>
              <strong>{duration()}</strong>
            </dd>
          </div>
          <div>
            <dt>{t('management.users.banReason')}</dt>
            <dd className="user-action-reason">
              <bdi>{intent.reason}</bdi>
            </dd>
          </div>
        </dl>
      ) : user.is_banned && intent.revision === user.revision ? (
        <dl className="nb-facts nb-facts--inline">
          <div>
            <dt>{t('management.users.banSectionTitle')}</dt>
            <dd>
              {user.banned_until === null
                ? t('management.users.banPermanent')
                : t('management.users.banUntilShort', { time: formatDateTime(user.banned_until) })}
              <ReasonText reason={user.banned_reason} automatic={user.automatic_reason} />
            </dd>
          </div>
        </dl>
      ) : null}
      {children}
    </ConfirmDialog>
  );
}

export function ManagedUserRestrictions({
  role,
  user,
  limits,
  canBan,
  canUnban,
  refresh,
  onAuthorityLoss,
  overview,
  visible,
  tabID,
  onShow,
  history,
  deletion,
}: {
  role: ManagementRole;
  user: AdminUser;
  limits: Limits;
  canBan: boolean;
  canUnban: boolean;
  refresh: () => Promise<unknown>;
  onAuthorityLoss?: () => void;
  overview: boolean;
  visible: boolean;
  tabID: string;
  onShow: () => void;
  history: ReactNode;
  deletion: ReactNode;
}) {
  const { t } = useTranslation();
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const focusRequested = useRef(false);
  const [saved, setSaved] = useState(0);
  const [review, setReview] = useState<{
    currentRevision: string;
    intent: Restriction;
    retry: boolean;
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const operation = useRetainedOperation(
    (intent: Restriction, key) =>
      intent.kind === 'ban'
        ? banManagedUser(
            role,
            user.id,
            {
              reason: intent.reason,
              duration_seconds: intent.seconds,
              expected_revision: intent.revision,
            },
            key,
          )
        : unbanManagedUser(role, user.id, intent.revision, key),
    refresh,
    managementRoot(role),
  );
  useEffect(() => {
    if (isUnauthorized(operation.error) || isForbidden(operation.error)) onAuthorityLoss?.();
  }, [operation.error, onAuthorityLoss]);
  useEffect(() => {
    if (!visible || !focusRequested.current) return;
    focusRequested.current = false;
    reasonRef.current?.focus({ preventScroll: true });
    reasonRef.current?.scrollIntoView?.({ block: 'center' });
  }, [visible]);
  const pending = operation.outcome === 'unknown' ? operation.variables : undefined;
  const intent = review?.currentRevision === user.revision ? review.intent : null;
  const allowed = (action: Restriction) =>
    action.kind === 'unban'
      ? canUnban
      : canBan &&
        (action.seconds === null ? limits.permanent : action.seconds <= limits.maxSeconds);
  const canSubmit =
    intent &&
    allowed(intent) &&
    (pending
      ? intent === pending
      : intent.revision === user.revision && (intent.kind === 'unban') === user.is_banned);
  const busy = operation.isPending || checking;
  const locked =
    busy ||
    !!pending ||
    operation.outcome === 'refresh-failed' ||
    (operation.outcome === 'conflict' && !!operation.refreshError);
  const open = (action: Restriction) => {
    if (!allowed(action) || busy) return;
    if (!pending) operation.reset();
    setReview({ currentRevision: user.revision, intent: action, retry: !!pending });
  };
  const unban = () => open({ kind: 'unban', revision: user.revision });
  const check = async () => {
    if (busy) return;
    setChecking(true);
    try {
      if (operation.isSuccess) await operation.refresh();
      else await operation.check();
    } finally {
      setChecking(false);
    }
  };
  const feedback =
    operation.outcome !== 'idle' && operation.outcome !== 'pending' ? (
      <div className="user-save-result">
        {pending ? (
          <OutcomeNote
            outcome={{ kind: 'unknown', recheck: check }}
            busy={busy}
            body={t('management.users.restrictionUnknown')}
          />
        ) : operation.outcome === 'refresh-failed' ? (
          <OutcomeNote outcome={{ kind: 'savedRefreshFailed', recheck: check }} busy={busy} />
        ) : operation.outcome === 'conflict' ? (
          <OutcomeNote
            outcome={{ kind: 'conflict', reload: check }}
            busy={busy}
            body={t('management.users.restrictionChanged')}
          />
        ) : operation.isSuccess ? (
          <OutcomeNote outcome={{ kind: 'saved' }} />
        ) : null}
        {operation.outcome === 'failed' && operation.error ? (
          <ErrorState error={operation.error} />
        ) : null}
        {operation.refreshError ? <ErrorState error={operation.refreshError} /> : null}
        {pending && !intent && allowed(pending) && (
          <Button
            type="button"
            variant="danger-outline"
            disabled={busy}
            onClick={() => open(pending)}
          >
            {t('management.users.restrictionRetry')}
          </Button>
        )}
      </div>
    ) : null;
  const actionable = user.is_banned ? canUnban : canBan;
  const shortcut = overview && actionable;
  return (
    <>
      <section
        role="tabpanel"
        className="nb-stack"
        id={`${tabID}-penalties-panel`}
        aria-labelledby={`${tabID}-penalties`}
        hidden={!visible}
      >
        {history}
        {(actionable || feedback) && (
          <Card>
            <h2>{t('management.users.banSectionTitle')}</h2>
            {actionable &&
              (user.is_banned ? (
                <FormActions>
                  <Button type="button" variant="danger-outline" disabled={locked} onClick={unban}>
                    {t('management.users.unban')}
                  </Button>
                </FormActions>
              ) : (
                <BanForm
                  key={saved}
                  limits={limits}
                  inputRef={reasonRef}
                  disabled={locked}
                  onReview={(reason, seconds, unit) =>
                    open({ kind: 'ban', revision: user.revision, reason, seconds, unit })
                  }
                />
              ))}
            {visible && !intent && feedback}
          </Card>
        )}
      </section>
      {overview && !intent && feedback}
      {(overview || visible) && (shortcut || deletion) ? (
        <Card className="user-danger">
          <h2>{t('management.users.dangerTitle')}</h2>
          {shortcut && (
            <div className="user-danger-row">
              <p>
                {t(
                  user.is_banned ? 'management.users.unbanBody' : 'management.users.banConsequence',
                )}
              </p>
              <Button
                variant="danger-outline"
                type="button"
                disabled={locked}
                onClick={() => {
                  if (user.is_banned) unban();
                  else {
                    focusRequested.current = true;
                    onShow();
                  }
                }}
              >
                {t(user.is_banned ? 'management.users.unbanAction' : 'management.users.banAction')}
              </Button>
            </div>
          )}
          {deletion ? (
            <div className="user-danger-row">
              <p>{t('management.users.deleteConsequence')}</p>
              {deletion}
            </div>
          ) : null}
        </Card>
      ) : null}
      {intent && (
        <RestrictionReview
          user={user}
          intent={intent}
          busy={busy}
          retry={!!review?.retry}
          allowed={!!canSubmit}
          onClose={() => setReview(null)}
          onConfirm={() => {
            if (!canSubmit || busy) return;
            operation.mutate(intent, {
              onSuccess: () => {
                setReview(null);
                setSaved((value) => value + 1);
              },
              onError: (error) => {
                if (conflictOrUnknown(error)) setReview(null);
              },
            });
          }}
        >
          {feedback}
        </RestrictionReview>
      )}
    </>
  );
}
