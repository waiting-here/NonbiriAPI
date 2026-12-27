import { useLayoutEffect, useRef, useState } from 'react';
import { revealPageResults, usePageResults } from '@shared/operations/usePageResults';
import { useTranslation } from 'react-i18next';
import {
  type AdminUser,
  type ManagementRole,
  managementRoot,
  mutateManagedUser,
} from '@shared/operations/managedUsers';
import type { StewardPermissions } from '@shared/operations/stewardPermissions';
import { ConfirmDialog } from './ConfirmDialog';
import { responseOutcomeUnknown, operationKey } from '@shared/operations/api';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { isApiError, isManagementForbidden, isUnauthorized } from '@shared/query/http';
import { formatCount } from '@shared/utils/formatNumber';
import { Button, Field, Fold } from './ui';
import { WrappingSelect } from './ui/WrappingSelect';
import { ErrorState, RequestErrorText } from './States';
import { DraftLeaveGuard } from './charity/DraftLeaveScope';
import {
  INFERENCE_LIMITS,
  parseInferenceLimit,
  inferenceCeiling,
  type InferenceLimitKey,
  type ManagedLimitKey,
  type InferenceLimitPatch,
} from '@shared/operations/userInferenceLimits';

type DraftValue = { mode: 'keep' | 'inherit' | 'set'; value: string };
type BatchItem = {
  id: string;
  username: string;
  key: string;
  body: InferenceLimitPatch & { mode: 'profile'; expected_revision: string };
};
type ItemState = 'queued' | 'running' | 'saved' | 'failed' | 'unknown';
type ItemResult = { item: BatchItem; state: ItemState; error?: unknown };
const statusLabels: Record<ItemState, string> = {
  queued: 'common.governance.queued',
  running: 'common.governance.saving',
  saved: 'management.users.batchLimitSaved',
  failed: 'management.users.batchLimitFailed',
  unknown: 'management.users.batchLimitUnknown',
};

type BatchProps = {
  role: ManagementRole;
  scope?: string;
  users: AdminUser[];
  selected: string[];
  onSelected: (ids: string[]) => void;
  refresh: () => Promise<unknown>;
  onBusy: (busy: boolean) => void;
  pendingFilters?: boolean;
  loading: boolean;
  limits?: StewardPermissions['limits'];
  blockedInheritedLimits?: ManagedLimitKey[];
};

function LimitValues({ values }: { values: InferenceLimitPatch }) {
  const { t } = useTranslation();
  return (
    <dl className="user-limit-values">
      {INFERENCE_LIMITS.filter(({ key }) => key in values).map(({ key, label }) => (
        <div key={key}>
          <dt>{t(label)}</dt>
          <dd>{values[key] ?? t('management.users.batchLimitInherit')}</dd>
        </div>
      ))}
    </dl>
  );
}

function reviewable(row: ItemResult) {
  return row.state === 'failed' && !(isApiError(row.error) && row.error.status === 429);
}

function ResultRow({ row, current }: { row: ItemResult; current?: AdminUser }) {
  const { t } = useTranslation();
  const { item, state, error } = row;
  const conflict = isApiError(error) && error.status === 409;
  const compare = conflict && current && current.revision !== item.body.expected_revision;
  return (
    <li>
      <strong>
        {item.username} · #{item.id}
      </strong>
      {' · '}
      {t(statusLabels[state])}
      {compare ? (
        <div className="nb-sub">
          {INFERENCE_LIMITS.filter(({ key }) => key in item.body).map(({ key, label }) => (
            <p key={key}>
              {t('management.users.batchLimitChanged', {
                label: t(label),
                now: current[key] ?? t('management.users.batchLimitInherit'),
                sent: item.body[key] ?? t('management.users.batchLimitInherit'),
              })}
            </p>
          ))}
        </div>
      ) : error && state !== 'unknown' ? (
        <p className="nb-sub">
          <RequestErrorText error={error} />
        </p>
      ) : null}
    </li>
  );
}

