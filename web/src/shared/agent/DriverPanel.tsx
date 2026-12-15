import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button, DataTable, Panel, PanelBody, PanelHead } from '@shared/components/ui';
import { isTemporaryReadError } from '@shared/query/http';
import { LoadingState } from '@shared/components/States';
import { agentRoot } from './api';
import { AgentError } from './AgentParts';
import { DriverBindings } from './DriverBindings';
import { DriverProfileEditor } from './DriverProfileEditor';
import { getDrivers, newProfile, type DriverConfiguration, type DriverProfile } from './driversApi';

export function DriverPanel({ account, active }: { account: string; active: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const queryKey = [...agentRoot('admin', account), 'drivers'];
  const config = useQuery({
    queryKey,
    queryFn: ({ signal }) => getDrivers(signal),
    enabled: active,
    retry: false,
  });
  // Saving a new profile assigns its ID without replacing the editor that
  // is about to fetch models. The next Add action opens a separate draft.
  const [selected, setSelected] = useState<{ instance: number; profile: DriverProfile } | null>(
    null,
  );
  const data = !config.error || isTemporaryReadError(config.error) ? config.data : undefined;
  if (selected && config.error && !data) setSelected(null);
  const open = (profile: DriverProfile) =>
    setSelected((old) =>
      old?.profile.id === profile.id ? old : { instance: (old?.instance ?? 0) + 1, profile },
    );
  const update = (value: DriverConfiguration) => client.setQueryData(queryKey, value);
  const remember = (profile: DriverProfile) => {
    setSelected((old) => (old ? { ...old, profile } : null));
    if (!profile.id) return;
    client.setQueryData<DriverConfiguration>(queryKey, (existing) => {
      if (!existing) return existing;
      const profiles = existing.profiles;
      return {
        ...existing,
        profiles: profiles.some((item) => item.id === profile.id)
          ? profiles.map((item) => (item.id === profile.id ? profile : item))
          : [...profiles, profile],
      };
    });
  };
  return (
    <div className="nb-stack">
      <Panel aria-label={t('common.agent.drivers.sources')}>
        <PanelHead
          title={t('common.agent.drivers.sources')}
          description={t('common.agent.drivers.sourcesHelp')}
          actions={
            <Button
              type="button"
              disabled={!data || !!config.error}
              onClick={() => open(newProfile())}
            >
              {t('common.agent.drivers.addSource')}
            </Button>
          }
        />
        <PanelBody>
          <div className="nb-stack">
            {config.isPending && <LoadingState />}
            {config.error && (
              <AgentError error={config.error} onRetry={() => void config.refetch()} />
            )}
            {data && (
              <fieldset disabled={!!config.error} className="nb-stack">
                <DataTable
                  caption={t('common.agent.drivers.sources')}
                  rows={data.profiles.filter((profile) => profile.id !== '0')}
                  rowKey={(profile) => profile.id}
                  columns={[
                    {
                      key: 'name',
                      header: t('common.agent.drivers.name'),
                      cell: 'title',
                      render: (profile) => (
                        <span>
                          <span className="nb-small nb-muted">#{profile.id}</span>
                          {' · '}
                          <strong>{profile.name}</strong>
                        </span>
                      ),
                    },
                    {
                      key: 'provider',
                      header: t('common.agent.drivers.provider'),
                      cell: 'meta',
                      render: (profile) =>
                        profile.settings.provider === 'codex'
                          ? 'Codex'
                          : profile.settings.provider === 'chatgpt'
                            ? 'ChatGPT'
                            : profile.settings.provider === 'responses'
                              ? 'Responses API'
                              : 'Chat Completions API',
                    },
                    {
                      key: 'model',
                      header: t('common.connections.model'),
                      cell: 'meta',
                      render: (profile) => profile.settings.model || '—',
                    },
                    {
                      key: 'actions',
                      header: t('common.agent.actions'),
                      cell: 'action',
                      render: (profile) => (
                        <Button type="button" size="sm" onClick={() => open(profile)}>
                          {t('common.edit')}
                        </Button>
                      ),
                    },
                  ]}
                />
                {selected ? (
                  <DriverProfileEditor
                    key={selected.instance}
                    initial={selected.profile}
                    config={data}
                    stale={!!config.error}
                    onProfile={remember}
                    account={account}
                    onConfiguration={update}
                    onSelect={open}
                    onClose={() => setSelected(null)}
                  />
                ) : null}
              </fieldset>
            )}
          </div>
        </PanelBody>
      </Panel>
      {data ? (
        <Panel aria-label={t('common.agent.drivers.bindings')}>
          <PanelHead
            title={t('common.agent.drivers.bindings')}
            description={t('common.agent.drivers.bindingsHelp')}
          />
          <PanelBody>
            <fieldset disabled={!!config.error}>
              <DriverBindings config={data} account={account} onConfiguration={update} />
            </fieldset>
          </PanelBody>
        </Panel>
      ) : null}
    </div>
  );
}
