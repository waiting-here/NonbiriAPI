import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { managementRoot, type ManagementRole } from '@shared/operations/managedUsers';
import {
  resourceAdjustmentLimit,
  getManagedResources,
  resourceAdjustmentPreview,
  type ManagedResource,
  type ResourceAdjustment,
} from '@shared/operations/managedResources';
import { isUnauthorized, isManagementForbidden } from '@shared/query/http';
import { exceedsCodePointLimit, hasForbiddenScalar } from '@shared/utils/textLimits';
import { useResourceAdjustment } from './useResourceAdjustment';
import { UserActionDescription } from './UserActionDescription';
import { DraftLeaveGuard } from './charity/DraftLeaveScope';
import {
  Button,
  DataTable,
  Field,
  Note,
  OutcomeNote,
  Segmented,
  type OutcomePresentation,
} from './ui';
import { WrappingSelect } from './ui/WrappingSelect';
import { Card, EmptyState, ErrorState, LoadingState, SectionHead } from './States';
import { QueryFeedback } from './QueryFeedback';
import { ConfirmDialog } from './ConfirmDialog';

export function UserResources({
  role,
  account,
  userId,
  userName,
  onAuthorityLoss,
  editable,
}: {
  role: ManagementRole;
  account: string;
  userId: string;
  userName: string;
  onAuthorityLoss?: () => void;
  editable: boolean;
}) {
  const { t, i18n } = useTranslation();
  const groupNames: Record<string, string> = {
    drawing: t('management.resources.groups.drawing'),
    gacha: t('management.resources.groups.gacha'),
    cards: t('management.resources.groups.cards'),
    lake: t('management.resources.groups.lake'),
    whale: t('management.resources.groups.whale'),
  };

  const editor = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState('');
  const [group, setGroup] = useState('all');
  const [selected, setSelected] = useState<ManagedResource | null>(null);
  const [previous, setPrevious] = useState<string | null>(null);
  const [switchTo, setSwitchTo] = useState<ManagedResource | null>(null);
  const focusEditor = () => {
    editor.current?.focus({ preventScroll: true });
    editor.current?.scrollIntoView?.({ block: 'start' });
  };
  useEffect(() => {
    if (selected) focusEditor();
  }, [selected]);
  const [direction, setDirection] = useState<ResourceAdjustment['direction']>('increase');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [review, setReview] = useState<{ input: ResourceAdjustment; retry: boolean } | null>(null);
  const confirm = review?.input;
  const query = useQuery({
    queryKey: [...managementRoot(role), 'resources', account, userId],
    queryFn: ({ signal }) => getManagedResources(role, userId, signal),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const refresh = async () => {
    const result = await query.refetch();
    if (result.error) throw result.error;
  };
  const mutation = useResourceAdjustment(role, userId, refresh, () => setSelected(null));
  const denied = [query.error, mutation.error, mutation.refreshError].some(
    (error) => isUnauthorized(error) || isManagementForbidden(error),
  );
  useEffect(() => {
    if (denied) onAuthorityLoss?.();
  }, [denied, onAuthorityLoss]);

  const busy = mutation.isPending || mutation.isChecking || query.isFetching;
  const unresolved = mutation.unknown || mutation.needsRead;
  const locked = busy || unresolved || denied || !editable;
  const dirty =
    selected !== null &&
    (!!quantity || !!reason || direction !== 'increase' || unresolved || mutation.isPending);
  const live = selected && query.data?.find((r) => r.id === selected.id);
  const conflict =
    !unresolved &&
    selected !== null &&
    (mutation.outcome === 'conflict' ||
      !live ||
      live.quantity !== selected.quantity ||
      live.minimum !== selected.minimum ||
      live.capacity !== selected.capacity ||
      live.maximum !== selected.maximum);
  const edit = (item: ManagedResource | null) => {
    if (locked) return;
    setSelected(item);
    setQuantity('');
    setReason('');
    setDirection('increase');
    setPrevious(null);
    mutation.reset();
  };
  const reload = async () => {
    if (!selected || locked) return;
    const result = await query.refetch();
    if (result.error) return;
    const latest = result.data?.find((r) => r.id === selected.id);
    if (!latest) return;
    setPrevious(latest.quantity === selected.quantity ? null : selected.quantity);
    setSelected(latest);
    mutation.reset();
  };
  const outcome: OutcomePresentation = mutation.needsRead
    ? { kind: 'savedRefreshFailed', recheck: () => void mutation.refresh() }
    : mutation.unknown
      ? { kind: 'unknown', recheck: () => void mutation.check() }
      : conflict
        ? { kind: 'conflict', reload: () => void reload(), inputPreserved: true }
        : mutation.isSuccess
          ? { kind: 'saved' }
          : { kind: 'idle' };
  const message = mutation.expired
    ? t('management.resources.expired')
    : mutation.unknown && mutation.refreshError
      ? t('management.resources.checkFailed')
      : mutation.retryable
        ? t('management.resources.notRecorded')
        : conflict
          ? t(live ? 'management.resources.conflict' : 'management.resources.missing')
          : undefined;
  const name = (r: ManagedResource) =>
    i18n.resolvedLanguage?.startsWith('zh') ? r.name : r.name_en;
  const next = selected ? resourceAdjustmentPreview(selected, direction, quantity) : null;
  const maximum = selected ? resourceAdjustmentLimit(selected, direction) : '0';
  const reasonError = exceedsCodePointLimit(reason, 512)
    ? t('management.resources.reasonLong')
    : hasForbiddenScalar(reason)
      ? t('management.resources.reasonControl')
      : reason && /^\p{White_Space}+$/u.test(reason)
        ? t('management.resources.reasonRequired')
        : undefined;
  const valid = !conflict && !query.error && next !== null && !!reason && !reasonError;
  const newLake = query.data?.some((r) => r.id === 'lake:gear:bambooPole' && r.quantity === '0');
  const lakeChange =
    direction === 'increase'
      ? newLake
        ? t('management.resources.lakeFirst')
        : undefined
      : selected?.id === 'lake:xp'
        ? t('management.resources.lakeSkills')
        : selected?.id.startsWith('lake:gear:')
          ? t('management.resources.lakeGear')
          : selected?.id.startsWith('lake:bait:') && next === '0'
            ? t('management.resources.lakeBait')
            : undefined;
  const impact =
    selected?.group === 'whale'
      ? t('management.resources.whaleBalance')
      : selected?.group === 'cards'
        ? t('management.resources.cardChanges')
        : selected?.group === 'lake'
          ? [t('management.resources.lakeCast'), lakeChange].filter(Boolean).join(' ')
          : undefined;
  const items = (query.data ?? []).filter(
    (r) =>
      (group === 'all' || r.group === group) &&
      `${r.name} ${r.name_en}`.toLocaleLowerCase().includes(filter.toLocaleLowerCase()),
  );
  if (query.isPending) return <LoadingState />;
  if (!query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return (
    <section className="nb-stack" aria-label={t('management.resources.title')}>
      {editable && dirty ? (
        <DraftLeaveGuard
          dirty
          allowNavigation={({ currentLocation, nextLocation }) => {
            const params = new URLSearchParams(nextLocation.search);
            return (
              currentLocation.pathname === nextLocation.pathname &&
              params.get('user') === userId &&
              (role === 'admin' || params.get('tab') === 'users')
            );
          }}
        />
      ) : null}
      <SectionHead
        title={t('management.resources.title')}
        description={t('management.resources.description')}
      />
      {!editable ? <Note>{t('management.resources.readOnly')}</Note> : null}
      <QueryFeedback query={query} />
      {query.error && !mutation.needsRead ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : null}
      {selected && editable ? (
        <div ref={editor} tabIndex={-1} className="user-resource-editor">
          <Card>
            <SectionHead
              title={name(selected)}
              description={t('management.resources.adjustHelp')}
            />
            {previous && !conflict ? (
              <Note tone="warn">
                {t('management.resources.changed', { before: previous, after: selected.quantity })}
              </Note>
            ) : null}
            <Segmented
              label={t('management.resources.direction')}
              value={direction}
              disabled={locked}
              options={(['increase', 'decrease'] as const).map((value) => ({
                value,
                label: t(
                  value === 'increase'
                    ? 'management.resources.increase'
                    : 'management.resources.decrease',
                ),
              }))}
              onChange={setDirection}
            />
            <Field
              label={t('management.resources.quantity')}
              help={
                maximum === '0'
                  ? t('management.resources.unavailable')
                  : t('management.resources.maximum', { maximum })
              }
              error={
                quantity && next === null && maximum !== '0'
                  ? t('management.resources.invalidAmount', { maximum })
                  : undefined
              }
            >
              {(field) => (
                <input
                  {...field}
                  inputMode="numeric"
                  value={quantity}
                  disabled={locked}
                  onChange={(event) => setQuantity(event.target.value)}
                />
              )}
            </Field>
            <p className="user-resource-amount" aria-live="polite">
              {t('management.resources.beforeAfter', {
                before: selected.quantity,
                after: next ?? '—',
              })}
            </p>
            <Field label={t('management.resources.reason')} error={reasonError}>
              {(field) => (
                <textarea
                  {...field}
                  rows={2}
                  required
                  value={reason}
                  disabled={locked}
                  onChange={(event) => setReason(event.target.value)}
                />
              )}
            </Field>
            {impact ? <Note>{impact}</Note> : null}
            <div className="nb-actions">
              <Button
                variant="primary"
                disabled={locked || !valid}
                onClick={() =>
                  setReview({
                    retry: false,
                    input: {
                      asset: selected.id,
                      direction,
                      quantity,
                      expected_quantity: selected.quantity,
                      reason,
                    },
                  })
                }
              >
                {t('management.resources.review')}
              </Button>
              <Button disabled={locked} onClick={() => edit(null)}>
                {t('common.cancel')}
              </Button>
            </div>
          </Card>
        </div>
      ) : null}
      {editable && !denied ? <OutcomeNote outcome={outcome} busy={busy} body={message} /> : null}
      {editable && mutation.retryable && !denied ? (
        <div className="nb-actions">
          <Button
            disabled={busy}
            onClick={() => {
              if (mutation.variables) setReview({ input: mutation.variables.input, retry: true });
            }}
          >
            {t('management.resources.inspect')}
          </Button>
        </div>
      ) : null}
      {mutation.error && (outcome.kind === 'idle' || denied) ? (
        <ErrorState error={mutation.error} />
      ) : null}
      {denied && mutation.refreshError ? <ErrorState error={mutation.refreshError} /> : null}
      <div className="nb-toolbar">
        <div className="nb-actions">
          <Field label={t('management.resources.search')} size="medium">
            {(field) => (
              <input
                {...field}
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            )}
          </Field>
          <Field label={t('management.resources.group')} size="short">
            {(field) => (
              <WrappingSelect
                {...field}
                value={group}
                onChange={(event) => setGroup(event.target.value)}
                options={[
                  { value: 'all', label: t('management.resources.allGroups') },
                  ...[...new Set(query.data.map((r) => r.group))].map((value) => ({
                    value,
                    label: groupNames[value] ?? value,
                  })),
                ]}
              />
            )}
          </Field>
        </div>
        <div className="nb-actions">
          <Button
            disabled={busy || denied || mutation.needsRead || conflict}
            onClick={() => void refresh().catch(() => undefined)}
          >
            {t('common.refresh')}
          </Button>
        </div>
      </div>
      {items.length === 0 ? (
        <EmptyState title={t('common.noResults')} body={t('common.noResultsBody')} />
      ) : (
        <DataTable
          caption={t('management.resources.title')}
          rows={items}
          rowKey={(r) => r.id}
          columns={[
            {
              key: 'name',
              header: t('management.resources.resource'),
              cell: 'title',
              render: name,
            },
            {
              key: 'group',
              header: t('management.resources.group'),
              mobileLabel: t('management.resources.group'),
              cell: 'meta',
              render: (r) => groupNames[r.group] ?? r.group,
            },
            {
              key: 'quantity',
              header: t('management.resources.owned'),
              mobileLabel: t('management.resources.owned'),
              cell: 'meta',
              align: 'num',
              render: (r) => <span className="user-resource-amount">{r.quantity}</span>,
            },
            ...(editable
              ? [
                  {
                    key: 'adjust',
                    header: t('management.resources.adjust'),
                    cell: 'action' as const,
                    render: (r: ManagedResource) =>
                      r.minimum === r.capacity ? (
                        <span>{t('management.resources.fixed')}</span>
                      ) : (
                        <Button
                          disabled={locked || !!query.error}
                          onClick={() => {
                            if (r.id === selected?.id) focusEditor();
                            else if (dirty) setSwitchTo(r);
                            else edit(r);
                          }}
                        >
                          {t('management.resources.adjust')}
                        </Button>
                      ),
                  },
                ]
              : []),
          ]}
        />
      )}
      {switchTo && selected && editable && !denied ? (
        <ConfirmDialog
          open
          title={t('management.resources.replaceTitle')}
          description={t('management.resources.replaceDraft', {
            current: name(selected),
            next: name(switchTo),
          })}
          confirmLabel={t('management.resources.replaceConfirm')}
          danger
          confirmDisabled={locked || !!query.error}
          onCancel={() => setSwitchTo(null)}
          onConfirm={() => {
            edit(switchTo);
            setSwitchTo(null);
          }}
        />
      ) : null}
      {confirm && selected && editable && !denied ? (
        <ConfirmDialog
          open
          title={t('management.resources.confirmTitle')}
          confirmLabel={t(
            review.retry ? 'management.resources.again' : 'management.resources.confirm',
          )}
          danger={confirm.direction === 'decrease' || review.retry}
          description={
            <UserActionDescription user={{ id: userId, username: userName }}>
              <p className="nb-wrap-anywhere">
                {name(selected)} ·{' '}
                {t(
                  confirm.direction === 'increase'
                    ? 'management.resources.increase'
                    : 'management.resources.decrease',
                )}{' '}
                {confirm.quantity}
              </p>
              <p className="user-resource-amount">
                {t('management.resources.beforeAfter', {
                  before: confirm.expected_quantity,
                  after: resourceAdjustmentPreview(selected, confirm.direction, confirm.quantity),
                })}
              </p>
              {review.retry ? <Note tone="warn">{t('management.resources.caution')}</Note> : null}
              {!review.retry && conflict ? <Note tone="warn">{message}</Note> : null}
              {impact ? <p>{impact}</p> : null}
              <p className="user-action-reason">
                <bdi>{confirm.reason}</bdi>
              </p>
            </UserActionDescription>
          }
          confirmDisabled={busy || (review.retry ? !mutation.retryable : locked || !valid)}
          onCancel={() => setReview(null)}
          onConfirm={() => {
            setReview(null);
            if (review.retry) void mutation.retry();
            else mutation.submit(confirm);
          }}
        />
      ) : null}
    </section>
  );
}
