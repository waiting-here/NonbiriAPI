import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from './ConfirmDialog';
import { Button, Field, Note, OutcomeNote, SaveBar, type OutcomePresentation } from './ui';
import { EmptyState, ErrorState, LoadingState } from './States';
import { managementRoot, type ManagementRole } from '@shared/operations/managedUsers';
import { UserActionDescription } from './UserActionDescription';
import { useControlChange } from '@shared/operations/useControlChange';
import {
  isApiError,
  isNotFoundError,
  isStewardPermissionDenied,
  isMfaRequired,
  isUnauthorized,
} from '@shared/query/http';
import {
  checkStewardPermissions,
  getStewardPermissions,
  saveStewardPermissions,
  stewardLimitKeys,
  DONATION_SCOPES,
  type StewardPermissions,
  type StewardLimit,
  type StewardPermission,
} from '@shared/operations/stewardPermissions';
import {
  compareDraft,
  displayLimit,
  draftFor,
  editableKeys,
  presetFor,
  rebaseDraft,
  restoreSetting,
  type ConflictKey,
  type PermissionDraft,
  type SettingKey,
} from '@shared/operations/stewardPermissionDraft';
import { permissionGroups } from '@shared/operations/stewardPermissionGroups';
import { permissionPresentationCopy } from './permissionPresentationCopy';
import { GrantGroup, PermissionLimits } from './StewardPermissionFields';
import './stewardPermissionEditor.css';

const copyKey = (key: string) => key.replaceAll('.', '_');
const noLongerEditable = (error: unknown) =>
  isNotFoundError(error) ||
  isStewardPermissionDenied(error) ||
  (isApiError(error) && error.code === 'forbidden');