export function UserLimitBatch(props: BatchProps) {
  const { role, users, selected, scope = '', onSelected, refresh, onBusy, loading } = props;
  const { t } = useTranslation();
  const [results, setResults] = useState<ItemResult[]>([]);
  const [submittedScope, setSubmittedScope] = useState<string>();
  const [restart, setRestart] = useState(false);
  const [correction, setCorrection] = useState<InferenceLimitPatch>();
  const section = usePageResults(t('management.users.batchLimits'));
  const reveal = useRef(false);
  useLayoutEffect(() => {
    // Restore the start once after a confirmation. Later replies must not move the reader.
    if (!reveal.current) return;
    reveal.current = false;
    revealPageResults(section.id);
  });
  const clearReport = () => {
    setResults([]);
    setRestart(false);
    setCorrection(undefined);
    setSubmittedScope(undefined);
  };
  if (submittedScope !== undefined && submittedScope !== scope) {
    setSubmittedScope(undefined);
    setCorrection(undefined);
    setRestart(false);
  }
  const update = (item: BatchItem, state: ItemState, error?: unknown) =>
    setResults((current) =>
      current.map((row) => (row.item.id === item.id ? { item, state, error } : row)),
    );
  const operation = useRetainedOperation(
    async (items: BatchItem[], _key, context) => {
      for (const item of items) {
        context.assertCurrent();
        context.commit(() => update(item, 'running'));
        try {
          await mutateManagedUser(role, item.id, item.body, item.key, context.signal);
          context.commit(() => update(item, 'saved'));
        } catch (error) {
          context.commit(() =>
            update(item, responseOutcomeUnknown(error) ? 'unknown' : 'failed', error),
          );
          if (isUnauthorized(error) || isManagementForbidden(error)) throw error;
        }
      }
    },
    refresh,
    managementRoot(role),
    {
      clearSecrets: (reason) => {
        if (reason === 'authority-lost') clearReport();
      },
    },
  );
  const execute = async (items: BatchItem[]) => {
    onBusy(true);
    try {
      await operation.mutateAsync(items);
    } catch {
      /* The retained operation owns error recovery. */
    } finally {
      onBusy(false);
    }
  };
  const recovering = results.filter(
    (row) =>
      row.state === 'unknown' ||
      row.state === 'queued' ||
      (row.state === 'failed' && !reviewable(row)),
  );
  const rejected = results.filter(reviewable);
  const uncertain = results.some(({ state }) => state === 'unknown');
  const writing =
    operation.isPending && results.some(({ state }) => state === 'queued' || state === 'running');
  const saved = results.filter((row) => row.state === 'saved').length;
  const first = results[0];
  const startNew = () => {
    reveal.current = true;
    operation.reset();
    clearReport();
    if (submittedScope !== scope) return;
    const originalSelection =
      results.length === selected.length && results.every(({ item }) => selected.includes(item.id));
    if (!originalSelection) return;
    const rejectedHere = rejected.filter(({ item }) => users.some((user) => user.id === item.id));
    onSelected(rejectedHere.map(({ item }) => item.id));
    setCorrection(rejectedHere[0]?.item.body);
    setSubmittedScope(scope);
  };
  if (!first && !users.length && !operation.error) return null;
  return (
    <div className="user-limit-batch" {...section} hidden={props.pendingFilters && !first}>
      <Fold
        plain
        title={t('management.users.batchLimits')}
        summary={
          first ? (
            <span role="status">
              {writing
                ? t('management.users.batchLimitPending')
                : t('management.users.batchLimitSummary', { saved, total: results.length })}
            </span>
          ) : selected.length ? (
            t('management.users.limitSelectionCount', { count: selected.length })
          ) : undefined
        }
      >
        {first ? (
          <div className="nb-form user-limit-report">
            <DraftLeaveGuard
              dirty={writing || uncertain}
              allowNavigation={({ currentLocation, nextLocation }) =>
                currentLocation.pathname === nextLocation.pathname &&
                new URLSearchParams(currentLocation.search).get('tab') ===
                  new URLSearchParams(nextLocation.search).get('tab')
              }
            />
            <LimitValues values={first.item.body} />
            <ul aria-label={t('management.users.batchResultList')}>
              {results.map((row) => (
                <ResultRow
                  key={row.item.id}
                  row={row}
                  current={loading ? undefined : users.find((u) => u.id === row.item.id)}
                />
              ))}
            </ul>
            {!writing && recovering.length > 0 && (
              <p className="nb-sub">
                {t('management.users.batchLimitRecovery', { count: recovering.length })}
              </p>
            )}
            {rejected.length > 0 && (
              <p className="nb-sub">{t('management.users.batchLimitReview')}</p>
            )}
            <div className="nb-actions">
              {recovering.length > 0 && !writing && (
                <Button
                  variant="primary"
                  disabled={loading || operation.isPending}
                  onClick={() => {
                    reveal.current = true;
                    void execute(recovering.map((row) => row.item));
                  }}
                >
                  {t('management.users.batchLimitRetry')}
                </Button>
              )}
              <Button
                disabled={operation.isPending || loading}
                onClick={() => (uncertain ? setRestart(true) : startNew())}
              >
                {t('management.users.batchLimitNew')}
              </Button>
            </div>
            <ConfirmDialog
              open={restart}
              title={t('management.users.batchLimitNew')}
              description={t('management.users.batchLimitLeave')}
              confirmLabel={t('management.users.batchLimitNew')}
              onCancel={() => setRestart(false)}
              onConfirm={startNew}
            />
          </div>
        ) : users.length > 0 ? (
          <LimitEditor
            {...props}
            loading={loading || !!props.pendingFilters}
            key={scope}
            correction={correction}
            onApply={(items) => {
              reveal.current = true;
              setSubmittedScope(scope);
              setResults(items.map((item) => ({ item, state: 'queued' })));
              void execute(items);
            }}
          />
        ) : null}
        {operation.error ? <ErrorState error={operation.error} /> : null}
        {operation.refreshError ? (
          <ErrorState error={operation.refreshError} onRetry={() => void operation.refresh()} />
        ) : null}
      </Fold>
    </div>
  );
}

