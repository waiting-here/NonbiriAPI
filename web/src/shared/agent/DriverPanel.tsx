import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { focusPanelStart } from '@shared/components/overlayBehavior';
import type { OperationContext } from '@shared/operations/useRetainedOperation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button, DataTable, Note, Panel, PanelBody, PanelHead } from '@shared/components/ui';
import { isTemporaryReadError } from '@shared/query/http';
import { LoadingState } from '@shared/components/States';
import { agentRoot } from './api';
import { AgentError } from './AgentParts';
import { DriverBindings } from './DriverBindings';
import { DriverProfileEditor, type SourcePhase } from './DriverProfileEditor';
import {
  driverLabel,
  getDrivers,
  newProfile,
  type DriverConfiguration,
  type DriverProfile,
} from './driversApi';

export type ReloadDrivers = (context: OperationContext) => Promise<DriverConfiguration>;

// Profiles, bindings and background refetches all replace the same snapshot.
// A later read starts after its own write, so an older response must not
// restore the previous list. Keep each write's cancellation and error handling.
function useDriverReader() {
  const latest = useRef<Promise<DriverConfiguration> | null>(null);
  return async (signal: AbortSignal) => {
    let request = getDrivers(signal);
    latest.current = request;
    for (;;) {
      try {
        const snapshot = await request;
        if (request === latest.current) return snapshot;
      } catch (error) {
        if (signal.aborted || request === latest.current || !isTemporaryReadError(error))
          throw error;
      }
      request = latest.current;
    }
  };
}

