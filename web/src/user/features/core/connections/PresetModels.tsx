import { defaultBindingServices, isOpenAIConnector } from '@shared/nativeServices';
import { actionLabel } from '@shared/components/actionLabel';
import { personalNameError, catalogTextError } from '../catalogInput';
import { CoreErrorPanel } from '../components';
import type { DiscoveryModel } from './types';
import { Link, useLocation } from 'react-router';
import { getBindings, getModel } from '../api';
import { boundIdentities, candidateIdentity } from '../models/bindingIdentity';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { isConflict } from '../request';
import { CopyValue } from '@shared/components/CopyValue';
import { CallNamePreview } from './CallNamePreview';
import { RoutePreview, PreviewSources } from '../models/RoutePreview';
import {
  checkModelNames,
  proposedName,
  splitCallName,
  useModelNameChecks,
  type NameCheck,
  type NameDraft,
  type RouteModel,
} from './modelNames';
import { useTranslation } from 'react-i18next';
import type { ModelMapping } from '@shared/connections';
import type { NativeService } from '@shared/nativeServices';
import { MODEL_TYPES, type ModelType } from '@shared/modelTypes';
import { ModelTypesField } from '@shared/components/ModelTypesField';
import { NativeServicesField } from '@shared/components/NativeServicesField';
import { Field, Fold, Note } from '@shared/components/ui';
import { getCatalogPage, listModelsPage } from '../pageApi';
import { ConnectionResourceList } from './ResourceList';
import type { Endpoint, EndpointKey } from '../types';
import { useConnectionOperation } from './useConnectionOperation';
import { ConnectionOperationNotice } from './OperationNotice';
export function PresetModels({
  accountId,
  mappings,
  entries,
  grants,
}: {
  accountId: string;
  mappings: ModelMapping[];
  entries: Record<string, Endpoint>;
  grants: Record<string, EndpointKey>;
}) {
  const { t } = useTranslation();
  return (
    <Fold plain title={t('common.connections.adoptModelSuggestions')} lazy>
      <Note>{t('common.connections.suggestionsNeedSelection')}</Note>
      {mappings.map((mapping) => (
        <Fold plain key={mapping.model_id} title={mapping.model_id} lazy>
          <PresetModelRow
            accountId={accountId}
            mapping={mapping}
            preset
            entries={entries}
            grants={grants}
          />
        </Fold>
      ))}
    </Fold>
  );
}
export interface MappingSaveState {
  ready: boolean;
  complete: boolean;
  locked: boolean;
  missing: string;
  draft: NameDraft;
}
export function PresetModelRow({
  accountId,
  mapping,
  entries,
  grants,
  rowId,
  bulk,
  collapsed = false,
  editableUpstream = false,
  grantsByEntry = false,
  initialProvider = '',
  preset = false,
  compact,
  check,
  checking = false,
  onNameConflict,
  savingBatch,
  bindingSteps,
  catalogEntry,
  onState,
  register,
}: {
  accountId: string;
  rowId?: string;
  bulk?: { provider: string; types: ModelType[]; services: NativeService[]; generation: number };
  collapsed?: boolean;
  editableUpstream?: boolean;
  grantsByEntry?: boolean;
  initialProvider?: string;
  preset?: boolean;
  compact?: {
    open?: boolean;
    toggle: (open: boolean) => void;
    individual: boolean;
    remove: ReactNode;
  };
  check?: NameCheck;
  checking?: boolean;
  onNameConflict?: () => void;
  savingBatch?: RefObject<boolean>;
  bindingSteps?: RefObject<Map<string, string>>;
  catalogEntry?: DiscoveryModel['catalogEntry'];
  onState?: (id: string, state: MappingSaveState) => void;
  register?: (id: string, save: () => Promise<boolean>) => () => void;
  mapping: ModelMapping;
  entries: Record<string, Endpoint>;
  grants: Record<string, EndpointKey>;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const [existing, setExisting] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const [edited, setEdited] = useState(false);
  const [generation, setGeneration] = useState(bulk?.generation ?? 0);
  const [services, setServices] = useState<Record<string, NativeService[] | null>>({});
  const [base, setBase] = useState(() => proposedName(initialProvider, mapping.model_id));
  const [typedName, setTypedName] = useState<string>();
  const [editedParts, setEditedParts] = useState<NameDraft>();
  const [direct, setDirect] = useState(false);
  const draft =
    editedParts ?? (typedName === undefined ? base : splitCallName(typedName, base.provider));
  const provider = draft.provider;
  const baseModel = draft.model;
  const standalone = useModelNameChecks(accountId, preset ? [draft] : []);
  const plan = check ?? standalone.data?.[0];
  const pending = checking || standalone.pending;
  const name =
    !editedParts && typedName === undefined ? (plan?.suggested_model ?? baseModel) : baseModel;
  const fullName = typedName ?? provider + '/' + name;
  const suggestion =
    plan?.suggested_model && plan.suggested_model !== name
      ? provider + '/' + plan.suggested_model
      : undefined;
  const [typeOverride, setTypes] = useState<ModelType[]>();
  const usesOpenAIDefault = (entry: ModelMapping['entries'][number]) =>
    editableUpstream && isOpenAIConnector(entries[entry.entry_id]?.connector_type);
  const suggestedServices = (entry: ModelMapping['entries'][number]) => {
    const endpoint = entries[entry.entry_id];
    const key = endpoint ? grants[grantsByEntry ? entry.entry_id : endpoint.id] : undefined;
    const known = key?.native_services ?? [];
    if (!known.length) return undefined;
    const available = entry.native_services.length
      ? entry.native_services.filter((service) => known.includes(service))
      : known;
    if (usesOpenAIDefault(entry))
      return defaultBindingServices(endpoint?.connector_type, available);
    return entry.native_services.length || known.length === 1 ? available : [];
  };
  const [model, setModel] = useState<RouteModel | null>(null);
  const [catalogs, setCatalogs] = useState<Record<string, boolean>>({});
  const active = useRef('');
  const [complete, setComplete] = useState(false);
  const [catalogProof, setCatalogProof] = useState(catalogEntry);
  const [missingSource, setMissingSource] = useState(false);
  const [readError, setReadError] = useState<Error>();
  const [reviewing, setReviewing] = useState(false);
  const [conflictSources, setConflictSources] = useState<Set<string>>();
  const submitted = useRef<{ modelId: string; revision: string } | null>(null);
  if (bulk && generation !== bulk.generation) {
    setGeneration(bulk.generation);
    if (!edited && !model) {
      if (bulk.provider) setBase((prev) => ({ ...prev, provider: bulk.provider }));
      if (bulk.types.length) setTypes(bulk.types);
      if (bulk.services.length) {
        const next = { ...services };
        for (const entry of mapping.entries) {
          const endpoint = entries[entry.entry_id];
          const key = endpoint && grants[grantsByEntry ? entry.entry_id : endpoint.id];
          const allowed = (key?.native_services ?? []).filter(
            (service) =>
              bulk.services.includes(service) &&
              (!entry.native_services.length || entry.native_services.includes(service)),
          );
          if (allowed.length && next[entry.entry_id] !== null) next[entry.entry_id] = allowed;
        }
        setServices(next);
      }
    }
  }
  const operation = useConnectionOperation(
    accountId,
    (result) => {
      if (result.kind === 'model') setModel(result.model);
      if (result.kind === 'manual')
        setCatalogs((previous) => ({ ...previous, [active.current]: true }));
      if (result.kind === 'binding') {
        // A successful batch increments the revision once. The subsequent
        // bindings read may also include another tab's edits.
        const step = submitted.current;
        if (
          step &&
          bindingSteps &&
          BigInt(result.bindings.binding_revision) === BigInt(step.revision) + 1n
        ) {
          bindingSteps.current.set(
            step.modelId + ':' + step.revision,
            result.bindings.binding_revision,
          );
        }
        setComplete(true);
      }
    },
    undefined,
    { deferRefetch: () => Boolean(savingBatch?.current) },
  );
  const locked =
    reviewing ||
    operation.isPending ||
    operation.outcome === 'unknown' ||
    operation.outcome === 'refresh-failed';
  const selectedServices = (entry: ModelMapping['entries'][number]) =>
    entry.entry_id in services ? (services[entry.entry_id] ?? undefined) : suggestedServices(entry);
  const targets = mapping.entries.flatMap((entry) => {
    const endpoint = entries[entry.entry_id];
    const key = endpoint ? grants[grantsByEntry ? entry.entry_id : endpoint.id] : undefined;
    const selected = selectedServices(entry);
    return endpoint && key && selected?.length
      ? [{ entry, endpoint, key, services: selected }]
      : [];
  });
  const sources = targets.map(({ entry, endpoint, key }) => ({
    service: endpoint.connection_name || endpoint.note || endpoint.base_url,
    label: key.credential_note || key.note,
    head: key.display_head,
    tail: key.display_tail,
    upstream: names[entry.entry_id] ?? entry.upstream_model_id,
  }));
  const selectedNative = targets.flatMap((target) => target.services);
  const [needsInitialChoice] = useState(() => !selectedNative.length);
  const optionsOpen = compact?.open ?? needsInitialChoice;
  const convertedChat = selectedNative.some(
    (service) =>
      service === 'anthropic_messages' ||
      service === 'gemini_generate_content' ||
      service === 'gateway_text',
  );
  const types =
    typeOverride ??
    MODEL_TYPES.filter(
      (type) => selectedNative.includes(type) || (type === 'chat_completions' && convertedChat),
    );
  const readConflictSources = async (modelId: string) => {
    const current = await getBindings(modelId);
    setConflictSources(boundIdentities(current.bindings));
  };
  const save = async () => {
    if (!ready || locked || complete) return false;
    let stage: 'manual' | 'model' | 'binding' = 'manual';
    try {
      for (const target of targets) {
        const identity =
          target.key.id +
          '\u0000' +
          (names[target.entry.entry_id] ?? target.entry.upstream_model_id);
        if (
          (!catalogProof ||
            (names[target.entry.entry_id] ?? target.entry.upstream_model_id) !==
              mapping.model_id) &&
          !catalogs[identity]
        ) {
          active.current = identity;
          await operation.run({
            kind: 'manual',
            reuseExisting: true,
            endpointId: target.endpoint.id,
            keyId: target.key.id,
            entries: [
              {
                upstream_model_id: names[target.entry.entry_id] ?? target.entry.upstream_model_id,
                provider: prefixError ? base.provider : provider,
              },
            ],
          });
        }
      }
      let saved = model;
      if (!saved) {
        stage = 'model';
        const result = await operation.run({
          kind: 'model',
          row: mapping.model_id,
          input: { provider, model: name, model_types: types },
        });
        if (result.kind === 'model') saved = result.model;
      }
      if (!saved) return false;
      const input = targets.map((target) => ({
        ...((names[target.entry.entry_id] ?? target.entry.upstream_model_id) === mapping.model_id &&
        catalogProof
          ? {
              catalog_entry_id: catalogProof.catalog_entry_id,
              expected_pair_revision: catalogProof.expected_pair_revision,
            }
          : {}),
        endpoint_key_id: target.key.id,
        upstream_model_id: names[target.entry.entry_id] ?? target.entry.upstream_model_id,
        native_services: target.services,
      }));
      stage = 'binding';
      submitted.current = null;
      let revision = saved.binding_revision;
      if ((existing || direct) && bindingSteps) {
        // Follow only this selection's confirmed writes to this model.
        const steps = bindingSteps.current;
        while (steps.has(saved.id + ':' + revision)) {
          revision = steps.get(saved.id + ':' + revision)!;
        }
        submitted.current = { modelId: saved.id, revision };
      }
      await operation.run({
        kind: 'binding',
        row: mapping.model_id,
        modelId: saved.id,
        revision,
        selection: {
          endpoint_key_id: input[0]!.endpoint_key_id,
          upstream_model_id: input[0]!.upstream_model_id,
          targets: input,
        },
      });
      return true;
    } catch (error) {
      if (isConflict(error)) {
        if (stage === 'model') (onNameConflict ?? standalone.refresh)();
        if (stage === 'binding' && model && (existing || direct)) {
          // The name preview shows only the first few sources. A duplicate
          // outside it cannot be resolved by retrying with a newer revision.
          setReviewing(true);
          try {
            await readConflictSources(model.id);
          } catch (error) {
            setReadError(error as Error);
          } finally {
            setReviewing(false);
          }
        }
      }
      return false;
    }
  };
  const reviewCurrent = async () => {
    if (!model || reviewing) return;
    setReviewing(true);
    setReadError(undefined);
    try {
      const current = await getModel(model.id);
      const target = targets[0];
      if (
        catalogProof &&
        target &&
        (names[target.entry.entry_id] ?? target.entry.upstream_model_id) === mapping.model_id
      ) {
        const catalog = await getCatalogPage(
          target.endpoint.id,
          target.key.id,
          { page: '1', pageSize: 10 },
          catalogProof.source,
          undefined,
          mapping.model_id,
          true,
        );
        const candidates = [...catalog.automatic_entries, ...catalog.manual_entries];
        const row =
          candidates.find((item) => item.id === catalogProof.catalog_entry_id) ?? candidates[0];
        if (!row) {
          // The fresh directory read explains the conflict. Keep the draft so
          // the user can supply a different name or check this one again.
          setMissingSource(true);
          operation.reset();
          return;
        }
        setCatalogProof({
          ...catalogProof,
          catalog_entry_id: row.id,
          expected_pair_revision: row.pair_revision,
        });
        setMissingSource(false);
      }
      if (existing || direct) {
        const [refreshed] = await checkModelNames(
          [{ provider: current.provider, model: current.model }],
          new AbortController().signal,
        );
        await readConflictSources(current.id);
        setModel(refreshed?.existing?.id === current.id ? refreshed.existing : current);
      } else setModel(current);
      operation.reset();
    } catch (error) {
      setReadError(error as Error);
    } finally {
      setReviewing(false);
    }
  };
  const prefixError = personalNameError(t, provider, true);
  const modelError = personalNameError(t, name);
  const nameError =
    prefixError ??
    modelError ??
    (plan?.invalid || !provider || !name
      ? t('user.models.callNameInvalid')
      : suggestion
        ? t('user.models.nameTaken')
        : undefined);
  const duplicateSource = Boolean(
    (existing || direct) &&
    model &&
    targets.some((target) => {
      const id = candidateIdentity({
        endpoint_key_id: target.key.id,
        upstream_model_id: names[target.entry.entry_id] ?? target.entry.upstream_model_id,
      });
      return (
        conflictSources?.has(id) ??
        model.browse?.preview.some((item) => candidateIdentity(item) === id)
      );
    }),
  );
  const unavailable =
    missingSource &&
    targets.some(
      (target) =>
        (names[target.entry.entry_id] ?? target.entry.upstream_model_id) === mapping.model_id,
    );
  const missing = [
    duplicateSource && t('user.models.sourceAlreadyAdded'),
    unavailable && t('common.connections.upstreamModel'),
    !targets.length && t('common.nativeServices.title'),
    targets.some(({ entry }) => {
      const value = names[entry.entry_id] ?? entry.upstream_model_id;
      return !value || (editableUpstream && Boolean(catalogTextError(t, value)));
    }) && t('common.connections.upstreamModel'),
    !model && existing && t('common.connections.existingModel'),
    !model && !existing && nameError,
    !model && !existing && !types.length && t('common.modelTypes.title'),
  ]
    .filter(Boolean)
    .join(' · ');
  const ready = !missing && (Boolean(model) || !pending);
  const identity = rowId ?? mapping.model_id;
  useEffect(() => {
    onState?.(identity, {
      ready,
      complete,
      locked,
      missing,
      draft: { provider, model: baseModel },
    });
  }, [onState, identity, ready, complete, locked, missing, provider, baseModel]);
  useEffect(() => {
    return register?.(identity, save);
  });
  if (collapsed) return null;
  if (complete)
    return (
      <div className="nb-stack nb-stack--sm">
        <Note tone="ok">{t('common.connections.mappingSaved')}</Note>
        {model ? (
          <RoutePreview
            sources={sources}
            name={
              <>
                <Link
                  className="core-mono connection-model-link"
                  to={'/models?model_id=' + encodeURIComponent(model.id)}
                  state={{ returnTo: location.pathname + location.search }}
                >
                  {model.full_name}
                </Link>
                <CopyValue value={model.full_name} label={model.full_name} showValue={false} />
              </>
            }
          />
        ) : null}
      </div>
    );
  const options = (
    <div className="nb-stack">
      {mapping.entries.map((entry) => {
        const endpoint = entries[entry.entry_id];
        const key = endpoint ? grants[grantsByEntry ? entry.entry_id : endpoint.id] : undefined;
        const selected = selectedServices(entry);
        const distinguishKeys = grantsByEntry && !compact && mapping.entries.length > 1 && key;
        return (
          <div key={entry.entry_id} className="nb-stack nb-stack--sm">
            {!compact ? (
              <label className="core-checkbox">
                <input
                  type="checkbox"
                  checked={Boolean(selected)}
                  disabled={locked || !key}
                  onChange={(event) => {
                    setEdited(true);
                    const selected = !event.target.checked
                      ? null
                      : usesOpenAIDefault(entry) ||
                          (!editableUpstream && entry.native_services.length)
                        ? (suggestedServices(entry) ?? [])
                        : (key?.native_services ?? []);
                    setServices((previous) => ({ ...previous, [entry.entry_id]: selected }));
                  }}
                />
                <span>
                  {(endpoint?.note ||
                    endpoint?.base_url ||
                    t('common.connections.entryNotCreated')) +
                    ' · ' +
                    entry.upstream_model_id}
                  {distinguishKeys ? (
                    <span className="nb-small nb-muted">
                      <br />
                      <bdi>#{key.id}</bdi>
                      {key.credential_note || key.note ? (
                        <>
                          {' '}
                          · <bdi>{key.credential_note || key.note}</bdi>
                        </>
                      ) : null}
                      {' · '}
                      <bdi className="core-mono">
                        {key.display_head}…{key.display_tail}
                      </bdi>
                    </span>
                  ) : null}
                </span>
              </label>
            ) : null}
            {editableUpstream && selected ? (
              <Field
                error={catalogTextError(t, names[entry.entry_id] ?? entry.upstream_model_id)}
                label={
                  t('common.connections.upstreamModel') +
                  ' · ' +
                  (endpoint?.note || endpoint?.base_url || entry.entry_id) +
                  (distinguishKeys ? ' · #' + key.id : '')
                }
              >
                {(props) => (
                  <input
                    {...props}
                    value={names[entry.entry_id] ?? entry.upstream_model_id}
                    disabled={locked}
                    onChange={(event) => {
                      setEdited(true);
                      setNames((previous) => ({
                        ...previous,
                        [entry.entry_id]: event.target.value,
                      }));
                    }}
                  />
                )}
              </Field>
            ) : null}
            {key && selected ? (
              <NativeServicesField
                options={key.native_services ?? []}
                value={selected}
                onChange={(value) => {
                  setEdited(true);
                  setServices((previous) => ({ ...previous, [entry.entry_id]: value }));
                }}
                disabled={locked}
              />
            ) : !key ? (
              <p className="nb-sub">{t('common.connections.authorizeEntryFirst')}</p>
            ) : null}
          </div>
        );
      })}
      {!model ? (
        <>
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={locked}
            onClick={() => {
              setExisting((value) => !value);
              operation.reset();
            }}
          >
            {t(
              existing
                ? 'common.connections.createPersonalModel'
                : 'common.connections.existingModel',
            )}
          </button>
          {existing ? (
            <ConnectionResourceList
              embedded
              accountId={accountId}
              scope={identity}
              listType="mapping-existing-models"
              searchLimit={512}
              title={t('common.connections.existingModel')}
              emptyDescription={t('common.connections.noExistingModel')}
              searchLabel={t('common.connections.personalModelSearch')}
              load={(window, q, signal) => listModelsPage(window, signal, { q })}
              rowKey={(row) => row.id}
              columns={[
                {
                  key: 'name',
                  cell: 'title',
                  header: t('common.connections.model'),
                  render: (row) => (
                    <>
                      <bdi className="core-mono">{row.full_name}</bdi>
                      {row.browse?.preview.length ? (
                        <PreviewSources preview={row.browse.preview} />
                      ) : null}
                    </>
                  ),
                },
                {
                  key: 'select',
                  cell: 'action',
                  header: t('common.connections.actions'),
                  render: (row) => (
                    <button
                      type="button"
                      className="nb-btn nb-btn--secondary"
                      disabled={locked}
                      onClick={() => {
                        operation.reset();
                        setModel(row);
                      }}
                    >
                      {t('common.connections.select')}
                    </button>
                  ),
                },
              ]}
            />
          ) : (
            <>
              {!compact ? (
                <>
                  <Field label={t('common.connections.provider')} error={prefixError}>
                    {(props) => (
                      <input
                        {...props}
                        value={provider}
                        disabled={locked}
                        onChange={(event) => {
                          setEdited(true);
                          setEditedParts({ provider: event.target.value, model: name });
                        }}
                      />
                    )}
                  </Field>
                  <Field label={t('common.connections.model')} error={modelError}>
                    {(props) => (
                      <input
                        {...props}
                        value={name}
                        disabled={locked}
                        onChange={(event) => {
                          setEdited(true);
                          setEditedParts({ provider, model: event.target.value });
                        }}
                      />
                    )}
                  </Field>
                </>
              ) : null}
              <ModelTypesField
                value={types}
                onChange={(value) => {
                  setEdited(true);
                  setTypes(value);
                }}
                disabled={locked}
              />
            </>
          )}
        </>
      ) : direct ? null : existing ? (
        <Note
          action={
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={locked}
              onClick={() => {
                setModel(null);
                setConflictSources(undefined);
                setReadError(undefined);
                operation.reset();
              }}
            >
              {t('common.connections.changePersonalModel')}
            </button>
          }
        >
          {t('common.connections.selectedPersonalModel', { name: model.full_name })}
        </Note>
      ) : (
        <Note>{t('common.connections.modelSaved', { name: model.full_name })}</Note>
      )}
    </div>
  );
  const onNameChange = (value: string) => {
    setEdited(true);
    if (compact) setTypedName(value);
    else setEditedParts(splitCallName(value, provider));
    if (operation.outcome === 'conflict') operation.reset();
  };
  const collision = direct && model ? model : plan?.existing;
  const choose = (next: RouteModel | null) => {
    setModel(next);
    setDirect(Boolean(next));
    setConflictSources(undefined);
    setReadError(undefined);
    operation.reset();
  };
  return (
    <div className="nb-stack nb-stack--sm">
      {standalone.error ? (
        <CoreErrorPanel compact error={standalone.error} onRetry={standalone.refresh} />
      ) : null}
      {!existing && (!model || direct) && compact ? (
        <CallNamePreview
          value={fullName}
          error={nameError}
          suggested={suggestion}
          disabled={locked}
          match={collision ?? undefined}
          attached={direct}
          sources={sources}
          onChange={onNameChange}
          onAttach={choose}
        />
      ) : compact && model ? (
        <RoutePreview
          name={<bdi className="core-mono">{model.full_name}</bdi>}
          existing={existing ? model : undefined}
          adding={existing}
          sources={sources}
        />
      ) : null}
      {!compact && !existing && (!model || direct) && collision ? (
        <Note
          action={
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={locked}
              onClick={() => choose(direct ? null : collision)}
            >
              {t(direct ? 'user.models.keepSeparate' : 'user.models.attachExisting')}
            </button>
          }
        >
          {t('user.models.inUse', { name: collision.full_name })}
          <RoutePreview
            name={<bdi className="core-mono">{collision.full_name}</bdi>}
            existing={collision}
            sources={direct ? sources : undefined}
            adding
          />
        </Note>
      ) : null}
      {compact ? (
        <div className="connection-model-actions">
          <Fold
            plain
            title={t('user.models.routeOptions')}
            open={optionsOpen}
            onOpenChange={compact.toggle}
            meta={missing && !nameError && !duplicateSource ? missing : undefined}
            lazy
          >
            {options}
          </Fold>
          {compact.remove}
        </div>
      ) : (
        options
      )}
      {!compact && !model && !existing && !prefixError && !modelError && nameError ? (
        <Note tone="warn">
          {nameError}{' '}
          {suggestion ? (
            <button
              type="button"
              className="nb-btn nb-btn--secondary nb-btn--sm"
              disabled={locked}
              onClick={() => onNameChange(suggestion)}
            >
              {t('user.models.useSuggestion', { name: suggestion })}
            </button>
          ) : null}
        </Note>
      ) : null}
      {duplicateSource ? <Note tone="warn">{t('user.models.sourceAlreadyAdded')}</Note> : null}
      {readError ? (
        <CoreErrorPanel compact error={readError} onRetry={() => void reviewCurrent()} />
      ) : null}
      {unavailable ? <Note tone="warn">{t('user.services.catalogModelMissing')}</Note> : null}
      {operation.outcome === 'conflict' && duplicateSource ? null : (
        <ConnectionOperationNotice
          operation={operation}
          showSaved={false}
          errorTitle={t('user.services.mappingError', { name: mapping.model_id })}
        />
      )}
      {operation.outcome === 'conflict' && model && catalogEntry && !duplicateSource ? (
        <Note tone="warn">{t('user.services.selectionChanged')}</Note>
      ) : null}
      {(operation.outcome === 'conflict' || unavailable) && model ? (
        <button
          type="button"
          className="nb-btn nb-btn--secondary"
          disabled={locked}
          aria-busy={reviewing}
          onClick={() => void reviewCurrent()}
        >
          {catalogEntry
            ? t('user.services.checkSourceAgain')
            : t('common.connections.useCurrentRevision')}
        </button>
      ) : null}
      {!compact || (optionsOpen && compact.individual) ? (
        <button
          type="button"
          className={compact ? 'nb-btn nb-btn--secondary' : 'nb-btn nb-btn--primary'}
          disabled={locked || !ready}
          onClick={() => void save()}
        >
          {actionLabel(t('common.connections.saveMapping'))}
        </button>
      ) : null}
    </div>
  );
}