function LimitEditor({
  users,
  selected,
  onSelected,
  loading,
  limits,
  blockedInheritedLimits,
  correction,
  onApply,
}: Pick<
  BatchProps,
  'users' | 'selected' | 'onSelected' | 'loading' | 'limits' | 'blockedInheritedLimits'
> & { correction?: InferenceLimitPatch; onApply: (items: BatchItem[]) => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(
    () =>
      Object.fromEntries(
        INFERENCE_LIMITS.map(({ key }) => [
          key,
          {
            mode:
              correction?.[key] === null
                ? 'inherit'
                : correction?.[key] === undefined
                  ? 'keep'
                  : 'set',
            value: correction?.[key] ?? '',
          },
        ]),
      ) as Record<InferenceLimitKey, DraftValue>,
  );
  const [confirmation, setConfirmation] = useState<BatchItem[] | null>(null);
  const confirmedValues = confirmation?.[0]?.body;
  const values: InferenceLimitPatch = {};
  const invalidKeys = new Set<InferenceLimitKey>();
  for (const { key, max } of INFERENCE_LIMITS) {
    const field = draft[key];
    if (field.mode === 'inherit') {
      if (blockedInheritedLimits?.includes(key)) invalidKeys.add(key);
      else values[key] = null;
    } else if (field.mode === 'set') {
      const value = parseInferenceLimit(field.value, inferenceCeiling(key, max, limits));
      if (value === undefined || value === null) invalidKeys.add(key);
      else values[key] = value;
    }
  }
  const invalid = invalidKeys.size > 0;
  const chosen = users.filter((user) => selected.includes(user.id));
  const start = () => {
    if (loading || invalid || Object.keys(values).length === 0 || chosen.length === 0) return;
    const items = chosen.map((user) => ({
      id: user.id,
      username: user.username,
      key: operationKey(),
      body: { ...values, mode: 'profile' as const, expected_revision: user.revision },
    }));
    setConfirmation(items);
  };

  return (
    <>
      <ConfirmDialog
        open={confirmation !== null}
        title={t('management.users.batchLimitApply')}
        description={t('common.governance.batchUsers', { count: confirmation?.length ?? 0 })}
        confirmLabel={t('management.users.batchLimitApply')}
        confirmDisabled={loading || invalid}
        onCancel={() => setConfirmation(null)}
        onConfirm={() => {
          if (!confirmation || loading || invalid) return;
          onApply(confirmation);
        }}
      >
        {confirmedValues && <LimitValues values={confirmedValues} />}
        <ul>
          {confirmation?.map((item) => (
            <li key={item.id}>
              {item.username} · {item.id}
            </li>
          ))}
        </ul>
      </ConfirmDialog>
      <div className="nb-form">
        <p className="nb-sub">{t('management.users.batchScope')}</p>
        <div className="nb-actions">
          <Button
            type="button"
            disabled={loading || users.length === 0}
            onClick={() => onSelected(users.map((user) => user.id))}
          >
            {t('management.users.selectPageLimits')}
          </Button>
          <Button
            type="button"
            disabled={loading || selected.length === 0}
            onClick={() => onSelected([])}
          >
            {t('management.users.clearLimitSelection')}
          </Button>
        </div>
        <fieldset className="nb-form user-limit-batch-fields" disabled={loading}>
          {INFERENCE_LIMITS.map(({ key, label, max }) => {
            const ceiling = inferenceCeiling(key, max, limits);
            const blocked = blockedInheritedLimits?.includes(key);
            return (
              <div className="nb-grid nb-grid--2" key={key}>
                <Field
                  label={t('management.users.batchLimitAction', { label: t(label) })}
                  help={
                    blocked
                      ? t('common.governance.inheritAboveCeiling')
                      : ceiling === 0
                        ? t('management.users.batchNoValue')
                        : undefined
                  }
                >
                  {(props) => (
                    <WrappingSelect
                      {...props}
                      value={draft[key].mode}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          [key]: { ...draft[key], mode: event.target.value as DraftValue['mode'] },
                        })
                      }

                      options={[
                        { value: 'keep', label: t('management.users.batchLimitKeep') },
                        {
                          value: 'inherit',
                          disabled: blocked,
                          label: t('management.users.batchLimitInherit'),
                        },
                        {
                          value: 'set',
                          disabled: ceiling === 0,
                          label: t('management.users.batchLimitSet'),
                        },
                      ]}
                    />
                  )}
                </Field>
                {draft[key].mode === 'set' && (
                  <Field
                    label={t(label)}
                    error={
                      invalidKeys.has(key)
                        ? ceiling === 0
                          ? t('management.users.batchNoValue')
                          : t('management.users.batchValueRange', {
                              max: formatCount(String(ceiling)).display,
                            })
                        : undefined
                    }
                    help={
                      limits && !invalidKeys.has(key)
                        ? t('common.governance.ceiling', { max: ceiling })
                        : undefined
                    }
                  >
                    {(props) => (
                      <input
                        {...props}
                        inputMode="numeric"
                        value={draft[key].value}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            [key]: { ...draft[key], value: event.target.value },
                          })
                        }
                      />
                    )}
                  </Field>
                )}
              </div>
            );
          })}
        </fieldset>
        <div className="nb-actions">
          <Button
            variant="primary"
            disabled={loading || invalid || chosen.length === 0 || Object.keys(values).length === 0}
            onClick={start}
          >
            {t('management.users.batchLimitApply')}
          </Button>
        </div>
        {chosen.length > 0 && !loading && (
          <Fold plain title={t('management.users.inferenceLimitRules')}>
            <p>{t('management.users.inferenceLimitHelp')}</p>
            <ul>
              {chosen.map((user) => (
                <li key={user.id}>
                  <strong>
                    {user.username} · #{user.id}
                  </strong>
                  :{' '}
                  {INFERENCE_LIMITS.map(({ key, label }, index) => (
                    <span className="nb-amount" key={key}>
                      {t(label)}{' '}
                      {formatCount(user[('effective_' + key) as keyof AdminUser] as string).display}
                      {index < INFERENCE_LIMITS.length - 1 ? ' · ' : ''}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          </Fold>
        )}
      </div>
    </>
  );
}
