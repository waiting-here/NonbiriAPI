import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  ChoiceRow,
  Field,
  FilterBar,
  Fold,
  Note,
  Segmented,
  WrappingSelect,
} from '@shared/components/ui';
import { ConnectionUnavailable } from '@shared/components/ConnectionUnavailable';
import { actionLabel } from '@shared/components/actionLabel';
import { PagePagination } from '@shared/operations/PagePagination';
import { useSearchError } from '@shared/operations/useSearchError';
import { usePagePager } from '@shared/operations/usePagePager';
import { ConnectorLabel, CoreErrorPanel, CoreLoading } from '../components';
import { connectionAPI } from '../connections/api';
import { connectionKeys } from '../connections/ResourceList';
import type { Connection } from '../connections/types';
import { useNumberedBindingCandidates } from '../modelNumberedQueries';
import { useNumberedEndpointKeys } from '../numberedQueries';
import { listEndpointsPage } from '../pageApi';
import { coreKeys } from '../queries';
import type { BindingCandidate, CatalogSourceType, Endpoint, EndpointKey } from '../types';
import { BindingKeyLabel } from './BindingKeyLabel';
import { candidateIdentity } from './bindingIdentity';
import { useBindingCopy } from './bindingCopy';
import { isAccessLoss } from './feedback';
import { ManualSource } from './ManualSource';
import { useModelText } from './copy';
import type { SourcePickerView } from './modelSourceVisit';
import './binding-picker.css';

function describeCandidate(row: BindingCandidate, endpoint: Endpoint, key: EndpointKey) {
  return {
    ...row,
    endpoint_note:
      endpoint.connection_name && endpoint.connection_name !== row.endpoint_note
        ? `${endpoint.connection_name} · ${row.endpoint_note || endpoint.base_url}`
        : row.endpoint_note,
    endpoint_key_note: key.credential_note || row.endpoint_key_note,
  };
}

function useSearchTerm(initial = '', limit = 128) {
  const [draft, setDraft] = useState(initial);
  const value = draft.trim();
  const error = useSearchError(value, limit);
  // Even a disabled query computes its cache key. A draft must be valid before it gets there.
  const [term, setTerm] = useState(error ? '' : value);
  const query = value ? term : '';
  const ready = !error && value === query;
  useEffect(() => {
    if (error || term === value) return;
    const timer = window.setTimeout(() => setTerm(value), 250);
    return () => window.clearTimeout(timer);
  }, [error, term, value]);
  return { draft, setDraft, query, setTerm, ready, error };
}

