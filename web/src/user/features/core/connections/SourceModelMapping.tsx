import { useSearchState } from '@shared/operations/useSearchState';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, FormActions, Fold, Note } from '@shared/components/ui';
import { NativeServicesSummary } from '@shared/components/ServiceRoutesSummary';
import { connectionAPI } from './api';
import { catalogTextError } from '../catalogInput';
import { useCoreCopy } from '../copy';
import { ConnectionResourceList } from './ResourceList';
import { DirectoryBatch } from './DirectoryBatch';
import type { DiscoveryModel, DiscoverySource } from './types';
import type { Endpoint, EndpointKey } from '../types';

const emptyTitles = {
  unknown: 'endpoints.discoveryUnknown',
  checking: 'endpoints.discoveryChecking',
  succeeded: 'endpoints.discoveryEmpty',
  failed: 'endpoints.discoveryFailedTitle',
} as const;

type SelectedModel = DiscoveryModel & { catalogKey?: string };

// Each run assigns new row IDs, even to unchanged models. Preserve the
// original draft, but let a different source or different settings be chosen.
function catalogKey(source: DiscoverySource, row: DiscoveryModel) {
  return JSON.stringify([
    source.discovery_source_revision,
    source.credential_id,
    source.credential_version,
    row.upstream_model_id,
    row.provider,
    row.native_services,
    row.service_evidence,
    row.needs_service_selection,
  ]);
}

export function SourceModelMapping({
  accountId,
  source,
  initialTarget,
}: {
  accountId: string;
  source: DiscoverySource;
  initialTarget?: { entry: Endpoint; key: EndpointKey };
}) {
  const { t } = useTranslation();
  const { t: core } = useCoreCopy();
  const [selected, setSelected] = useState<SelectedModel[]>([]);
  const selectedIds = new Set(selected.map((row) => row.id));
  const catalogKeys = new Set(selected.map((row) => row.catalogKey));
  const [params, setParams] = useSearchState();
  const states = params.getAll('source_models_state');
  const rawState = states.length === 1 ? states[0] : '';
  const state = rawState === 'current' || rawState === 'stale' ? rawState : '';
  const stateError =
    states.length > 1 || (rawState && !state) ? t('common.invalidFilterChoice') : undefined;
  const setState = (value: string) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value) next.set('source_models_state', value);
      else next.delete('source_models_state');
      if (next.has('source-models_page')) next.set('source-models_page', '1');
      return next;
    });
  const [manual, setManual] = useState('');
  const manualId = 'manual:' + manual;
  const manualError =
    catalogTextError(t, manual) ??
    (selectedIds.has(manualId) ? t('common.connections.manualModelSelected') : undefined);
  const canAdd = Boolean(manual && !manualError);
  const add = (row: SelectedModel) =>
    setSelected((previous) =>
      previous.some(
        (item) => item.id === row.id || (row.catalogKey && item.catalogKey === row.catalogKey),
      )
        ? previous
        : [...previous, row],
    );
  return (
    <div className="nb-stack">
      <ConnectionResourceList
        accountId={accountId}
        scope={source.id}
        listType="source-models"
        searchLimit={512}
        invalidFilter={Boolean(stateError)}
        clearFilters={() => setState('')}
        title={t('common.connections.catalog')}
        rowsNotice={
          state !== 'current' && (source.state === 'checking' || source.state === 'failed') ? (
            <Note>{t('common.connections.previousCatalog')}</Note>
          ) : null
        }
        emptyTitle={core(emptyTitles[source.state])}
        emptyDescription={t('common.connections.manualModelNote')}
        searchLabel={t('common.workflow.upstreamSearch')}
        filterKey={state}
        filters={
          <Field label={t('common.connections.catalogState')} error={stateError}>
            {(props) => (
              <select
                {...props}
                value={stateError ? 'invalid' : state}
                onChange={(event) => setState(event.target.value)}
              >
                {stateError ? (
                  <option disabled value="invalid">
                    {t('common.chooseFilter')}
                  </option>
                ) : null}
                <option value="">{t('common.connections.all')}</option>
                <option value="current">{t('common.connections.currentCatalog')}</option>
                <option value="stale">{t('common.connections.staleCatalog')}</option>
              </select>
            )}
          </Field>
        }
        load={(window, q, signal) =>
          connectionAPI.models(source.id, window, q, state || undefined, signal)
        }
        rowKey={(row) => row.id}
        columns={[
          {
            key: 'name',
            header: t('common.connections.upstreamModel'),
            cell: 'title',
            render: (row) => <strong className="nb-mono">{row.upstream_model_id}</strong>,
          },
          {
            key: 'services',
            header: t('common.connections.nativeServices'),
            cell: 'meta',
            render: (row) => <NativeServicesSummary value={row.native_services} />,
          },
          {
            key: 'choose',
            header: t('common.connections.actions'),
            cell: 'action',
            render: (row) => (
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                disabled={selectedIds.has(row.id) || catalogKeys.has(catalogKey(source, row))}
                onClick={() => add({ ...row, catalogKey: catalogKey(source, row) })}
              >
                {t('common.connections.configureModel')}
              </button>
            ),
          },
        ]}
      />
      <Fold title={t('common.connections.manualModel')}>
        <form
          className="nb-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canAdd) return;
            add({
              id: manualId,
              upstream_model_id: manual,
              provider: '',
              native_services: [],
              service_evidence: 'unknown',
              needs_service_selection: true,
            });
            setManual('');
          }}
        >
          <Note>{t('common.connections.manualModelNote')}</Note>
          <Field label={t('common.connections.upstreamModel')} error={manualError}>
            {(props) => (
              <input
                {...props}
                value={manual}
                required
                onChange={(event) => setManual(event.target.value)}
              />
            )}
          </Field>
          <FormActions>
            <button type="submit" className="nb-btn nb-btn--secondary" disabled={!canAdd}>
              {t('common.connections.configureModel')}
            </button>
          </FormActions>
        </form>
      </Fold>
      {selected.length ? (
        <DirectoryBatch
          accountId={accountId}
          rows={selected}
          initialTarget={initialTarget}
          onRemove={(id) => setSelected((current) => current.filter((item) => item.id !== id))}
        />
      ) : null}
    </div>
  );
}