type Props = {
  refreshUser?: () => Promise<unknown>;
  onDirtyChange?: (dirty: boolean) => void;
  role: ManagementRole;
  account: string;
  userId: string;
  userName?: string;
};
export function StewardPermissionEditor({
  role,
  account,
  userId,
  userName,
  onDirtyChange,
  refreshUser,
}: Props) {
  const client = useQueryClient();
  const key = [...managementRoot(role), 'steward-permissions', account, userId];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getStewardPermissions(role, userId, signal),
    staleTime: Infinity,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const challenge =
    isMfaRequired(query.error) ||
    (isApiError(query.error) && query.error.code === 'elevated_required');
  const lost = noLongerEditable(query.error);
  // A failed refetch keeps its scoped data. Revocation and sign-out must
  // instead discard the old editor, even if the next read is unavailable.
  const policy = lost || isUnauthorized(query.error) ? undefined : query.data;
  const handled = useRef(false);
  useEffect(() => {
    if (lost && !handled.current) {
      onDirtyChange?.(false);
      void refreshUser?.().catch(() => undefined);
    }
    if (lost) handled.current = true;
    else if (query.isSuccess) handled.current = false;
  }, [lost, onDirtyChange, refreshUser, query.isSuccess]);
  const rereadPolicy = () => client.resetQueries({ queryKey: key, exact: true });
  const refresh = async () => {
    const result = await query.refetch();
    if (result.error) throw result.error;
  };
  if (query.isPending) return <LoadingState />;
  if (!policy) return <ErrorState error={query.error} onRetry={() => void rereadPolicy()} />;
  return (
    <>
      {challenge && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      <PermissionForm
        key={JSON.stringify(key)}
        role={role}
        userId={userId}
        name={userName ?? userId}
        onDirtyChange={onDirtyChange}
        policy={policy}
        challenge={challenge}
        readError={query.error}
        accept={(value) =>
          client.setQueryData<StewardPermissions>(key, (current) =>
            current && BigInt(current.revision) > BigInt(value.revision) ? current : value,
          )
        }
        refresh={refresh}
        onRevoked={() => {
          handled.current = true;
          onDirtyChange?.(false);
          void rereadPolicy();
          void refreshUser?.().catch(() => undefined);
        }}
      />
    </>
  );
}

function PermissionForm({
  role,
  userId,
  name,
  policy,
  challenge,
  readError,
  accept,
  onRevoked,
  refresh,
  onDirtyChange,
}: Pick<Props, 'role' | 'userId' | 'onDirtyChange'> & {
  name: string;
  policy: StewardPermissions;
  challenge: boolean;
  readError: Error | null;
  accept: (saved: StewardPermissions) => void;
  onRevoked: () => void;
  refresh: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const copy = permissionPresentationCopy(t);
  const [working, setDraft] = useState<PermissionDraft | null>(null);
  const draft = working ?? draftFor(policy);
  const [prior, setPrior] = useState(policy);
  const [conflicts, setConflicts] = useState(new Set<ConflictKey>());
  const [undo, setUndo] = useState<{ draft: PermissionDraft; label: string } | null>(null);
  const [confirm, setConfirm] = useState<'save' | 'retry' | null>(null);
  const [savedRevision, setSavedRevision] = useState<string>();
  const [updated, setUpdated] = useState(false);
  const [filter, setFilter] = useState('');
  const [category, setCategory] = useState('all');
  const [mode, setMode] = useState<'all' | 'enabled' | 'changed'>('all');
  const [target, setTarget] = useState<{ key: SettingKey } | null>(null);
  const [editingLimit, setEditingLimit] = useState<StewardLimit | null>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const presetPanel = useRef<HTMLDetailsElement>(null);
  const changes = compareDraft(draft, policy);
  const { changed, invalid, payload } = changes;
  const dirty = changed.size;
  const acknowledge = (saved: string, current: StewardPermissions) => {
    // The current policy may already reflect a later revocation. Retire this
    // draft before rendering it so the next edit cannot reinstate old grants.
    setDraft(null);
    setUndo(null);
    setConflicts(new Set());
    setUpdated(false);
    setSavedRevision(saved);
    accept(current);
  };
  const mutation = useControlChange({
    role,
    write: async (next: StewardPermissions, key, context) => {
      const receipt = await saveStewardPermissions(role, userId, next, key, context.signal);
      context.commit(() => acknowledge(receipt.revision, receipt));
      return receipt;
    },
    check: async (next, key, context) => {
      const receipt = await checkStewardPermissions(role, userId, next, key, context.signal);
      context.assertCurrent();
      if (receipt.status === 'applied') {
        acknowledge(String(BigInt(next.revision) + 1n), receipt.policy);
        return 'applied';
      }
      if (receipt.policy.revision !== next.revision || policy.revision !== next.revision) {
        accept(receipt.policy);
        return 'superseded';
      }
      return 'not_recorded';
    },
    refresh: async (source) => {
      // The status endpoint already returned the live policy with the receipt.
      if (source === 'write') await refresh();
    },
  });
  const checking = mutation.isPending || mutation.isChecking;
  const preserve = dirty > 0 || checking || mutation.unknown || mutation.needsRead;
  if (prior.revision !== policy.revision) {
    setPrior(policy);
    if (working) {
      const merged = rebaseDraft(working, prior, policy, conflicts);
      setDraft(merged.draft);
      setConflicts(merged.conflicts);
      setUpdated(compareDraft(merged.draft, policy).changed.size > 0);
    }
    setConfirm(null);
    setUndo(null);
  }
  useEffect(() => {
    onDirtyChange?.(preserve);
  }, [preserve, onDirtyChange]);
  useEffect(() => {
    if (!target) return;
    const row = document.getElementById('grant-' + target.key);
    if (!row) return;
    const fold = row.closest('details');
    if (fold) fold.open = true;
    row.scrollIntoView?.({ block: 'center' });
    const field =
      row.querySelector<HTMLInputElement>('input:checked:not(:disabled)') ??
      row.querySelector<HTMLInputElement>('input:not(:disabled)');
    field?.focus({ preventScroll: true });
  }, [target]);
  const denied = [mutation.error, mutation.refreshError].some(
    (error) => noLongerEditable(error) || isUnauthorized(error),
  );
  const reloaded = useRef(false);
  useEffect(() => {
    if (denied && !reloaded.current) onRevoked();
    reloaded.current = denied;
  }, [denied, onRevoked]);
  useEffect(() => {
    const notice = feedback.current;
    if (!notice || checking || mutation.outcome === 'idle' || !notice.getClientRects().length)
      return;
    notice.scrollIntoView?.({ block: 'center' });
    notice.focus({ preventScroll: true });
  }, [checking, mutation.outcome]);
  const retrying = confirm === 'retry';
  const locked =
    denied ||
    checking ||
    mutation.unknown ||
    mutation.needsRead ||
    (mutation.outcome === 'conflict' && !mutation.superseded);
  const retryable =
    mutation.retryable && !denied && policy.revision === mutation.variables?.input.revision;
  const reload = () =>
    void refresh()
      .then(() => mutation.reset())
      .catch(() => undefined);
  const outcome: OutcomePresentation = mutation.unknown
    ? { kind: 'unknown', recheck: () => void mutation.check() }
    : mutation.needsRead
      ? { kind: 'savedRefreshFailed', recheck: () => void mutation.refresh() }
      : mutation.outcome === 'conflict' && !mutation.superseded
        ? { kind: 'conflict', reload, inputPreserved: true }
        : { kind: 'idle' };
  const body = mutation.expired
    ? t('management.permissions.expired')
    : mutation.unknown && mutation.refreshError
      ? t('management.permissions.checkFailed')
      : retryable
        ? t('management.permissions.notRecorded')
        : undefined;
  const edit = (next: PermissionDraft) => {
    setSavedRevision(undefined);
    if (mutation.error && !locked) mutation.reset();
    setUpdated(false);
    setUndo(null);
    setDraft(next);
    if (conflicts.size) {
      const remaining = compareDraft(next, policy).changed;
      setConflicts(new Set([...conflicts].filter((key) => remaining.has(key))));
    }
  };
  const restore = (key: SettingKey) => edit(restoreSetting(draft, policy, key));
  const keep = (key: ConflictKey) =>
    setConflicts(new Set([...conflicts].filter((item) => item !== key)));
  const resetView = (group = 'all', nextMode: typeof mode = 'all') => {
    setCategory(group);
    setFilter('');
    setMode(nextMode);
    setTarget(null);
  };
  const locate = (key: SettingKey) => {
    const group =
      key === 'donation_scope'
        ? 'donations'
        : (permissionGroups.find((row) => row.keys.some((id) => id === key))?.id ?? 'limits');
    resetView(group);
    setTarget({ key });
  };
  const actions = { draft, policy, edit, changed, restore, locked, locate };
  const scopeName = (scope: StewardPermissions['donation_scope']) =>
    t(`management.permissions.scope.${scope}.label`);
  const titleFor = (key: StewardPermission) => t(`management.permissions.labels.${copyKey(key)}`);
  const limitTitle = (key: StewardLimit) => t(`management.permissions.limits.${copyKey(key)}`);
  const values = (key: SettingKey) => {
    if (key === 'donation_scope')
      return [
        t('management.permissions.scope.title'),
        scopeName(policy.donation_scope),
        scopeName(draft.donation_scope),
      ];
    if (stewardLimitKeys.includes(key as StewardLimit)) {
      const k = key as StewardLimit;
      return [limitTitle(k), displayLimit(k, policy.limits[k]), draft.inputs[k] || '—'];
    }
    const k = key as StewardPermission;
    const flag = (value: boolean) => t(value ? 'common.enabled' : 'common.disabled');
    return [titleFor(k), flag(policy.permissions[k]), flag(draft.permissions[k])];
  };
  const term = filter.trim().toLocaleLowerCase();
  const matches = (...text: string[]) =>
    !term ||
    term.split(/\s+/).every((word) => text.some((s) => s.toLocaleLowerCase().includes(word)));
  const matchKey = (key: SettingKey, enabled: boolean) =>
    mode === 'all' || (mode === 'enabled' ? enabled : changed.has(key));
  const scopeTitles = DONATION_SCOPES.flatMap((scope) => [
    scopeName(scope),
    t(`management.permissions.scope.${scope}.description`),
  ]);
  const groups = permissionGroups.map((group) => {
    const title = copy.groups[group.id].title;
    const visible = group.keys.filter((key) => {
      const pair = group.pairs?.find((item) => item.manage === key || item.read === key);
      return (
        matchKey(key, draft.permissions[key]) &&
        matches(key, title, titleFor(key), pair ? copy.pairs[pair.id] : '')
      );
    });
    const showScope =
      group.id === 'donations' &&
      matchKey('donation_scope', draft.donation_scope !== 'none') &&
      matches('donation_scope', title, t('management.permissions.scope.title'), ...scopeTitles);
    return { group, visible, showScope };
  });
  const visibleLimits = stewardLimitKeys.filter(
    (key) =>
      (editingLimit === key ||
        matchKey(key, !!draft.inputs[key] && Number(draft.inputs[key]) > 0)) &&
      matches(key, limitTitle(key), t('management.permissions.limitsTitle')),
  );
  const sections = groups.filter(
    (g) => (g.visible.length || g.showScope) && (category === 'all' || category === g.group.id),
  );
  const limits = category === 'all' || category === 'limits' ? visibleLimits : [];
  const shown =
    sections.reduce((n, g) => n + g.visible.length + Number(g.showScope), 0) + limits.length;
  const visibleChanges =
    sections.reduce(
      (n, g) =>
        n +
        g.visible.filter((k) => changed.has(k)).length +
        Number(g.showScope && changed.has('donation_scope')),
      0,
    ) + limits.filter((k) => changed.has(k)).length;
  const presets = [
    { level: 5, label: t('management.permissions.defaults') },
    { level: 6, label: t('management.permissions.all') },
    { level: 0, label: t('management.permissions.none') },
  ];
  const enabled = (candidate: PermissionDraft) =>
    editableKeys.filter((key) => candidate.permissions[key]).length;
  const summary = (candidate: PermissionDraft) =>
    t('management.permissions.summary', { count: enabled(candidate), total: editableKeys.length });
  const filterLabel = t('management.permissions.search');
  const modes = [
    ['all', t('management.permissions.allItems')],
    ['enabled', t('management.permissions.enabledOnly')],
    ['changed', t('common.governance.onlyChanges')],
  ] as const;

  const presetBar = (
    <details ref={presetPanel} className="perm-presets">
      <summary>{t('management.permissions.allSettings')}</summary>
      <p>{t('management.permissions.allSettingsHelp')}</p>
      <div>
        {presets.map(({ level, label }) => {
          const next = presetFor(policy, level);
          return (
            <button
              key={level}
              type="button"
              aria-label={label}
              disabled={locked || !!conflicts.size}
              onClick={() => {
                edit(next);
                setUndo({ label, draft });
                resetView();
                if (presetPanel.current) presetPanel.current.open = false;
              }}
            >
              <strong>{label}</strong>
              <span>{summary(next)}</span>
              <span>
                {t('management.permissions.scopeSummary', { name: scopeName(next.donation_scope) })}
              </span>
              <span>
                {t(
                  level ? 'management.permissions.presetTop' : 'management.permissions.presetZero',
                )}
              </span>
            </button>
          );
        })}
      </div>
    </details>
  );
  const problem = conflicts.size > 0 && (
    <div role="alert" className="perm-conflicts">
      <h3>{t('management.permissions.conflicts', { count: conflicts.size })}</h3>
      <p>{t('management.permissions.compare')}</p>
      {[...conflicts].map((key) => {
        const [name, original, next] = values(key);
        return (
          <div className="perm-resolve" key={key}>
            <strong>{name}</strong>
            <div>
              {t('management.permissions.stored')} · <b>{original}</b>
              <Button disabled={locked} size="sm" onClick={() => restore(key)}>
                {t('management.permissions.take')}
              </Button>
            </div>
            <div>
              {t('management.permissions.proposed')} · <b>{next}</b>
              <Button size="sm" disabled={locked} onClick={() => keep(key)}>
                {t('management.permissions.keep')}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
  const filtered = !!term || mode !== 'all';
  const countChanges = (keys: SettingKey[]) => keys.filter((key) => changed.has(key)).length;
  const categories = [
    {
      id: 'all',
      title: t('management.permissions.allCategories'),
      dirty: changed.size,
      summary: '',
    },
    ...groups.map(({ group, visible, showScope }) => {
      const keys: SettingKey[] = [...group.keys];
      if (group.id === 'donations') keys.push('donation_scope');
      const count = group.keys.filter((key) => draft.permissions[key]).length;
      return {
        id: group.id,
        title: copy.groups[group.id].title,
        dirty: countChanges(keys),
        summary: filtered
          ? String(visible.length + Number(showScope))
          : count + '/' + group.keys.length,
      };
    }),
    {
      id: 'limits',
      title: t('management.permissions.limitsTitle'),
      dirty: countChanges(stewardLimitKeys),
      summary: filtered ? String(visibleLimits.length) : '',
    },
  ];
  const chooseCategory = (value: string) => {
    setCategory(value);
    setTarget(null);
  };
  const nav = (
    <nav className="permission-categories" aria-label={t('management.permissions.categories')}>
      <select
        aria-label={t('management.permissions.categories')}
        value={category}
        onChange={(e) => chooseCategory(e.target.value)}
      >
        {categories.map(({ id, title, dirty: n, summary }) => (
          <option key={id} value={id}>
            {[title, summary, n ? t('management.permissions.changedHint', { count: n }) : '']
              .filter(Boolean)
              .join(' · ')}
          </option>
        ))}
      </select>
      {categories.map(({ id, title, dirty: n, summary }) => (
        <button
          type="button"
          key={id}
          aria-pressed={category === id}
          aria-label={id === 'limits' ? title : undefined}
          onClick={() => chooseCategory(id)}
        >
          <span>{title}</span>
          {n > 0 && (
            <span
              className="perm-count"
              aria-label={t('management.permissions.changedHint', { count: n })}
            >
              {n}
            </span>
          )}
          {summary && <small>{summary}</small>}
        </button>
      ))}
    </nav>
  );
  const saveGuard =
    outcome.kind !== 'idle' || mutation.error || conflicts.size || mutation.superseded;
  const review = (key: SettingKey) => {
    const [label, before, after] = values(key);
    return (
      <li key={key}>
        <strong>{label}</strong>
        <span>
          {before} <b>→</b> {after}
        </span>
        {!retrying ? (
          <Button
            variant="link"
            disabled={locked}
            size="sm"
            aria-label={t('management.permissions.restoreItem', { name: label })}
            onClick={(event) => {
              const buttons = Array.from(
                event.currentTarget.closest('.perm-review')!.querySelectorAll('button'),
              );
              const index = buttons.indexOf(event.currentTarget);
              (buttons[index + 1] ?? buttons[index - 1])?.focus();
              restore(key);
              if (dirty === 1) setConfirm(null);
            }}
          >
            {t('management.permissions.restore')}
          </Button>
        ) : null}
      </li>
    );
  };
  if (denied) return <ErrorState error={mutation.refreshError ?? mutation.error} />;
  return (
    <div className="perm-editor" hidden={challenge}>
      {readError && !mutation.needsRead && !challenge && (
        <ErrorState
          error={readError}
          onRetry={
            mutation.outcome === 'conflict' ? reload : () => void refresh().catch(() => undefined)
          }
        />
      )}
      <div className="perm-top">
        <div className="perm-line">
          <h2>{t('management.permissions.reviewFor', { name })}</h2>
          <span>{summary(draft)}</span>
          <button className="perm-jump" type="button" onClick={() => locate('donation_scope')}>
            {t('management.permissions.scopeSummary', { name: scopeName(draft.donation_scope) })}
          </button>
        </div>
        <p>{t('management.permissions.description')}</p>
        <div className="perm-tools">
          <details>
            <summary>{t('management.permissions.rules')}</summary>
            <p>{t('management.permissions.hardLimit')}</p>
            <p>{t('management.permissions.fixedExemptions')}</p>
            <p>{t('management.permissions.combinedActions')}</p>
          </details>
          {presetBar}
        </div>
      </div>
      {undo && (
        <Note
          action={
            <Button disabled={locked} onClick={() => edit(undo.draft)}>
              {t('management.permissions.undoPreset')}
            </Button>
          }
        >
          {t('management.permissions.applied', { name: undo.label })}
        </Note>
      )}
      {updated && !conflicts.size && <Note>{t('management.permissions.rebase')}</Note>}
      {savedRevision && mutation.outcome === 'confirmed' && !checking && !dirty && (
        <div role="status" className="perm-status" ref={feedback} tabIndex={-1}>
          {savedRevision === policy.revision ? (
            <OutcomeNote outcome={{ kind: 'saved' }} />
          ) : (
            <Note>{t('management.permissions.savedThenUpdated')}</Note>
          )}
        </div>
      )}
      <div className="perm-find">
        <Field label={filterLabel}>
          {(field) => (
            <input
              {...field}
              type="search"
              placeholder={t('management.permissions.searchPlaceholder')}
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setCategory('all');
                setTarget(null);
              }}
            />
          )}
        </Field>
        <div className="perm-line" role="group" aria-label={t('management.permissions.filters')}>
          {modes.map(([key, label]) => (
            <Button
              size="sm"
              variant="ghost"
              key={key}
              aria-pressed={mode === key}
              onClick={() => {
                setMode(key);
                setTarget(null);
              }}
            >
              {label}
              {key === 'changed' && dirty > 0 && <span aria-hidden="true">{dirty}</span>}
            </Button>
          ))}
        </div>
      </div>
      <div className="perm-browser">
        {nav}
        <div className="perm-rows">
          {shown === 0 ? (
            <EmptyState
              title={
                mode === 'changed' && !dirty
                  ? t('management.permissions.emptyDraft')
                  : t('management.permissions.noFilter')
              }
              body={t('management.permissions.noMatches')}
              action={
                <Button onClick={() => resetView()}>
                  {t('management.permissions.clearFilter')}
                </Button>
              }
            />
          ) : null}
          {sections.map(({ group, visible, showScope }) => (
            <GrantGroup
              {...actions}
              key={group.id}
              group={group}
              visible={visible}
              showScope={showScope}
              expanded={!!term || mode === 'changed'}
            />
          ))}
          {limits.length > 0 && (
            <PermissionLimits {...actions} visible={limits} onEditing={setEditingLimit} />
          )}
        </div>
      </div>
      {saveGuard ? (
        <div className="perm-status" tabIndex={-1} ref={feedback}>
          {mutation.superseded ? (
            <Note tone="warn">{t('management.permissions.newer')}</Note>
          ) : mutation.error && outcome.kind === 'idle' ? (
            <ErrorState error={mutation.error} />
          ) : null}
          <OutcomeNote outcome={outcome} busy={checking} body={body} />
          {retryable ? (
            <div className="nb-actions">
              <Button disabled={checking} onClick={() => setConfirm('retry')}>
                {t('management.permissions.reviewRetry')}
              </Button>
            </div>
          ) : null}
          {problem}
        </div>
      ) : null}
      <SaveBar
        dirtyCount={dirty}
        busy={locked}
        saveDisabled={!payload || conflicts.size > 0}
        scope={
          invalid.length ? (
            <Button size="sm" variant="link" onClick={() => locate(invalid[0])}>
              {t('management.permissions.findError', { count: invalid.length })}
            </Button>
          ) : dirty > visibleChanges ? (
            <Button variant="link" size="sm" onClick={() => resetView('all', 'changed')}>
              {t('management.permissions.remaining', { count: dirty - visibleChanges })}
            </Button>
          ) : undefined
        }
        saveLabel={t('management.permissions.save')}
        discardLabel={t('management.permissions.discard')}
        dirtyLabel={(count) => t('management.permissions.dirty', { count })}
        onDiscard={() => {
          edit(draftFor(policy));
          resetView();
          mutation.reset();
        }}
        onSave={() => setConfirm('save')}
      />
      <ConfirmDialog
        open={confirm !== null}
        title={t('management.permissions.beforeAfter')}
        description={
          <UserActionDescription user={{ id: userId, username: name }}>
            {t('management.permissions.confirmFor', { count: dirty })}
            {retrying ? <Note tone="warn">{t('management.permissions.retryHelp')}</Note> : null}
          </UserActionDescription>
        }
        confirmLabel={t(
          retrying ? 'management.permissions.retrySave' : 'management.permissions.save',
        )}
        confirmDisabled={
          !payload || !dirty || !!conflicts.size || checking || (retrying ? !retryable : locked)
        }
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          if (!payload || !dirty || conflicts.size || checking) return;
          if (retrying) {
            if (retryable) void mutation.retry();
          } else if (!locked) mutation.submit(payload);
        }}
      >
        <div className="perm-review">
          {permissionGroups.map((group) => {
            const keys: SettingKey[] = [...group.keys];
            if (group.id === 'donations') keys.unshift('donation_scope');
            const items = keys.filter((key) => changed.has(key));
            return items.length ? (
              <section key={group.id}>
                <h3>{copy.groups[group.id].title}</h3>
                <ul>{items.map(review)}</ul>
              </section>
            ) : null;
          })}
          {stewardLimitKeys.some((key) => changed.has(key)) && (
            <section>
              <h3>{t('management.permissions.limitsTitle')}</h3>
              <ul>{stewardLimitKeys.filter((key) => changed.has(key)).map(review)}</ul>
            </section>
          )}
        </div>
      </ConfirmDialog>
    </div>
  );
}