export function DriverPanel({ account, active }: { account: string; active: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const queryKey = [...agentRoot('admin', account), 'drivers'];
  const read = useDriverReader();
  const config = useQuery({
    queryKey,
    queryFn: ({ signal }) => read(signal),
    enabled: active,
    retry: false,
  });
  // Saving a new profile assigns its ID without replacing the editor that
  // is about to fetch models. The next Add action opens a separate draft.
  const [selected, setSelected] = useState<{ instance: number; profile: DriverProfile } | null>(
    null,
  );
  const [removed, setRemoved] = useState('');
  const data = !config.error || isTemporaryReadError(config.error) ? config.data : undefined;
  const [phase, setPhase] = useState<SourcePhase>('ready');
  const reportEditor = useCallback((state: SourcePhase, base: DriverProfile) => {
    setPhase(state);
    // A re-read can rename the source without a local save.
    setSelected((old) => (old && old.profile !== base ? { ...old, profile: base } : old));
  }, []);
  const [destination, setDestination] = useState<{
    id: string | null;
    trigger?: HTMLButtonElement;
  } | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const openedFrom = useRef<HTMLButtonElement>(null);
  const focusTarget = useRef<HTMLElement>(null);
  const moveFocus = useRef(false);
  const attachEditor = useCallback((node: HTMLFormElement | null) => {
    focusTarget.current = node ?? openedFrom.current;
  }, []);
  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    if (!focusPanelStart(focusTarget)) focusPanelStart(addButton);
  }, [selected?.instance]);

  if (selected && config.error && !data) {
    setSelected(null);
    setDestination(null);
    setPhase('ready');
  }
  const replace = (profile: DriverProfile | null, trigger?: HTMLButtonElement) => {
    setRemoved('');
    setPhase('ready');
    moveFocus.current = !destination;
    if (profile) openedFrom.current = trigger ?? addButton.current;
    setSelected((old) => (profile ? { instance: (old?.instance ?? 0) + 1, profile } : null));
    setDestination(null);
  };
  const working = !!selected && phase === 'working';
  const open = (profile: DriverProfile | null, trigger?: HTMLButtonElement) => {
    if (working) return;
    if (selected && selected.profile.id === profile?.id) {
      focusPanelStart(focusTarget);
      return;
    }
    if (selected && phase !== 'ready') {
      setDestination({ id: profile?.id ?? null, trigger });
      return;
    }
    replace(profile, trigger);
  };
  // A background read may rename or remove the target while the dialog is open.
  const next =
    !destination || destination.id === null
      ? null
      : destination.id
        ? data?.profiles.find((item) => item.id === destination.id)
        : newProfile();
  const sourceName = (profile: DriverProfile) =>
    profile.id ? driverLabel(profile) : t('common.agent.drivers.addSource');
  const deleted = (profile: DriverProfile) => {
    openedFrom.current = addButton.current;
    replace(null);
    setRemoved(driverLabel(profile));
    client.setQueryData<DriverConfiguration>(
      queryKey,
      (previous) =>
        previous && {
          ...previous,
          profiles: previous.profiles.filter((item) => item.id !== profile.id),
        },
    );
    void config.refetch();
  };
  const reload: ReloadDrivers = async (context) => {
    const snapshot = await read(context.signal);
    context.commit(() => client.setQueryData(queryKey, snapshot));
    return snapshot;
  };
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
              ref={addButton}
              type="button"
              disabled={!data || !!config.error || working}
              onClick={(event) => open(newProfile(), event.currentTarget)}
            >
              {t('common.agent.drivers.addSource')}
            </Button>
          }
        />
        <PanelBody>
          <div className="nb-stack">
            {config.isPending && <LoadingState />}
            {removed && data ? (
              <Note tone="ok">{t('common.agent.drivers.sourceRemoved', { name: removed })}</Note>
            ) : null}
            {config.error && (
              <AgentError
                error={config.error}
                retryLabel={t('common.agent.drivers.reloadList')}
                onRetry={() => void config.refetch()}
              />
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
                        <Button
                          type="button"
                          size="sm"
                          disabled={working}
                          aria-description={driverLabel(profile)}
                          onClick={(event) => open(profile, event.currentTarget)}
                        >
                          {t('common.edit')}
                        </Button>
                      ),
                    },
                  ]}
                />
                {selected ? (
                  <DriverProfileEditor
                    key={selected.instance}
                    editorRef={attachEditor}
                    onPhase={reportEditor}
                    initial={selected.profile}
                    config={data}
                    stale={!!config.error}
                    onProfile={remember}
                    onDeleted={deleted}
                    account={account}
                    reload={reload}
                    onSelect={open}
                    onGone={() => replace(null)}
                    onDismiss={() => open(null)}
                  />
                ) : null}
              </fieldset>
            )}
          </div>
        </PanelBody>
      </Panel>
      {selected && destination && data ? (
        <ConfirmDialog
          open
          danger
          returnFocusRef={focusTarget}
          title={t(
            next === null ? 'common.agent.drivers.closeDraft' : 'common.agent.drivers.switchSource',
          )}
          description={
            <div className="agent-source-choice">
              <p>
                {t('common.agent.drivers.dropSourceDraft', { name: sourceName(selected.profile) })}
              </p>
              {phase === 'uncertain' && <p>{t('common.agent.drivers.uncheckedSource')}</p>}
              {next ? (
                <p>{t('common.agent.drivers.nextSource', { name: sourceName(next) })}</p>
              ) : next === undefined ? (
                <p>{t('common.agent.drivers.targetGone')}</p>
              ) : null}
            </div>
          }
          cancelLabel={t('common.agent.drivers.continueEditing')}
          confirmLabel={t(
            next === null
              ? 'common.agent.drivers.discardClose'
              : 'common.agent.drivers.discardSwitch',
          )}
          confirmDisabled={working || next === undefined || (!!config.error && next !== null)}
          onCancel={() => setDestination(null)}
          onConfirm={() => {
            if (next !== undefined) replace(next, destination.trigger);
          }}
        />
      ) : null}
      {data ? (
        <Panel aria-label={t('common.agent.drivers.bindings')}>
          <PanelHead
            title={t('common.agent.drivers.bindings')}
            description={t('common.agent.drivers.bindingsHelp')}
          />
          <PanelBody>
            <fieldset disabled={!!config.error}>
              <DriverBindings config={data} account={account} reload={reload} />
            </fieldset>
          </PanelBody>
        </Panel>
      ) : null}
    </div>
  );
}
