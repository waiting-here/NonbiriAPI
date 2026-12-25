import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { keepsSettingsEditor } from './settingsNavigation';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Field,
  Fields,
  FormActions,
  Fold,
  Note,
  WrappingSelect,
} from '@shared/components/ui';
import { EditVersions } from '@shared/components/EditVersions';
import { usePageBindings } from '@shared/operations/usePagePager';
import type { PageSize } from '@shared/operations/pageNumbers';
import { useOperation } from '@shared/operations/useOperation';
import { agentRoot } from './api';
import { OperatorPicker } from './OperatorPicker';
import { useRetainedEditors } from './useRetainedEditors';
import { AgentError } from './AgentParts';
import {
  effectiveBinding,
  driverLabel,
  saveBinding,
  type BindingUpdate,
  type DriverBinding,
  type DriverConfiguration,
  type DriverScope,
} from './driversApi';
import type { ReloadDrivers } from './DriverPanel';

const bindingVersion = (value?: DriverBinding) => value && value.revision + '/' + value.driver_id;

export function BindingEditor({
  config,
  scope,
  actor = '0',
  label,
  account,
  reload,
  onRetain,
}: {
  config: DriverConfiguration;
  scope: DriverScope;
  actor?: string;
  label: string;
  account: string;
  reload: ReloadDrivers;
  onRetain?: (id: string, keep: boolean) => void;
}) {
  const { t } = useTranslation();
  const saved = config.bindings.find(
    (binding) => binding.scope === scope && binding.actor_id === actor,
  );
  const [base, setBase] = useState<DriverBinding | undefined>(saved);
  const [value, setValue] = useState(saved?.driver_id ?? '');
  const [current, setCurrent] = useState<{ binding?: DriverBinding } | null>(null);
  const version = bindingVersion(saved);
  const [observed, setObserved] = useState(version);
  if (observed !== version) {
    setObserved(version);
    if (!current && value === (base?.driver_id ?? '')) {
      setBase(saved);
      setValue(saved?.driver_id ?? '');
      setCurrent(null);
    } else if (current || bindingVersion(base) !== version) setCurrent({ binding: saved });
  }
  const effective = effectiveBinding(config, scope, actor);
  const inherit = t(
    scope === 'default' ? 'common.agent.drivers.useDefaultDriver' : 'common.agent.drivers.inherit',
  );
  const options = config.profiles.filter(
    (profile) =>
      profile.settings.provider !== 'codex' ||
      scope === 'admin_chat' ||
      (scope === 'steward_chat' && actor !== '0'),
  );
  const missing = value !== '' && !options.some((profile) => profile.id === value);
  const summary = (id?: string) => {
    if (!id) return inherit;
    if (id === '0') return t('common.agent.drivers.defaultDriver');
    const profile = config.profiles.find((item) => item.id === id);
    return profile ? driverLabel(profile) : '#' + id;
  };
  const effectiveSource =
    effective.scope === 'legacy'
      ? t('common.agent.drivers.unassigned')
      : t('common.agent.drivers.effective', {
          name: summary(effective.driver_id),
          source:
            effective.actor_id !== '0'
              ? t('common.agent.drivers.individualOrigin')
              : t(`common.agent.drivers.scopes.${effective.scope}`),
        });
  const operation = useOperation<BindingUpdate, never, DriverBinding>({
    authorityRoot: agentRoot('admin', account),
    execute: async (input, _secret, _key, context) => {
      const result = await saveBinding(input, context.signal);
      context.commit(() => {
        setBase(result.revision === '0' ? undefined : result);
        setCurrent(null);
      });
      return result;
    },
    reconcile: async (input, failure, context) => {
      const latest = await reload(context);
      const binding = latest.bindings.find(
        (item) => item.scope === input.scope && item.actor_id === input.actor_id,
      );
      if (failure) context.commit(() => setCurrent({ binding }));
    },
  });
  const unresolved = operation.outcome === 'unknown' || operation.outcome === 'conflict';
  const busy = operation.isPending || operation.isChecking;
  const dirty = value !== (base?.driver_id ?? '');
  const keep = dirty || busy || unresolved || Boolean(current || operation.refreshError);
  useEffect(() => onRetain?.(actor, keep), [actor, keep, onRetain]);
  const canSave = !busy && !missing && !current && !unresolved && !operation.refreshError && dirty;
  return (
    <form
      className="nb-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSave) return;
        void operation
          .run({
            scope,
            actor_id: actor,
            driver_id: value || null,
            expected_revision: base?.revision ?? '0',
            ...(base ? { expected_driver_id: base.driver_id } : {}),
          })
          .catch(() => undefined);
      }}
    >
      <DraftLeaveGuard
        dirty={dirty || busy || unresolved || !!current}
        allowNavigation={keepsSettingsEditor}
      />
      <Fields>
        <Field
          label={label}
          help={effectiveSource}
          error={missing ? t('common.agent.drivers.chooseAnother') : undefined}
        >
          {(props) => (
            <WrappingSelect
              {...props}
              value={value}
              disabled={busy}
              onChange={(event) => setValue(event.target.value)}
              options={[
                { value: '', label: inherit },
                ...(missing
                  ? [
                      {
                        value,
                        label: t('common.agent.drivers.unavailable', { id: value }),
                        disabled: true,
                      },
                    ]
                  : []),
                ...options.map((profile) => ({
                  value: profile.id,
                  label:
                    profile.id === '0'
                      ? t('common.agent.drivers.defaultDriver')
                      : driverLabel(profile),
                })),
              ]}
            />
          )}
        </Field>
      </Fields>
      <FormActions>
        <Button type="submit" variant="primary" size="sm" disabled={!canSave}>
          {t('common.save')}
        </Button>
        {unresolved && !operation.refreshError ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => void operation.check()}>
            {t('common.agent.drivers.checkStatus')}
          </Button>
        ) : null}
      </FormActions>
      {operation.error && !current ? <AgentError error={operation.error} /> : null}
      {operation.refreshError ? (
        <AgentError
          error={operation.refreshError}
          retryLabel={t(
            unresolved ? 'common.agent.drivers.checkStatus' : 'common.agent.drivers.reloadList',
          )}
          onRetry={() => void (unresolved ? operation.check() : operation.refresh())}
        />
      ) : null}
      {current ? (
        <Note tone="warn">
          <div className="nb-stack agent-revision">
            <p>{t('common.agent.drivers.compareBinding')}</p>
            <EditVersions
              values={[
                summary(base?.driver_id),
                summary(current.binding?.driver_id),
                summary(value),
              ]}
            />
            <div className="nb-actions">
              <Button
                type="button"
                size="sm"
                disabled={busy || missing}
                onClick={() => {
                  setBase(current.binding);
                  setCurrent(null);
                  operation.reset();
                }}
              >
                {t('common.keyLimits.keepMine')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setBase(current.binding);
                  setValue(current.binding?.driver_id ?? '');
                  setCurrent(null);
                  operation.reset();
                }}
              >
                {t('common.keyLimits.useSaved')}
              </Button>
            </div>
          </div>
        </Note>
      ) : null}
      {operation.isSuccess && !dirty && !current ? (
        <Note tone="ok">{t('common.outcome.saved')}</Note>
      ) : null}
    </form>
  );
}

