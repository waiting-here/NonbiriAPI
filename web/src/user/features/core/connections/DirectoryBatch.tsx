import { NativeServicesField } from '@shared/components/NativeServicesField';
import { actionLabel } from '@shared/components/actionLabel';
import type { NativeService } from '@shared/nativeServices';
import { useQueryClient } from '@tanstack/react-query';
import { invalidateConnectionResources } from '../queries';
import { useCoreCopy } from '../copy';
import { personalNameError } from '../catalogInput';
import { CoreErrorPanel } from '../components';
import { proposedName, useModelNameChecks } from './modelNames';
import { Link } from 'react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, Fold, Note } from '@shared/components/ui';
import { ModelTypesField } from '@shared/components/ModelTypesField';
import type { ModelType } from '@shared/modelTypes';
import type { Endpoint, EndpointKey } from '../types';
import type { DiscoveryModel } from './types';
import { ManualCatalog } from './ManualCatalog';
import { PresetModelRow, type MappingSaveState } from './PresetModels';
export function DirectoryBatch({
  accountId,
  rows,
  initialTarget,
  onLockChange,
  onRemove,
}: {
  onLockChange?: (locked: boolean) => void;
  onRemove?: (id: string) => void;
  accountId: string;
  rows: DiscoveryModel[];
  initialTarget?: { entry: Endpoint; key: EndpointKey };
}) {
  const { t } = useTranslation();
  const { t: coreText } = useCoreCopy();
  const [entries, setEntries] = useState<Record<string, Endpoint>>(() =>
    initialTarget ? { [initialTarget.key.id]: initialTarget.entry } : {},
  );
  const [grants, setGrants] = useState<Record<string, EndpointKey>>(() =>
    initialTarget ? { [initialTarget.key.id]: initialTarget.key } : {},
  );
  const [states, setStates] = useState<Record<string, MappingSaveState>>({});
  const saves = useRef<Record<string, () => Promise<boolean>>>({});
  const client = useQueryClient();
  const savingBatch = useRef(false);
  const progress = useRef<HTMLParagraphElement>(null);
  const result = useRef<{ button: HTMLButtonElement; stoppedAt?: string } | null>(null);
  const bindingSteps = useRef(new Map<string, string>());
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState<Set<string>>(() => new Set());
  // Saving collapses completed rows and expands the first unfinished one. Wait
  // for that layout before revealing the result, unless the user moved on.
  useEffect(() => {
    const pending = result.current;
    if (busy || !pending) return;
    const frame = requestAnimationFrame(() => {
      result.current = null;
      if (
        !progress.current ||
        (document.activeElement !== document.body && document.activeElement !== pending.button)
      )
        return;
      const issue = pending.stoppedAt
        ? document
            .getElementById('mapping-' + pending.stoppedAt)
            ?.querySelector<HTMLElement>('[role="alert"]')
        : null;
      const target = issue ?? progress.current;
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [busy, attempted]);
  const availableServices = [
    ...new Set(Object.values(grants).flatMap((key) => key.native_services ?? [])),
  ];
  const [bulk, setBulk] = useState({
    provider: '',
    types: [] as ModelType[],
    services: [] as NativeService[],
    generation: 0,
  });
  const onState = useCallback((id: string, state: MappingSaveState) => {
    setStates((previous) => {
      const old = previous[id];
      return old?.ready === state.ready &&
        old?.complete === state.complete &&
        old?.locked === state.locked &&
        old.missing === state.missing &&
        old.draft.provider === state.draft.provider &&
        old.draft.model === state.draft.model
        ? previous
        : { ...previous, [id]: state };
    });
  }, []);
  const register = useCallback((id: string, save: () => Promise<boolean>) => {
    saves.current[id] = save;
    return () => {
      delete saves.current[id];
    };
  }, []);
  const [expansions, setExpansions] = useState<Record<string, boolean>>({});
  const checks = useModelNameChecks(
    accountId,
    Object.keys(grants).length
      ? rows.map(
          (row) => states[row.id]?.draft ?? proposedName(row.provider, row.upstream_model_id),
        )
      : [],
  );
  const remaining = rows.filter((row) => !states[row.id]?.complete);
  const incomplete = remaining.filter((row) => !states[row.id]?.ready);
  const locked = busy || rows.some((row) => states[row.id]?.locked);
  useEffect(() => {
    onLockChange?.(locked);
    return () => onLockChange?.(false);
  }, [locked, onLockChange]);

  return (
    <div className="nb-stack model-directory">
      {!initialTarget ? (
        <Fold lazy title={t('common.connections.chooseEntry')}>
          <Note>{t('common.connections.batchTargetHelp')}</Note>
          <ManualCatalog
            disabled={locked}
            pickedKeys={grants}
            accountId={accountId}
            onPick={(entry, key) => {
              setEntries((previous) => ({ ...previous, [key.id]: entry }));
              setGrants((previous) => ({ ...previous, [key.id]: key }));
            }}
          />
        </Fold>
      ) : null}
      <BatchDefaults
        visible={rows.length > 1}
        locked={locked}
        availableServices={availableServices}
        onApply={(value) =>
          setBulk((previous) => ({ ...value, generation: previous.generation + 1 }))
        }
      />
      {checks.error ? (
        <CoreErrorPanel compact error={checks.error} onRetry={checks.refresh} />
      ) : null}
      <fieldset disabled={busy} className="nb-stack connection-model-batch">
        {rows.map((row, index) => {
          const compact = Boolean(initialTarget);
          const open = expansions[row.id] ?? (!compact && rows.length <= 5);
          const toggle = (value: boolean) =>
            setExpansions((current) => ({ ...current, [row.id]: value }));
          const state = states[row.id];
          const remove =
            onRemove && !state?.complete ? (
              <button
                type="button"
                className="nb-btn nb-btn--ghost nb-btn--sm connection-model-remove"
                aria-label={t('user.models.removeSelection', { name: row.upstream_model_id })}
                disabled={locked}
                onClick={() => onRemove(row.id)}
              >
                {coreText('common.remove')}
              </button>
            ) : null;
          const settings = (
            <PresetModelRow
              accountId={accountId}
              collapsed={!compact && !open}
              rowId={row.id}
              initialProvider={row.provider}
              bulk={bulk}
              catalogEntry={row.catalogEntry}
              editableUpstream
              grantsByEntry
              onState={onState}
              register={register}
              mapping={{
                model_id: row.upstream_model_id,
                entries: Object.keys(grants).map((id) => ({
                  entry_id: id,
                  upstream_model_id: row.upstream_model_id,
                  native_services: row.needs_service_selection ? [] : row.native_services,
                })),
              }}
              entries={entries}
              grants={grants}
              check={checks.data?.[index]}
              checking={checks.pending}
              onNameConflict={checks.refresh}
              savingBatch={savingBatch}
              bindingSteps={bindingSteps}
              compact={
                compact
                  ? {
                      open: rows.length <= 3 ? expansions[row.id] : open,
                      toggle,
                      individual: rows.length > 1,
                      remove,
                    }
                  : undefined
              }
            />
          );
          return (
            <div
              key={row.id}
              id={'mapping-' + row.id}
              role="group"
              aria-label={row.upstream_model_id}
              className="connection-model-row"
            >
              {compact ? (
                settings
              ) : (
                <Fold
                  title={row.upstream_model_id}
                  open={open}
                  onOpenChange={toggle}
                  meta={
                    state?.complete && !open
                      ? t('common.connections.mappingSaved')
                      : state?.missing && !state.complete
                        ? `${t('user.services.mappingIncomplete')} · ${state.missing}`
                        : undefined
                  }
                >
                  {settings}
                </Fold>
              )}
              {!compact ? remove : null}
            </div>
          );
        })}
      </fieldset>
      {rows.some((row) => attempted.has(row.id)) ? (
        <p role="status" tabIndex={-1} ref={progress}>
          {t('user.services.batchProgress', {
            saved: rows.length - remaining.length,
            total: rows.length,
          })}
        </p>
      ) : null}
      {remaining.length ? (
        <>
          {checks.pending ? (
            <p className="nb-small nb-muted" role="status">
              {t('user.models.checkingNames')}
            </p>
          ) : null}
          {!checks.pending && incomplete.length > 0 && (
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              onClick={() => {
                const id = incomplete[0]!.id;
                setExpansions((previous) => ({ ...previous, [id]: true }));
                requestAnimationFrame(() => {
                  const row = document.getElementById('mapping-' + id);
                  (
                    row?.querySelector<HTMLInputElement>('input[aria-invalid="true"]') ??
                    row?.querySelector('summary')
                  )?.focus();
                  row?.scrollIntoView?.({ block: 'nearest' });
                });
              }}
            >
              {t('user.services.reviewIncompleteModels', { count: incomplete.length })}
            </button>
          )}
          <button
            type="button"
            className="nb-btn nb-btn--primary"
            disabled={locked || checks.pending || incomplete.length > 0}
            onClick={(event) => {
              const button = event.currentTarget;
              setAttempted(new Set(remaining.map((row) => row.id)));
              savingBatch.current = true;
              setBusy(true);
              void (async () => {
                let stoppedAt: string | undefined;
                try {
                  for (const row of remaining) {
                    if (!(await saves.current[row.id]?.())) {
                      stoppedAt = row.id;
                      setExpansions((current) => ({ ...current, [row.id]: true }));
                      break;
                    }
                  }
                } finally {
                  savingBatch.current = false;
                  result.current = { button, stoppedAt };
                  void invalidateConnectionResources(client, accountId);
                  setBusy(false);
                }
              })();
            }}
          >
            {t(
              remaining.some((row) => attempted.has(row.id))
                ? 'common.connections.retryUnfinishedModels'
                : 'common.connections.saveSelectedModels',
              { count: remaining.length },
            )}
          </button>
        </>
      ) : rows.length ? (
        <div className="nb-actions">
          <Link to="/models" className="nb-btn nb-btn--secondary">
            {t('user.services.viewModels')}
          </Link>
          <Link to="/keys#client" className="nb-btn nb-btn--secondary">
            {t('user.services.apiKeyLink')}
          </Link>
        </div>
      ) : null}
    </div>
  );
}

function BatchDefaults({
  visible,
  locked,
  availableServices,
  onApply,
}: {
  visible: boolean;
  locked: boolean;
  availableServices: NativeService[];
  onApply: (value: { provider: string; types: ModelType[]; services: NativeService[] }) => void;
}) {
  const { t } = useTranslation();
  const [provider, setProvider] = useState('');
  const [types, setTypes] = useState<ModelType[]>([]);
  const [services, setServices] = useState<NativeService[]>([]);
  if (!visible) return null;
  const providerError = personalNameError(t, provider, true);
  return (
    <Fold title={t('common.connections.bulkModelSettings')}>
      <Field label={t('common.connections.provider')} error={providerError}>
        {(props) => (
          <input
            {...props}
            value={provider}
            disabled={locked}
            onChange={(event) => setProvider(event.target.value)}
          />
        )}
      </Field>
      <ModelTypesField value={types} onChange={setTypes} disabled={locked} />
      {availableServices.length > 0 && (
        <NativeServicesField
          options={availableServices}
          value={services}
          onChange={setServices}
          disabled={locked}
        />
      )}
      <button
        type="button"
        className="nb-btn nb-btn--secondary"
        disabled={
          locked || Boolean(providerError) || (!provider && !types.length && !services.length)
        }
        onClick={() => onApply({ provider, types, services })}
      >
        {actionLabel(t('common.connections.applyToUnedited'))}
      </button>
    </Fold>
  );
}
