import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChoiceRow, Field, Note, Sheet, Tabs } from '@shared/components/ui';
import { PagePagination } from '@shared/operations/PagePagination';
import { usePagePager } from '@shared/operations/usePagePager';
import { useSearchError } from '@shared/operations/useSearchError';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import type { CatalogEntry, Endpoint, EndpointKey } from '../types';
import type { DiscoveryModel, DiscoverySource } from './types';
import { DirectoryBatch } from './DirectoryBatch';
import { PairListSettings } from './EntryScope';
import { useConnectionOperation } from './useConnectionOperation';
import { ConnectionOperationNotice } from './OperationNotice';
import { CoreErrorPanel, CoreLoading, CoreTime, DiscoveryStatus } from '../components';
import { useNumberedCatalog } from '../numberedQueries';
import { getCatalogSelection } from '../pageApi';
import { PairManualCatalog } from '../EndpointDetail';

export function ServiceModelSetup({
  accountId,
  entry,
  entryKey,
  autoRefresh = false,
  onAutoRefreshStarted,
  onLockChange,
  manualActive,
  manualRequest = 0,
  onManualChange,
}: {
  manualActive?: boolean;
  manualRequest?: number;
  onManualChange?: (active: boolean) => void;
  onLockChange?: (locked: boolean) => void;
  accountId: string;
  entry: Endpoint;
  entryKey: EndpointKey;
  source?: DiscoverySource;
  autoRefresh?: boolean;
  onAutoRefreshStarted?: () => void;
}) {
  const { t } = useTranslation();
  const [batchLocked, setBatchLocked] = useState(false);
  useEffect(() => {
    onLockChange?.(batchLocked);
    return () => onLockChange?.(false);
  }, [batchLocked, onLockChange]);
  // The endpoint owns its catalog in the URL. Setup forms have no such route.
  const [localManual, setLocalManual] = useState(autoRefresh && !entryKey.discovery_source_id);
  const view = (manualActive ?? localManual) ? 'manual' : 'automatic';
  const manualEditor = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<DiscoveryModel[]>([]);
  const [manageManual, setManageManual] = useState(true);
  const [listSettingsOpen, setListSettingsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const searchError = useSearchError(searchDraft.trim(), 512);
  const unapplied = searchDraft.trim() !== search || Boolean(searchError);
  const [selectionError, setSelectionError] = useState<Error>();
  const [selecting, setSelecting] = useState(false);
  const selectionRequest = useRef<AbortController | null>(null);
  useEffect(() => () => selectionRequest.current?.abort(), []);
  const scopeKey = `${accountId}:${entry.id}:${entryKey.id}`;
  const selectionPager = usePagePager({
    station: 'user',
    listType: 'service-key-models',
    scopeKey,
    resetKey: JSON.stringify([view, search]),
  });
  const manualPager = useUrlPagePager({
    station: 'user',
    listType: 'manual-catalog',
    scopeKey,
    pageParam: `manual_${entryKey.id}_page`,
    pageSizeParam: `manual_${entryKey.id}_page_size`,
  });
  const editingManual = view === 'manual' && manageManual;
  const [manualVisited, setManualVisited] = useState(editingManual);
  if (editingManual && !manualVisited) setManualVisited(true);
  // The editor owns unsaved text and any unresolved operation. Keep its
  // unfiltered page independent of the search or selection currently shown.
  const manualCatalog = useNumberedCatalog(
    accountId,
    entry.id,
    entryKey.id,
    'manual',
    { page: manualPager.page, pageSize: manualPager.pageSize },
    editingManual,
  );
  const choices = useNumberedCatalog(
    accountId,
    entry.id,
    entryKey.id,
    view,
    { page: selectionPager.page, pageSize: selectionPager.pageSize },
    !editingManual,
    search,
  );
  const catalog = editingManual ? manualCatalog : choices;
  const refresh = useConnectionOperation(accountId, () => undefined);
  const available =
    entry.enabled &&
    entryKey.enabled &&
    entryKey.credential_available !== false &&
    entryKey.suspension_state === 'none';
  const started = useRef(false);
  useEffect(() => {
    if (!autoRefresh || !entryKey.discovery_source_id || !available || started.current) return;
    // An effect replay aborts queued mutations. Only consume auto-refresh on a live mount.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      started.current = true;
      onAutoRefreshStarted?.();
      void refresh
        .run({ kind: 'refresh', endpointId: entry.id, keyId: entryKey.id })
        .catch(() => undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [
    autoRefresh,
    onAutoRefreshStarted,
    entry.id,
    available,
    entryKey.id,
    entryKey.discovery_source_id,
    refresh,
  ]);
  const models =
    view === 'automatic' ? catalog.data?.automatic_entries : catalog.data?.manual_entries;
  const locked =
    refresh.isPending || refresh.outcome === 'unknown' || refresh.outcome === 'refresh-failed';
  const evidence = catalog.data?.evidence;
  const showResult =
    !catalog.error &&
    ((!refresh.isPending && refresh.outcome !== 'unknown') || evidence?.state === 'checking');
  const keyLabel =
    (entryKey as EndpointKey & { credential_note?: string }).credential_note ||
    entryKey.note ||
    entryKey.display_head + '…' + entryKey.display_tail;
  const selectRows = (rows: CatalogEntry[]) => {
    setSelected((previous) => {
      const byName = new Map(previous.map((item) => [item.upstream_model_id, item]));
      for (const row of rows) {
        const known =
          row.native_services?.filter((service) => entryKey.native_services?.includes(service)) ??
          [];
        const available = known.length ? known : (entryKey.native_services ?? []);
        if (!byName.has(row.upstream_model_id))
          byName.set(row.upstream_model_id, {
            id: row.id + ':' + row.pair_revision,
            upstream_model_id: row.upstream_model_id,
            catalogEntry: {
              catalog_entry_id: row.id,
              expected_pair_revision: row.pair_revision,
              source: row.source_type,
            },
            provider: row.provider,
            native_services: available,
            needs_service_selection: !known.length && available.length !== 1,
            service_evidence: known.length ? 'provider' : 'unknown',
          });
      }
      return [...byName.values()];
    });
  };
  const selectionDisabled = batchLocked || selecting || catalog.isPlaceholderData || unapplied;
  const selectMatches = async () => {
    const snapshot = catalog.data;
    if (!snapshot?.selection_revision || selectionDisabled) return;
    const request = new AbortController();
    selectionRequest.current = request;
    setSelecting(true);
    setSelectionError(undefined);
    try {
      const rows = await getCatalogSelection(
        entry.id,
        entryKey.id,
        view,
        search,
        snapshot.pagination.total_items,
        snapshot.evidence.revision,
        snapshot.selection_revision,
        request.signal,
      );
      if (!request.signal.aborted) selectRows(rows);
    } catch (error) {
      if (!request.signal.aborted) {
        setSelectionError(error as Error);
        void catalog.refetch();
      }
    } finally {
      if (!request.signal.aborted) setSelecting(false);
    }
  };
  const changeScope = () => {
    selectionRequest.current?.abort();
    setSelecting(false);
    setSelectionError(undefined);
  };
  // Restoring a history entry changes the catalog without asking the
  // editor to take focus. An explicit menu command does both.
  const [lastTarget, setLastTarget] = useState({ view, manualRequest });
  if (view !== lastTarget.view || manualRequest !== lastTarget.manualRequest) {
    setLastTarget({ view, manualRequest });
    setSelecting(false);
    setSelectionError(undefined);
    setManageManual(true);
  }
  useLayoutEffect(() => {
    selectionRequest.current?.abort();
  }, [view, manualRequest]);
  const focusedRequest = useRef(0);
  useLayoutEffect(() => {
    if (view !== 'manual' || focusedRequest.current === manualRequest) return;
    // The menu returns focus to its trigger while closing. Wait until the
    // editor is visible, but don't follow a delayed key over another control.
    const frame = requestAnimationFrame(() => {
      focusedRequest.current = manualRequest;
      const editor = manualEditor.current;
      if (!editor || editor.hidden) return;
      const active = document.activeElement;
      if (
        active &&
        active !== document.body &&
        !editor.closest('.services-key-table')?.contains(active)
      )
        return;
      editor.focus({ preventScroll: true });
      editor.scrollIntoView?.({ block: 'start', behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, [view, manualRequest]);
  return (
    <div className="nb-stack service-key-models">
      <div className="nb-stack nb-stack--sm">
        <div className="service-key-models__head">
          <div className="nb-stack nb-stack--xs">
            <h3>{t('user.services.modelsForKey', { key: keyLabel })}</h3>
            <p className="nb-small nb-muted">
              {entry.note && entry.note !== entry.base_url ? <>{entry.note} · </> : null}
              <span className="mono">{entry.base_url}</span>
            </p>
          </div>
          <div className="nb-actions">
            {entry.connection_id ? (
              <button
                type="button"
                className="nb-btn nb-btn--ghost nb-btn--sm"
                disabled={locked || batchLocked}
                onClick={() => setListSettingsOpen(true)}
              >
                {t('user.services.modelListSettings')}
              </button>
            ) : null}
            {entryKey.discovery_source_id ? (
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                disabled={locked || evidence?.state === 'checking' || !available}
                onClick={() =>
                  void refresh
                    .run({ kind: 'refresh', endpointId: entry.id, keyId: entryKey.id })
                    .catch(() => undefined)
                }
              >
                {t('user.services.fetchModels')}
              </button>
            ) : null}
          </div>
        </div>
        <Sheet
          open={listSettingsOpen}
          size="md"
          title={t('user.services.modelListSettings')}
          closeLabel={t('common.connections.close')}
          onClose={() => setListSettingsOpen(false)}
        >
          {listSettingsOpen ? (
            <div className="nb-stack">
              <Note>{t('user.services.pairListSettings')}</Note>
              <PairListSettings accountId={accountId} endpoint={entry} entryKey={entryKey} />
            </div>
          ) : null}
        </Sheet>
        <ConnectionOperationNotice operation={refresh} showSaved={false} />
        {showResult && evidence ? (
          <DiscoveryStatus evidence={evidence} failureHint={t('user.services.retainedCatalog')} />
        ) : null}
        {evidence?.last_success_at ? (
          <p className="nb-small nb-muted">
            {t('user.services.lastSuccessfulFetch')} · <CoreTime value={evidence.last_success_at} />
          </p>
        ) : null}
        {showResult &&
        evidence?.state === 'succeeded' &&
        evidence.added_count != null &&
        evidence.removed_count != null ? (
          <Note>
            {t('user.services.fetchChanges', {
              added: evidence.added_count,
              removed: evidence.removed_count,
            })}
          </Note>
        ) : null}
      </div>
      <Tabs
        label={t('user.services.modelLists')}
        value={view}
        tabs={[
          { value: 'automatic', label: t('user.services.pulledModels') },
          { value: 'manual', label: t('user.services.manualModels') },
        ]}
        onChange={(next) => {
          changeScope();
          (onManualChange ?? setLocalManual)(next === 'manual');
        }}
      >
        {view === 'manual' ? (
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            onClick={() => {
              changeScope();
              setManageManual(!manageManual);
            }}
          >
            {t(
              manageManual
                ? 'user.services.chooseManualModels'
                : 'user.services.manageManualModels',
            )}
          </button>
        ) : null}
        <CatalogSearch
          visible={!editingManual}
          search={search}
          searchDraft={searchDraft}
          error={searchError}
          onDraftChange={(value) => {
            changeScope();
            setSearchDraft(value);
          }}
          onApply={(value) => {
            changeScope();
            setSearch(value);
            if (!value) setSearchDraft('');
          }}
        />
        {manualVisited ? (
          <div
            ref={manualEditor}
            hidden={!editingManual}
            tabIndex={-1}
            data-page-results=""
            role="group"
            aria-label={t('user.services.manualModels')}
          >
            <PairManualCatalog
              key={scopeKey}
              accountId={accountId}
              endpointId={entry.id}
              keyId={entryKey.id}
              catalog={manualCatalog}
              pager={manualPager}
            />
          </div>
        ) : null}
        {!editingManual ? (
          <>
            {selectionError ? (
              <CoreErrorPanel compact error={selectionError} onRetry={() => void selectMatches()} />
            ) : null}
            <div {...selectionPager.results(t('user.services.modelsForKey', { key: keyLabel }))}>
              {catalog.isPending ? (
                <CoreLoading compact />
              ) : catalog.error ? (
                <CoreErrorPanel
                  compact
                  error={catalog.error}
                  onRetry={() => void catalog.refetch()}
                />
              ) : (
                <div className="nb-stack">
                  {models?.length ? (
                    <>
                      <div className="nb-actions">
                        <button
                          type="button"
                          className="nb-btn nb-btn--secondary"
                          disabled={selectionDisabled}
                          onClick={() => selectRows(models)}
                        >
                          {t('user.services.selectPage', { count: models.length })}
                        </button>
                        {catalog.data &&
                        Number(catalog.data.pagination.total_items) > models.length ? (
                          catalog.data.selection_revision ? (
                            <button
                              type="button"
                              className="nb-btn nb-btn--secondary"
                              disabled={selectionDisabled}
                              onClick={() => void selectMatches()}
                            >
                              {t('user.services.selectMatches', {
                                count: catalog.data.pagination.total_items,
                              })}
                            </button>
                          ) : (
                            <span className="nb-small">{t('user.services.narrowMatches')}</span>
                          )
                        ) : null}
                      </div>
                      <div className="service-model-grid">
                        {models.map((row) => (
                          <ChoiceRow
                            key={row.id}
                            label={<span className="core-mono">{row.upstream_model_id}</span>}
                            checked={selected.some(
                              (item) => item.upstream_model_id === row.upstream_model_id,
                            )}
                            disabled={selectionDisabled}
                            onChange={(checked) =>
                              checked
                                ? selectRows([row])
                                : setSelected((current) =>
                                    current.filter(
                                      (item) => item.upstream_model_id !== row.upstream_model_id,
                                    ),
                                  )
                            }
                          />
                        ))}
                      </div>
                    </>
                  ) : (
                    <Note>
                      {t(
                        search
                          ? 'user.services.noMatchingModels'
                          : view === 'manual'
                            ? 'user.services.manualListEmpty'
                            : 'user.services.pulledListEmpty',
                      )}
                    </Note>
                  )}
                  {catalog.data ? (
                    <PagePagination
                      metadata={catalog.data.pagination}
                      {...selectionPager.controls}
                      busy={catalog.isFetching || unapplied}
                    />
                  ) : null}
                </div>
              )}
            </div>
          </>
        ) : null}
        {selected.length ? (
          <div className="nb-stack">
            <div className="nb-between">
              <span role="status">
                {t('user.services.selectedModels', { count: selected.length })}
              </span>
              <button
                type="button"
                className="nb-btn nb-btn--ghost nb-btn--sm"
                disabled={batchLocked}
                onClick={() => {
                  changeScope();
                  setSelected([]);
                }}
              >
                {t('user.services.clearSelected')}
              </button>
            </div>
            <DirectoryBatch
              key={entry.id + ':' + entryKey.id}
              onLockChange={setBatchLocked}
              accountId={accountId}
              rows={selected}
              onRemove={(id) => setSelected((current) => current.filter((item) => item.id !== id))}
              initialTarget={{ entry, key: entryKey }}
            />
          </div>
        ) : null}
      </Tabs>
    </div>
  );
}

function CatalogSearch({
  visible,
  search,
  searchDraft,
  error,
  onDraftChange,
  onApply,
}: {
  visible: boolean;
  search: string;
  searchDraft: string;
  error?: string;
  onDraftChange: (value: string) => void;
  onApply: (value: string) => void;
}) {
  const { t } = useTranslation();
  if (!visible) return null;
  return (
    <form
      className="nb-actions service-model-search"
      onSubmit={(event) => {
        event.preventDefault();
        if (!error) onApply(searchDraft.trim());
      }}
    >
      <Field
        label={t('user.charity.searchModels')}
        error={error}
        help={
          !error && searchDraft.trim() !== search
            ? t('user.services.searchBeforeSelect')
            : undefined
        }
      >
        {(props) => (
          <input
            {...props}
            type="search"
            value={searchDraft}
            onChange={(event) => onDraftChange(event.target.value)}
          />
        )}
      </Field>
      <button type="submit" className="nb-btn nb-btn--secondary" disabled={Boolean(error)}>
        {t('common.search')}
      </button>
      {search || searchDraft ? (
        <button type="button" className="nb-btn nb-btn--ghost" onClick={() => onApply('')}>
          {t('common.resetFilter')}
        </button>
      ) : null}
    </form>
  );
}
