import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from './ConfirmDialog';
import { Button, Field, Note, OutcomeNote, SaveBar, type OutcomePresentation } from './ui';
import { EmptyState, ErrorState, LoadingState } from './States';
import { managementRoot, type ManagementRole } from '@shared/operations/managedUsers';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { useRetainedQueryData } from '@shared/query/useRetainedQueryData';
import {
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
type Props = {
  onDirtyChange?: (dirty: boolean) => void;
  role: ManagementRole;
  account: string;
  userId: string;
  userName?: string;
};
export function StewardPermissionEditor({ role, account, userId, userName, onDirtyChange }: Props) {
  const key = [...managementRoot(role), 'steward-permissions', account, userId];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getStewardPermissions(role, userId, signal),
    staleTime: Infinity,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const policy = useRetainedQueryData(query, key);
  const refresh = async () => {
    const result = await query.refetch();
    if (result.error) throw result.error;
  };
  if (query.isPending) return <LoadingState />;
  if (!policy) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return (
    <>
      {query.error && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      <PermissionForm
        key={JSON.stringify(key)}
        role={role}
        userId={userId}
        name={userName ?? userId}
        onDirtyChange={onDirtyChange}
        policy={policy}
        refresh={refresh}
      />
    </>
  );
}

function PermissionForm({
  role,
  userId,
  name,
  policy,
  refresh,
  onDirtyChange,
}: Pick<Props, 'role' | 'userId' | 'onDirtyChange'> & {
  name: string;
  policy: StewardPermissions;
  refresh: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const copy = permissionPresentationCopy(t);
  const [draft, setDraft] = useState(() => draftFor(policy));
  const [prior, setPrior] = useState(policy);
  const [conflicts, setConflicts] = useState(new Set<ConflictKey>());
  const [undo, setUndo] = useState<{ draft: PermissionDraft; label: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [saved, setSaved] = useState(false);
  const [updated, setUpdated] = useState(false);
  const [filter, setFilter] = useState('');
  const [category, setCategory] = useState('all');
  const [mode, setMode] = useState<'all' | 'enabled' | 'changed'>('all');
  const [target, setTarget] = useState<SettingKey | null>(null);
  const presetPanel = useRef<HTMLDetailsElement>(null);
  const changes = compareDraft(draft, policy);
  const { changed, invalid, payload } = changes;
  const dirty = changed.size;
  const mutation = useRetainedOperation(
    (next: StewardPermissions, key, context) =>
      saveStewardPermissions(role, userId, next, key, context.signal),
    async (_next, error) => {
      if (!error) {
        await refresh();
        setSaved(true);
        setUpdated(false);
      }
    },
    managementRoot(role),
  );
  if (prior.revision !== policy.revision) {
    const merged = rebaseDraft(draft, prior, policy, conflicts);
    setPrior(policy);
    setDraft(merged.draft);
    setConflicts(merged.conflicts);
    setConfirm(false);
    setUndo(null);
    setUpdated(compareDraft(merged.draft, policy).changed.size > 0);
  }
  useEffect(() => {
    onDirtyChange?.(dirty > 0);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!target) return;
    const row = document.getElementById('grant-' + target);
    row?.scrollIntoView?.({ block: 'center' });
    row?.querySelector<HTMLElement>('input:not(:disabled)')?.focus({ preventScroll: true });
  }, [target]);
  const locked =
    mutation.isPending || ['unknown', 'conflict', 'refresh-failed'].includes(mutation.outcome);
  const recheck = () => {
    if (mutation.outcome === 'unknown' && mutation.variables) mutation.mutate(mutation.variables);
    else if (mutation.outcome === 'refresh-failed') void mutation.refresh();
    else
      void refresh()
        .then(() => mutation.reset())
        .catch(() => undefined);
  };
  const outcome: OutcomePresentation =
    mutation.outcome === 'unknown'
      ? { kind: 'unknown', recheck }
      : mutation.outcome === 'conflict'
        ? { kind: 'conflict', reload: recheck }
        : mutation.outcome === 'refresh-failed'
          ? { kind: 'savedRefreshFailed', recheck }
          : { kind: 'idle' };
  const edit = (next: PermissionDraft) => {
    setSaved(false);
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
    setTarget(key);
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
      matchKey(key, !!draft.inputs[key] && Number(draft.inputs[key]) > 0) &&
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
  const countChanges = (keys: SettingKey[]) => {
    const n = keys.filter((key) => changed.has(key)).length;
    return n > 0 ? (
      <span
        className="perm-count"
        aria-label={t('management.permissions.changedHint', { count: n })}
      >
        {n}
      </span>
    ) : null;
  };
  const nav = (
    <nav className="permission-categories" aria-label={t('management.permissions.categories')}>
      <button
        type="button"
        aria-pressed={category === 'all'}
        onClick={() => resetView('all', mode)}
      >
        <span>{t('management.permissions.allCategories')}</span>
        {countChanges([...changed])}
      </button>
      {groups.map(({ group, visible, showScope }) => {
        const count = group.keys.filter((key) => draft.permissions[key]).length;
        const keys: SettingKey[] = [...group.keys];
        if (group.id === 'donations') keys.push('donation_scope');
        return (
          <button
            key={group.id}
            type="button"
            aria-pressed={category === group.id}
            onClick={() => {
              setCategory(group.id);
              setTarget(null);
            }}
          >
            <span>{copy.groups[group.id].title}</span>
            {countChanges(keys)}
            <small>
              {term || mode !== 'all'
                ? visible.length + Number(showScope)
                : count + '/' + group.keys.length}
            </small>
          </button>
        );
      })}
      <button
        type="button"
        aria-label={t('management.permissions.limitsTitle')}
        aria-pressed={category === 'limits'}
        onClick={() => {
          setTarget(null);
          setCategory('limits');
        }}
      >
        <span>{t('management.permissions.limitsTitle')}</span>
        {countChanges(stewardLimitKeys)}
        {(term || mode !== 'all') && <small>{visibleLimits.length}</small>}
      </button>
    </nav>
  );
  const saveGuard = outcome.kind !== 'idle' || mutation.error || conflicts.size;
  const review = (key: SettingKey) => {
    const [label, before, after] = values(key);
    return (
      <li key={key}>
        <strong>{label}</strong>
        <span>
          {before} <b>→</b> {after}
        </span>
        <Button
          variant="link"
          disabled={locked}
          size="sm"
          aria-label={t('management.permissions.restoreItem', { name: label })}
          onClick={() => {
            restore(key);
            if (dirty === 1) setConfirm(false);
          }}
        >
          {t('management.permissions.restore')}
        </Button>
      </li>
    );
  };
  return (
    <div className="perm-editor">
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
      {saved && <OutcomeNote outcome={{ kind: 'saved' }} />}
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
              onClick={() => resetView('all', key)}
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
          {limits.length > 0 && <PermissionLimits {...actions} visible={limits} />}
        </div>
      </div>
      {saveGuard ? (
        <div className="perm-status">
          {mutation.error && outcome.kind === 'idle' ? <ErrorState error={mutation.error} /> : null}
          <OutcomeNote outcome={outcome} busy={mutation.isPending} />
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
        onSave={() => setConfirm(true)}
      />
      <ConfirmDialog
        open={confirm}
        title={t('management.permissions.beforeAfter')}
        description={t('management.permissions.confirmFor', { name, count: dirty })}
        confirmLabel={t('management.permissions.save')}
        confirmDisabled={!payload || !dirty || !!conflicts.size || locked}
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          if (payload && dirty && !conflicts.size && !locked)
            void mutation.mutateAsync(payload).catch(() => undefined);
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