export function PersonalBindingPicker({
  accountId,
  modelId,
  selected,
  bound,
  onToggle,
  locked: externalLocked = false,
  focusSearch = false,
  onSearchFocused,
  onAccessLoss,
  restoredView,
  onManage,
  endpointState,
}: {
  accountId: string;
  modelId: string;
  selected: ReadonlySet<string>;
  bound: ReadonlySet<string>;
  onToggle: (candidate: BindingCandidate) => void;
  locked?: boolean;
  focusSearch?: boolean;
  onSearchFocused?: () => void;
  onAccessLoss?: (error: Error) => void;
  restoredView?: SourcePickerView;
  onManage?: (view: SourcePickerView) => void;
  endpointState?: { returnTo: string; modelSourceEntry: string; modelSourceParent: string };
}) {
  const copy = useBindingCopy();
  const location = useLocation();
  const text = useModelText();
  const [manualLocked, setManualLocked] = useState(false);
  const [manualSaved, setManualSaved] = useState(false);
  const locked = externalLocked || manualLocked;
  const [service, setService] = useState<Connection | null>(restoredView?.service ?? null);
  const servicesFilter = useSearchTerm(restoredView?.serviceSearch);
  const [endpoint, setEndpoint] = useState<Endpoint | null>(restoredView?.endpoint ?? null);
  const endpointsFilter = useSearchTerm(restoredView?.endpointSearch);
  const [entryKey, setEntryKey] = useState<EndpointKey | null>(restoredView?.entryKey ?? null);
  const keysFilter = useSearchTerm(restoredView?.keySearch);
  const modelsFilter = useSearchTerm(restoredView?.modelSearch, 512);
  const { setDraft: setKeyQuery } = keysFilter;
  const { setDraft: setQueryDraft, setTerm: setQuery, query } = modelsFilter;
  const [source, setSource] = useState<CatalogSourceType | ''>(restoredView?.source ?? '');
  const [step, setStep] = useState<SourcePickerView['step']>(restoredView?.step ?? 'endpoints');
  const searchInput = useRef<HTMLInputElement>(null);
  const modelSearch = useRef<HTMLInputElement>(null);
  const pendingManual = useRef<{ keyId: string; upstream: string } | null>(null);
  const servicePager = usePagePager({
    station: 'user',
    listType: 'binding-services',
    initialPage: restoredView?.pages.service,
    scopeKey: accountId,
    resetKey: servicesFilter.query,
  });
  const endpointPager = usePagePager({
    station: 'user',
    listType: 'models-binding-endpoints',
    initialPage: restoredView?.pages.endpoint,
    scopeKey: accountId,
    resetKey: `${service?.id ?? ''}:${endpointsFilter.query}`,
  });
  const keyPager = usePagePager({
    station: 'user',
    listType: 'models-binding-keys',
    initialPage: restoredView?.pages.key,
    scopeKey: accountId,
    resetKey: `${endpoint?.id ?? ''}:${keysFilter.query}`,
  });
  const modelPager = usePagePager({
    station: 'user',
    listType: 'models-binding-candidates',
    initialPage: restoredView?.pages.model,
    scopeKey: `${accountId}:${modelId}`,
    resetKey: `${entryKey?.id ?? ''}:${query}:${source}`,
  });
  const services = useQuery({
    queryKey: [
      ...connectionKeys.root(accountId),
      'binding-services',
      servicesFilter.query,
      servicePager.page,
      servicePager.pageSize,
    ],
    enabled: servicesFilter.ready,
    queryFn: ({ signal }) => connectionAPI.list(servicePager, servicesFilter.query, signal),
  });
  const endpoints = useQuery({
    queryKey: [
      ...coreKeys.endpointsRoot(accountId),
      'binding-picker',
      service?.id ?? '',
      endpointsFilter.query,
      endpointPager.page,
      endpointPager.pageSize,
    ],
    enabled: endpointsFilter.ready,
    queryFn: ({ signal }) =>
      service
        ? connectionAPI.entries(service.id, endpointPager, endpointsFilter.query, signal)
        : listEndpointsPage(
            { page: endpointPager.page, pageSize: endpointPager.pageSize },
            signal,
            { q: endpointsFilter.query },
          ),
  });
  const keys = useNumberedEndpointKeys(
    accountId,
    endpoint?.id,
    { page: keyPager.page, pageSize: keyPager.pageSize },
    Boolean(endpoint) && keysFilter.ready,
    {
      q: keysFilter.query,
    },
  );
  const candidates = useNumberedBindingCandidates(
    accountId,
    modelId,
    { endpointId: endpoint?.id, keyId: entryKey?.id, query, source: source || undefined },
    { page: modelPager.page, pageSize: modelPager.pageSize },
    Boolean(endpoint && entryKey) && modelsFilter.ready,
  );
  const accessError = [services.error, endpoints.error, keys.error, candidates.error].find(
    isAccessLoss,
  );
  useEffect(() => {
    if (accessError) onAccessLoss?.(accessError);
  }, [accessError, onAccessLoss]);
  useEffect(() => {
    if (!focusSearch || locked) return;
    if (entryKey && modelSearch.current) modelSearch.current.focus();
    else if (
      endpoints.isPending ||
      (endpoints.data?.pagination.total_items === '1' &&
        endpoints.data.data[0]?.enabled &&
        (!endpoint ||
          keys.isPending ||
          (keys.data?.pagination.total_items === '1' &&
            !entryKey &&
            keys.data.data[0]?.enabled &&
            keys.data.data[0].credential_available !== false &&
            keys.data.data[0].suspension_state === 'none')))
    )
      return;
    else searchInput.current?.focus();
    onSearchFocused?.();
  }, [
    focusSearch,
    locked,
    onSearchFocused,
    endpoint,
    entryKey,
    endpoints.data,
    endpoints.isPending,
    keys.data,
    keys.isPending,
  ]);
  useEffect(() => {
    const pending = pendingManual.current;
    if (
      !pending ||
      !endpoint ||
      entryKey?.id !== pending.keyId ||
      !modelsFilter.ready ||
      query !== pending.upstream ||
      candidates.isFetching ||
      candidates.isPlaceholderData
    )
      return;
    const row = candidates.data?.data.find((item) => item.upstream_model_id === pending.upstream);
    if (!row) return;
    pendingManual.current = null;
    const id = candidateIdentity(row);
    if (row.capabilities.can_bind && !bound.has(id) && !selected.has(id)) {
      onToggle(describeCandidate(row, endpoint, entryKey));
    }
  }, [
    endpoint,
    entryKey,
    modelsFilter.ready,
    query,
    candidates.data,
    candidates.isFetching,
    candidates.isPlaceholderData,
    onToggle,
    bound,
    selected,
  ]);
  const chooseService = (next: Connection | null) => {
    setService(next);
    pendingManual.current = null;
    setManualSaved(false);
    setEndpoint(null);
    setEntryKey(null);
    endpointsFilter.setDraft('');
    setKeyQuery('');
    setQueryDraft('');
    setQuery('');
    setStep('endpoints');
    setSource('');
  };
  const chooseEndpoint = useCallback(
    (next: Endpoint) => {
      pendingManual.current = null;
      setManualSaved(false);
      setEndpoint(next);
      setEntryKey(null);
      setKeyQuery('');
      setQueryDraft('');
      setQuery('');
      setStep('keys');
    },
    [setKeyQuery, setQueryDraft, setQuery],
  );
  const chooseKey = useCallback(
    (next: EndpointKey) => {
      pendingManual.current = null;
      setManualSaved(false);
      setEntryKey(next);
      setQueryDraft('');
      setQuery('');
      setStep('models');
    },
    [setQueryDraft, setQuery],
  );
  // A single available branch is already a complete choice; avoid empty pickers.
  useEffect(() => {
    const rows = endpoints.data?.data;
    if (
      endpoint ||
      !endpointsFilter.ready ||
      endpointsFilter.query ||
      endpoints.data?.pagination.total_items !== '1' ||
      !rows?.[0]?.enabled
    )
      return;
    let active = true;
    queueMicrotask(() => {
      if (active) chooseEndpoint(rows[0]!);
    });
    return () => {
      active = false;
    };
  }, [endpoint, endpointsFilter.ready, endpointsFilter.query, endpoints.data, chooseEndpoint]);
  useEffect(() => {
    const rows = keys.data?.data;
    if (
      entryKey ||
      !keysFilter.ready ||
      keys.isPlaceholderData ||
      keysFilter.query ||
      keys.data?.pagination.total_items !== '1' ||
      !rows?.[0]?.enabled ||
      rows[0].suspension_state !== 'none' ||
      rows[0].credential_available === false
    )
      return;
    let active = true;
    queueMicrotask(() => {
      if (active) chooseKey(rows[0]!);
    });
    return () => {
      active = false;
    };
  }, [entryKey, keysFilter.ready, keysFilter.query, keys.data, keys.isPlaceholderData, chooseKey]);

  const keyLabel = (key: EndpointKey) => (
    <BindingKeyLabel
      id={key.id}
      note={key.credential_note || key.note}
      head={key.display_head}
      tail={key.display_tail}
    />
  );
  const renderError = (result: { error: Error | null; refetch: () => unknown }) =>
    result.error ? (
      <CoreErrorPanel compact error={result.error} onRetry={() => void result.refetch()} />
    ) : null;
  return (
    <div className="personal-binding-picker nb-stack">
      <FilterBar
        query={servicesFilter.ready ? services : undefined}
        as="div"
        ariaLabel={copy.filterService}
        activeCount={service ? 1 : 0}
        secondaryAlwaysVisible
        onReset={
          locked
            ? undefined
            : () => {
                servicesFilter.setDraft('');
                chooseService(null);
                servicePager.reset();
              }
        }
        search={
          <Field label={copy.searchServices} error={servicesFilter.error}>
            {(props) => (
              <input
                {...props}
                ref={searchInput}
                type="search"
                value={servicesFilter.draft}
                disabled={locked}
                onChange={(event) => servicesFilter.setDraft(event.target.value)}
              />
            )}
          </Field>
        }
        secondary={
          <div
            {...servicePager.results(copy.filterService)}
            className="personal-binding-picker__service"
          >
            <Field label={copy.filterService}>
              {(props) => (
                <WrappingSelect
                  {...props}
                  value={service?.id ?? ''}
                  disabled={locked || !servicesFilter.ready || services.isFetching}
                  onChange={(event) => {
                    const next =
                      services.data?.data.find((row) => row.id === event.target.value) ?? null;
                    chooseService(next);
                  }}
                  options={[
                    { value: '', label: copy.allServices },
                    ...(service && !services.data?.data.some((row) => row.id === service.id)
                      ? [{ value: service.id, label: service.display_name }]
                      : []),
                    ...(services.data?.data.map((row) => ({
                      value: row.id,
                      label: row.display_name,
                    })) ?? []),
                  ]}
                />
              )}
            </Field>
          </div>
        }
      />
      {servicesFilter.ready ? renderError(services) : null}
      {servicesFilter.ready &&
      servicesFilter.query &&
      services.data?.pagination.total_items === '0' ? (
        <Note>{copy.emptyServices}</Note>
      ) : null}
      {servicesFilter.ready && services.data && services.data.pagination.total_pages !== '1' ? (
        <PagePagination
          metadata={services.data.pagination}
          {...servicePager.controls}
          busy={services.isFetching || locked}
        />
      ) : null}
      <div className="personal-binding-picker__path nb-actions" aria-label={copy.addSources}>
        <button
          type="button"
          className="nb-btn nb-btn--ghost"
          disabled={locked}
          onClick={() => setStep('endpoints')}
        >
          {copy.endpoints}
          {endpoint ? ` · ${endpoint.note || endpoint.base_url}` : ''}
        </button>
        {endpoint ? (
          <button
            type="button"
            className="nb-btn nb-btn--ghost"
            disabled={locked}
            onClick={() => setStep('keys')}
          >
            <span>
              {copy.keys}
              {entryKey ? <> · {keyLabel(entryKey)}</> : null}
            </span>
          </button>
        ) : null}
        {entryKey ? (
          <button
            type="button"
            className="nb-btn nb-btn--ghost"
            disabled={locked}
            onClick={() => setStep('models')}
          >
            {copy.models}
          </button>
        ) : null}
      </div>
      <div className="personal-binding-picker__columns">
        <section
          className="personal-binding-picker__browse"
          aria-label={step === 'endpoints' ? copy.endpoints : copy.keys}
        >
          {step === 'endpoints' || !endpoint ? (
            <>
              <Field
                label={copy.endpoints}
                help={copy.searchEndpoints}
                error={endpointsFilter.error}
              >
                {(props) => (
                  <input
                    {...props}
                    type="search"
                    value={endpointsFilter.draft}
                    disabled={locked}
                    onChange={(event) => endpointsFilter.setDraft(event.target.value)}
                  />
                )}
              </Field>
              <div {...endpointPager.results(copy.endpoints)} className="nb-stack">
                {endpointsFilter.error ? null : !endpointsFilter.ready || endpoints.isPending ? (
                  <CoreLoading compact />
                ) : endpoints.error ? (
                  renderError(endpoints)
                ) : (
                  <>
                    {!endpoints.data?.data.length ? (
                      <Note>{copy.emptyEndpoints}</Note>
                    ) : (
                      <ul className="personal-binding-picker__list">
                        {endpoints.data.data.map((row) => (
                          <li key={row.id}>
                            <button
                              type="button"
                              className="personal-binding-picker__choice"
                              aria-pressed={endpoint?.id === row.id}
                              disabled={locked || !row.enabled}
                              onClick={() => chooseEndpoint(row)}
                            >
                              <strong>
                                {row.connection_name ? `${row.connection_name} · ` : ''}
                                {row.note || row.base_url}
                              </strong>{' '}
                              <span className="nb-small nb-muted">{row.base_url}</span>
                              <ConnectorLabel
                                value={row.configuration_type ?? row.connector_type}
                              />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {endpoints.data ? (
                      <PagePagination
                        metadata={endpoints.data.pagination}
                        {...endpointPager.controls}
                        busy={endpoints.isFetching || locked}
                      />
                    ) : null}
                  </>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="nb-actions">
                <button
                  type="button"
                  className="nb-btn nb-btn--ghost"
                  disabled={locked}
                  onClick={() => setStep('endpoints')}
                >
                  {copy.changeEndpoint}
                </button>
              </div>
              <Field label={copy.keys} help={copy.searchKeys} error={keysFilter.error}>
                {(props) => (
                  <input
                    {...props}
                    type="search"
                    value={keysFilter.draft}
                    disabled={locked}
                    onChange={(event) => setKeyQuery(event.target.value)}
                  />
                )}
              </Field>
              <div {...keyPager.results(copy.keys)} className="nb-stack">
                {keysFilter.error ? null : !keysFilter.ready || keys.isPending ? (
                  <CoreLoading compact />
                ) : keys.error ? (
                  renderError(keys)
                ) : (
                  <>
                    {!keys.data?.data.length ? (
                      <Note>{copy.emptyKeys}</Note>
                    ) : (
                      <ul className="personal-binding-picker__list">
                        {keys.data.data.map((row) => (
                          <li key={row.id}>
                            <button
                              type="button"
                              className="personal-binding-picker__choice"
                              aria-pressed={entryKey?.id === row.id}
                              disabled={
                                locked ||
                                keys.isPlaceholderData ||
                                !row.enabled ||
                                row.suspension_state !== 'none' ||
                                row.credential_available === false
                              }
                              onClick={() => chooseKey(row)}
                            >
                              <strong>{keyLabel(row)}</strong>
                              {!row.enabled || row.credential_available === false ? (
                                <span className="nb-small">{copy.unavailable}</span>
                              ) : null}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {keys.data ? (
                      <PagePagination
                        metadata={keys.data.pagination}
                        {...keyPager.controls}
                        busy={keys.isFetching || locked}
                      />
                    ) : null}
                  </>
                )}
              </div>
            </>
          )}
        </section>
        <section
          className="personal-binding-picker__models nb-stack"
          aria-label={copy.models}
          aria-busy={!modelsFilter.error && (candidates.isFetching || !modelsFilter.ready)}
        >
          {!endpoint ? (
            <Note>{copy.chooseEndpoint}</Note>
          ) : !entryKey ? (
            <Note>{copy.chooseKey}</Note>
          ) : (
            <>
              <div className="nb-stack nb-stack--sm">
                <strong>
                  {endpoint.connection_name ? `${endpoint.connection_name} · ` : ''}
                  {endpoint.note || endpoint.base_url} · {keyLabel(entryKey)}
                </strong>
                <span className="nb-small nb-muted">{endpoint.base_url}</span>
              </div>
              <FilterBar
                query={modelsFilter.ready ? candidates : undefined}
                as="div"
                ariaLabel={copy.models}
                activeCount={source ? 1 : 0}
                submitDisabled={locked || !!modelsFilter.error}
                resetDisabled={locked}
                onSubmit={() => setQuery(modelsFilter.draft.trim())}
                onReset={() => {
                  setQueryDraft('');
                  setQuery('');
                  setSource('');
                }}
                search={
                  <Field label={copy.searchModels} error={modelsFilter.error}>
                    {(props) => (
                      <input
                        {...props}
                        type="search"
                        ref={modelSearch}
                        data-testid="model-source-search"
                        disabled={locked}
                        value={modelsFilter.draft}
                        onChange={(event) => setQueryDraft(event.target.value)}
                      />
                    )}
                  </Field>
                }
              />
              <Segmented
                label={copy.source}
                value={source}
                onChange={setSource}
                disabled={locked}
                options={[
                  { value: '', label: copy.allModels },
                  { value: 'automatic', label: copy.automatic },
                  { value: 'manual', label: copy.manual },
                ]}
              />
              <div {...modelPager.results(copy.models)}>
                {modelsFilter.error ? null : !modelsFilter.ready || candidates.isPending ? (
                  <CoreLoading compact />
                ) : candidates.error ? (
                  renderError(candidates)
                ) : !candidates.data?.data.length ? (
                  <Note>{copy.emptyModels}</Note>
                ) : (
                  <ul className="personal-binding-picker__list">
                    {candidates.data.data.map((row) => {
                      const identity = candidateIdentity(row);
                      const alreadyBound = bound.has(identity);
                      return (
                        <li key={identity} className="personal-binding-picker__model">
                          <ChoiceRow
                            label={row.upstream_model_id}
                            description={
                              alreadyBound
                                ? copy.bound
                                : row.source_types
                                    .map((type) =>
                                      type === 'automatic' ? copy.automatic : copy.manual,
                                    )
                                    .join(' + ')
                            }
                            checked={selected.has(identity)}
                            disabled={
                              locked ||
                              candidates.isFetching ||
                              alreadyBound ||
                              !row.capabilities.can_bind
                            }
                            onChange={() => onToggle(describeCandidate(row, endpoint, entryKey))}
                          />
                          {!row.capabilities.can_bind && row.capabilities.unavailable_reason ? (
                            <ConnectionUnavailable reason={row.capabilities.unavailable_reason} />
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
              {modelsFilter.ready && candidates.data ? (
                <PagePagination
                  metadata={candidates.data.pagination}
                  {...modelPager.controls}
                  busy={candidates.isFetching || locked}
                />
              ) : null}
              <Fold title={actionLabel(copy.addManual)} lazy>
                <ManualSource
                  key={`${accountId}:${endpoint.id}:${entryKey.id}`}
                  accountId={accountId}
                  endpointId={endpoint.id}
                  keyId={entryKey.id}
                  onLock={setManualLocked}
                  onEdit={() => setManualSaved(false)}
                  onCreated={(upstream) => {
                    pendingManual.current = { keyId: entryKey.id, upstream };
                    setSource('manual');
                    setQueryDraft(upstream);
                    setQuery(upstream);
                    modelPager.reset();
                    setManualSaved(true);
                  }}
                />
                {manualSaved ? <p role="status">{text('manualSaved')}</p> : null}
              </Fold>
              <Link
                className="nb-btn nb-btn--ghost"
                aria-disabled={locked || undefined}
                onClick={(event) => {
                  if (locked) {
                    event.preventDefault();
                    return;
                  }
                  if (
                    event.button !== 0 ||
                    event.ctrlKey ||
                    event.metaKey ||
                    event.shiftKey ||
                    event.altKey
                  )
                    return;
                  onManage?.({
                    service,
                    endpoint,
                    entryKey,
                    step,
                    source,
                    serviceSearch: servicesFilter.draft,
                    endpointSearch: endpointsFilter.draft,
                    keySearch: keysFilter.draft,
                    modelSearch: modelsFilter.draft,
                    pages: {
                      service: servicePager.page,
                      endpoint: endpointPager.page,
                      key: keyPager.page,
                      model: modelPager.page,
                    },
                  });
                }}
                state={endpointState ?? { returnTo: location.pathname + location.search }}
                to={
                  endpoint.connection_id
                    ? `/endpoints?${new URLSearchParams({ connection_id: endpoint.connection_id, endpoint_id: endpoint.id, focus_key_id: entryKey.id })}`
                    : `/endpoints/${encodeURIComponent(endpoint.id)}?${new URLSearchParams({ focus_key_id: entryKey.id })}`
                }
              >
                {actionLabel(copy.managePair)}
              </Link>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