export function DriverBindings({
  config,
  account,
  reload,
}: {
  config: DriverConfiguration;
  account: string;
  reload: ReloadDrivers;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState('1');
  const [size, setSize] = useState<PageSize>(10);
  const [expanded, setExpanded] = useState(false);
  const [owner, setOwner] = useState('');
  const { editors, retainEditor } = useRetainedEditors(owner);
  const editor = useRef<HTMLDivElement>(null);
  const focusAfterShortcut = useRef('');
  useLayoutEffect(() => {
    if (!owner || focusAfterShortcut.current !== owner) return;
    focusAfterShortcut.current = '';
    const target = editor.current;
    (target?.querySelector<HTMLSelectElement>('select:enabled') ?? target)?.focus();
  }, [owner]);
  const reset = () => setPage('1');
  const pager = usePageBindings({
    page,
    pageSize: size,
    setPage,
    reset,
    setPageSize: (next) => {
      setSize(next);
      reset();
    },
  });
  const existing = config.bindings
    .filter((binding) => binding.scope === 'steward_chat' && binding.actor_id !== '0')
    .map((binding) => binding.actor_id);
  const otherDrafts = editors.filter((id) => id !== owner);
  return (
    <div className="nb-stack">
      <p className="nb-small nb-muted">{t('common.agent.drivers.bindingHelp')}</p>
      {(['default', 'auto_review', 'admin_chat', 'steward_chat'] as const).map((scope) => (
        <BindingEditor
          key={scope}
          config={config}
          scope={scope}
          label={t(`common.agent.drivers.scopes.${scope}`)}
          account={account}
          reload={reload}
        />
      ))}
      <Fold
        title={t('common.agent.drivers.individual')}
        open={expanded}
        onOpenChange={setExpanded}
        lazy
      >
        <OperatorPicker
          pager={pager}
          account={account}
          active={expanded}
          scope="stewards"
          owner={owner}
          onSelect={setOwner}
        >
          {(label, select) => (
            <>
              {[
                { title: t('common.agent.drivers.resumeOverrides'), ids: otherDrafts },
                {
                  title: t('common.agent.drivers.existingOverrides'),
                  ids: existing.filter((id) => !editors.includes(id)),
                },
              ].map(({ title, ids }) =>
                ids.length ? (
                  <div className="nb-actions" role="group" aria-label={title} key={title}>
                    <span className="nb-small nb-muted">{title}</span>
                    {ids.map((id) => (
                      <Button
                        type="button"
                        size="sm"
                        key={id}
                        onClick={() => {
                          focusAfterShortcut.current = id;
                          select(id);
                        }}
                      >
                        {label(id)}
                      </Button>
                    ))}
                  </div>
                ) : null,
              )}
              {editors.map((id) => (
                <div
                  key={id}
                  ref={id === owner ? editor : undefined}
                  hidden={id !== owner}
                  tabIndex={-1}
                >
                  <BindingEditor
                    config={config}
                    scope="steward_chat"
                    actor={id}
                    label={t('common.agent.drivers.forSteward', { name: label(id) })}
                    account={account}
                    reload={reload}
                    onRetain={retainEditor}
                  />
                </div>
              ))}
            </>
          )}
        </OperatorPicker>
      </Fold>
    </div>
  );
}
