import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button, Field, Fields, FilterBar, FormActions, Fold, Note } from '@shared/components/ui';
import { EditVersions } from '@shared/components/EditVersions';
import { LoadingState } from '@shared/components/States';
import { PagePagination } from '@shared/operations/PagePagination';
import type { PageSize } from '@shared/operations/pageNumbers';
import { useOperation } from '@shared/operations/useOperation';
import { agentRoot, getMemoryOwners, pageMetadata, type MemoryOwner } from './api';
import { AgentError } from './AgentParts';
import {
  effectiveBinding,
  driverLabel,
  getDrivers,
  saveBinding,
  type BindingUpdate,
  type DriverBinding,
  type DriverConfiguration,
  type DriverScope,
} from './driversApi';

const bindingVersion = (value?: DriverBinding) => value && value.revision + '/' + value.driver_id;

const stewardLabel = (id: string, name?: string) =>
  name && name !== id ? '#' + id + ' · ' + name : '#' + id;

export function BindingEditor({
  config,
  scope,
  actor = '0',
  label,
  account,
  onConfiguration,
}: {
  config: DriverConfiguration;
  scope: DriverScope;
  actor?: string;
  label: string;
  account: string;
  onConfiguration: (value: DriverConfiguration) => void;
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
      const latest = await getDrivers(context.signal);
      const binding = latest.bindings.find(
        (item) => item.scope === input.scope && item.actor_id === input.actor_id,
      );
      context.commit(() => {
        onConfiguration(latest);
        if (failure) setCurrent({ binding });
      });
    },
  });
  const unresolved = operation.outcome === 'unknown' || operation.outcome === 'conflict';
  const busy = operation.isPending || operation.isChecking;
  const dirty = value !== (base?.driver_id ?? '');
  const canSave = !busy && !missing && !current && !unresolved && dirty;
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
      <Fields>
        <Field
          label={label}
          help={effectiveSource}
          error={missing ? t('common.agent.drivers.chooseAnother') : undefined}
        >
          {(props) => (
            <select
              {...props}
              value={value}
              disabled={busy}
              onChange={(event) => setValue(event.target.value)}
            >
              <option value="">{inherit}</option>
              {missing && (
                <option value={value} disabled>
                  {t('common.agent.drivers.unavailable', { id: value })}
                </option>
              )}
              {options.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.id === '0'
                    ? t('common.agent.drivers.defaultDriver')
                    : driverLabel(profile)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </Fields>
      <FormActions>
        <Button type="submit" variant="primary" size="sm" disabled={!canSave}>
          {t('common.save')}
        </Button>
        {unresolved ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => void operation.check()}>
            {t('common.agent.drivers.checkStatus')}
          </Button>
        ) : null}
      </FormActions>
      {operation.error && !current ? <AgentError error={operation.error} /> : null}
      {operation.refreshError ? (
        <AgentError error={operation.refreshError} onRetry={() => void operation.check()} />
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
  onConfiguration,
}: {
  config: DriverConfiguration;
  account: string;
  onConfiguration: (value: DriverConfiguration) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [page, setPage] = useState('1');
  const [size, setSize] = useState<PageSize>(10);
  const [expanded, setExpanded] = useState(false);
  const [owner, setOwner] = useState<MemoryOwner | null>(null);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const users = useQuery({
    queryKey: [...agentRoot('admin', account), 'driver-stewards', query, page, size],
    queryFn: ({ signal }) => getMemoryOwners(query, page, size, signal),
    enabled: expanded,
    retry: false,
  });
  const select = (id: string) => {
    const item = users.data?.items.find((user) => user.id === id);
    if (item) {
      setOwner(item);
      setLabels((previous) => ({ ...previous, [id]: item.label }));
    } else setOwner(id ? { id, label: labels[id] ?? '', role: '' } : null);
  };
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
          onConfiguration={onConfiguration}
        />
      ))}
      <Fold
        title={t('common.agent.drivers.individual')}
        open={expanded}
        onOpenChange={setExpanded}
        lazy
      >
        <div className="nb-stack">
          <FilterBar
            query={users}
            activeCount={query ? 1 : 0}
            onSubmit={() => setPage('1')}
            onReset={() => {
              setQuery('');
              setPage('1');
            }}
            search={
              <Field label={t('common.agent.drivers.stewardSearch')}>
                {(props) => (
                  <input
                    {...props}
                    type="search"
                    placeholder={t('common.agent.drivers.stewardSearch')}
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setPage('1');
                    }}
                  />
                )}
              </Field>
            }
          />
          <Fields>
            <Field label={t('common.agent.drivers.steward')}>
              {(props) => (
                <select
                  {...props}
                  value={owner?.id ?? ''}
                  onChange={(event) => select(event.target.value)}
                >
                  <option value="">{t('common.agent.drivers.chooseSteward')}</option>
                  {owner &&
                  !users.data?.items.some(
                    (user) => user.id === owner.id && ['level5', 'level6'].includes(user.role),
                  ) ? (
                    <option value={owner.id}>{stewardLabel(owner.id, owner.label)}</option>
                  ) : null}
                  {users.data?.items
                    .filter((user) => ['level5', 'level6'].includes(user.role))
                    .map((user) => (
                      <option key={user.id} value={user.id}>
                        {stewardLabel(user.id, user.label)}
                      </option>
                    ))}
                </select>
              )}
            </Field>
          </Fields>
          {users.error ? (
            <AgentError error={users.error} onRetry={() => void users.refetch()} />
          ) : users.data ? (
            <PagePagination
              metadata={pageMetadata(users.data)}
              requestedPage={page}
              onPageChange={setPage}
              onPageSizeChange={(value) => {
                setSize(value);
                setPage('1');
              }}
              busy={users.isFetching}
            />
          ) : (
            <LoadingState />
          )}
          {config.bindings.some((binding) => binding.actor_id !== '0') ? (
            <div className="nb-actions" aria-label={t('common.agent.drivers.existingOverrides')}>
              {config.bindings
                .filter((binding) => binding.scope === 'steward_chat' && binding.actor_id !== '0')
                .map((binding) => (
                  <Button
                    type="button"
                    size="sm"
                    key={binding.actor_id}
                    onClick={() => select(binding.actor_id)}
                  >
                    {stewardLabel(
                      binding.actor_id,
                      users.data?.items.find((item) => item.id === binding.actor_id)?.label ??
                        labels[binding.actor_id],
                    )}
                  </Button>
                ))}
            </div>
          ) : null}
          {owner ? (
            <BindingEditor
              key={owner.id}
              config={config}
              scope="steward_chat"
              actor={owner.id}
              label={t('common.agent.drivers.forSteward', {
                name: stewardLabel(owner.id, owner.label),
              })}
              account={account}
              onConfiguration={onConfiguration}
            />
          ) : null}
        </div>
      </Fold>
    </div>
  );
}
