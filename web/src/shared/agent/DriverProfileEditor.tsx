import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { keepsSettingsEditor } from './settingsNavigation';
import { SuggestInput } from '@shared/components/ui/SuggestInput';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { driverTextErrors } from './driverText';
import { useDriverNumbers } from './useDriverNumbers';
import { useDriverReview } from './useDriverReview';
import { SettingsReview } from './SettingsReview';
import type { SettingChoice } from './settingsRevision';
import { useTranslation } from 'react-i18next';
import { Button, Field, Fields, FormActions, Fold, Note } from '@shared/components/ui';
import { useOperation } from '@shared/operations/useOperation';
import { agentRoot } from './api';
import { AgentError, AgentTime } from './AgentParts';
import { ReasoningEffortField } from './ReasoningEffortField';
import {
  changeProvider,
  driverLabel,
  deleteProfile,
  discoverProfileModels,
  newProfile,
  profileUpdate,
  saveProfile,
  type DriverConfiguration,
  type DriverProfile,
  type DriverProvider,
  type ProfileUpdate,
} from './driversApi';
import type { ReloadDrivers } from './DriverPanel';

type Intent =
  | { action: 'save'; id: string | null; input: ProfileUpdate; previousIDs: string[] }
  | { action: 'delete'; id: string; revision: string };

export type SourcePhase = 'ready' | 'dirty' | 'working' | 'uncertain';

export function DriverProfileEditor({
  editorRef,
  onPhase,
  onGone,
  initial,
  config,
  account,
  reload,
  stale,
  onProfile,
  onDeleted,
  onSelect,
  onDismiss,
}: {
  editorRef: (node: HTMLFormElement | null) => void;
  onPhase: (phase: SourcePhase, base: DriverProfile) => void;
  onGone: () => void;
  initial: DriverProfile;
  config: DriverConfiguration;
  account: string;
  reload: ReloadDrivers;
  stale: boolean;
  onProfile: (value: DriverProfile) => void;
  onDeleted: (value: DriverProfile) => void;
  onSelect: (value: DriverProfile) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const [base, setBase] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const numbers = useDriverNumbers(draft.settings);
  const text = driverTextErrors(t, draft.settings, draft.name);
  const invalid = numbers.invalid || text.invalid;
  const [extra, setExtra] = useState(
    JSON.stringify(initial.settings.extra_parameters ?? {}, null, 2),
  );
  const [key, setKey] = useState<string | undefined>();
  const [models, setModels] = useState<string[]>([]);
  const [modelsAt, setModelsAt] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [current, setCurrent] = useState<DriverProfile | null>(null);
  const [candidates, setCandidates] = useState<DriverProfile[]>([]);
  const [deleting, setDeleting] = useState(false);
  const bound =
    Boolean(base.id) && config.bindings.some((binding) => binding.driver_id === base.id);
  const missing = Boolean(base.id) && !config.profiles.some((profile) => profile.id === base.id);
  const retainsKey =
    !missing && base.settings.has_key && base.settings.provider === draft.settings.provider;
  if (deleting && (bound || missing)) setDeleting(false);
  if (missing && key !== undefined) setKey(undefined);
  const keyRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (missing) keyRef.current = undefined;
  }, [missing]);
  const root = agentRoot('admin', account);
  const review = useDriverReview(base.settings, draft.settings, {
    edits: numbers.edits,
    extra,
    keyEdited: key !== undefined,
    name: { before: base.name, mine: draft.name },
  });
  const discover = useOperation<string, never, string[]>({
    authorityRoot: root,
    execute: async (id, _secret, _operationKey, context) => {
      const value = await discoverProfileModels(id, context.signal);
      context.commit(() => {
        setModels(value);
        setModelsAt(Date.now());
      });
      return value;
    },
    reconcile: () => undefined,
  });
  const discardModels = () => {
    discover.cancel();
    discover.reset();
    setModels([]);
    setModelsAt(null);
  };
  const clearReview = (keepCatalogue = false) => {
    setCurrent(null);
    setCandidates([]);
    setDeleting(false);
    setError(null);
    if (!keepCatalogue) discardModels();
  };
  const update = (saved: DriverProfile, choice?: SettingChoice) => {
    const merged = review.merge(saved.settings, saved.name, choice);
    setBase(saved);
    setDraft({ ...saved, name: merged.name ?? saved.name, settings: merged.values });
    numbers.setEdits(merged.edits);
    setExtra(merged.extra);
    if (merged.clearKey) {
      setKey(undefined);
      keyRef.current = undefined;
    }
    clearReview();
  };
  const accept = (value: DriverProfile, keepCatalogue = false) => {
    setBase(value);
    setDraft(value);
    numbers.setEdits({});
    setExtra(JSON.stringify(value.settings.extra_parameters ?? {}, null, 2));
    setKey(undefined);
    keyRef.current = undefined;
    review.reset();
    clearReview(keepCatalogue);
  };
  const save = useOperation<Intent, string, DriverProfile | null>({
    authorityRoot: root,
    clearSecrets: () => {
      keyRef.current = undefined;
      setKey(undefined);
    },
    execute: async (intent, secret, _operationKey, context) => {
      if (intent.action === 'delete') {
        await deleteProfile(intent.id, intent.revision, context.signal);
        return null;
      }
      const value = await saveProfile(
        intent.id,
        {
          ...intent.input,
          ...(secret === undefined ? {} : { api_key: secret }),
        },
        context.signal,
      );
      context.commit(() => {
        // A preference-only save is independent of the catalogue. If the
        // follow-up discovery fails, keep the last list from this connection.
        const sameSource =
          value.id === base.id &&
          secret === undefined &&
          base.settings.provider === value.settings.provider &&
          base.settings.base_url === value.settings.base_url &&
          base.settings.has_key === value.settings.has_key &&
          base.settings.connection_revision === value.settings.connection_revision;
        accept(value, sameSource);
        onProfile(value);
      });
      return value;
    },
    reconcile: async (intent, failure, context) => {
      if (intent.action === 'delete' && !failure) {
        // The DELETE response is conclusive even if refreshing the list fails.
        context.commit(() => onDeleted(base));
        return;
      }
      const latest = await reload(context);
      context.commit(() => {
        if (!failure) return;
        setDeleting(false);
        if (intent.action === 'delete' || intent.id)
          setCurrent(latest.profiles.find((profile) => profile.id === intent.id) ?? null);
        else
          setCandidates(
            latest.profiles.filter(
              (profile) =>
                !intent.previousIDs.includes(profile.id) &&
                profile.name === intent.input.name &&
                profile.settings.provider === intent.input.settings.provider,
            ),
          );
      });
      if (
        intent.action === 'delete' &&
        !latest.profiles.some((profile) => profile.id === intent.id)
      ) {
        context.commit(onGone);
        return { operationConfirmed: true };
      }
    },
  });
  const read = useOperation<string, never, void>({
    authorityRoot: root,
    execute: async (id, _secret, _operationKey, context) => {
      const latest = await reload(context);
      context.commit(() => {
        const saved = latest.profiles.find((profile) => profile.id === id);
        if (saved) {
          update(saved);
          save.reset();
        }
      });
    },
    reconcile: () => undefined,
  });
  const unresolved = save.outcome === 'unknown' || save.outcome === 'conflict';
  const busy = stale || save.isPending || save.isChecking || read.isPending;
  const blocked = busy || missing || unresolved || !!current || review.blocked;
  const dirty =
    key !== undefined ||
    invalid ||
    JSON.stringify({ ...draft, settings: numbers.values }) !== JSON.stringify(base) ||
    extra !== JSON.stringify(base.settings.extra_parameters ?? {}, null, 2);
  const phase: SourcePhase =
    save.isPending || save.isChecking || read.isPending
      ? 'working'
      : save.outcome === 'unknown'
        ? 'uncertain'
        : dirty || review.blocked || unresolved || current
          ? 'dirty'
          : 'ready';
  useLayoutEffect(() => {
    onPhase(phase, base);
  }, [phase, base, onPhase]);
  const field = <K extends keyof DriverProfile['settings']>(
    name: K,
    value: DriverProfile['settings'][K],
  ) => {
    setDraft({ ...draft, settings: { ...draft.settings, [name]: value } });
  };
  const write = async () => {
    setDeleting(false);
    const parsed: unknown = JSON.parse(extra);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error(t('common.agent.extraObject'));
    const input = profileUpdate(
      { ...draft, settings: { ...numbers.values, revision: base.settings.revision } },
      parsed as Record<string, unknown>,
    );
    const secret = keyRef.current;
    return save.run(
      {
        action: 'save',
        id: base.id || null,
        input,
        previousIDs: config.profiles.map((profile) => profile.id),
      },
      secret,
    );
  };
  const runSave = () => {
    if (invalid || blocked) return;
    setError(null);
    void write().catch(setError);
  };
  const loadModels = async () => {
    if (invalid || blocked || discover.isPending) return;
    setError(null);
    try {
      const value = dirty || !base.id ? await write() : base;
      if (value) await discover.run(value.id).catch(() => undefined);
    } catch (failure) {
      setError(failure);
    }
  };
  const reuseDraft = () => {
    const fresh = newProfile();
    setBase(fresh);
    setDraft({
      ...draft,
      id: '',
      settings: {
        ...draft.settings,
        revision: '0',
        driver_id: '',
        has_key: false,
        connection_revision: undefined,
      },
    });
    setKey(undefined);
    keyRef.current = undefined;
    clearReview();
    review.reset();
    save.reset();
    read.reset();
    onProfile(fresh);
  };
  return (
    <form
      className="nb-stack agent-source-editor"
      ref={editorRef}
      data-page-results=""
      tabIndex={-1}
      aria-label={t('common.agent.drivers.editSource')}
      onSubmit={(event) => {
        event.preventDefault();
        runSave();
      }}
    >
      <DraftLeaveGuard
        dirty={dirty || save.isPending || unresolved || review.blocked || !!current}
        allowNavigation={keepsSettingsEditor}
      />
      <h3>
        <bdi>{base.id ? driverLabel(base) : t('common.agent.drivers.addSource')}</bdi>
      </h3>
      {missing && (
        <Note tone="warn">
          <p>{t('common.agent.drivers.absentSource')}</p>
          <div className="nb-actions">
            <Button type="button" disabled={busy} onClick={reuseDraft}>
              {t('common.agent.drivers.reuseDraft')}
            </Button>
            <Button type="button" disabled={busy} onClick={onDismiss}>
              {t('common.close')}
            </Button>
          </div>
        </Note>
      )}
      <fieldset disabled={busy || missing} className="nb-stack">
        <Fields>
          <Field label={t('common.agent.drivers.name')} error={text.nameError}>
            {(props) => (
              <input
                {...props}
                value={draft.name}
                required
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            )}
          </Field>
          <Field label={t('common.agent.drivers.provider')}>
            {(props) => (
              <select
                {...props}
                value={draft.settings.provider}
                onChange={(event) => {
                  discardModels();
                  const provider = event.target.value as DriverProvider;
                  setDraft({
                    ...draft,
                    name: ['Chat Completions API', 'Responses API', 'ChatGPT', 'Codex'].includes(
                      draft.name,
                    )
                      ? provider === 'codex'
                        ? 'Codex'
                        : provider === 'chatgpt'
                          ? 'ChatGPT'
                          : provider === 'responses'
                            ? 'Responses API'
                            : 'Chat Completions API'
                      : draft.name,
                    settings: changeProvider(draft.settings, provider),
                  });
                  numbers.setEdits(
                    ({ context_window, output_reserve_tokens, timeout_seconds }) => ({
                      context_window,
                      output_reserve_tokens,
                      timeout_seconds,
                    }),
                  );
                  setKey(undefined);
                  keyRef.current = undefined;
                  setExtra('{}');
                }}
              >
                <option value="chat_completions">Chat Completions API</option>
                <option value="responses">Responses API</option>
                <option value="chatgpt">ChatGPT</option>
                <option value="codex">Codex</option>
              </select>
            )}
          </Field>
          {draft.settings.provider !== 'chatgpt' && draft.settings.provider !== 'codex' ? (
            <>
              <Field label={t('common.connections.entryURL')} size="long">
                {(props) => (
                  <input
                    {...props}
                    type="url"
                    value={draft.settings.base_url}
                    required
                    onChange={(event) => {
                      discardModels();
                      field('base_url', event.target.value);
                    }}
                  />
                )}
              </Field>
              <Field
                label={t('common.connections.secret')}
                size="long"
                help={t(retainsKey ? 'common.agent.secretKeep' : 'common.agent.secretNew')}
              >
                {(props) => (
                  <input
                    {...props}
                    type="password"
                    autoComplete="new-password"
                    value={key ?? ''}
                    onChange={(event) => {
                      discardModels();
                      const value = event.target.value || undefined;
                      setKey(value);
                      keyRef.current = value;
                    }}
                  />
                )}
              </Field>
              {retainsKey ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    discardModels();
                    const value = key === '' ? undefined : '';
                    setKey(value);
                    keyRef.current = value;
                  }}
                >
                  {t(key === '' ? 'common.agent.keepSecret' : 'common.agent.removeSecret')}
                </Button>
              ) : null}
              {key === '' ? <Note tone="warn">{t('common.agent.secretRemoval')}</Note> : null}
            </>
          ) : (
            <Note>
              {t(
                draft.settings.provider === 'codex'
                  ? 'common.agent.codex.sourceHelp'
                  : 'common.agent.drivers.chatgptSourceHelp',
              )}
            </Note>
          )}
          <Field
            label={t('common.connections.model')}
            error={text.modelError}
            help={t('common.agent.drivers.modelHelp')}
          >
            {(props) => (
              <SuggestInput
                disabled={busy || missing}
                {...props}
                suggestions={models}
                value={draft.settings.model}
                onChange={(value) => field('model', value)}
              />
            )}
          </Field>
          <ReasoningEffortField
            provider={draft.settings.provider}
            value={extra}
            onChange={setExtra}
            disabled={busy || missing}
          />
        </Fields>
        <FormActions>
          <Button
            type="button"
            variant="secondary"
            disabled={blocked || discover.isPending || invalid}
            onClick={(event) => {
              if (event.currentTarget.form?.reportValidity()) void loadModels();
            }}
          >
            {t(
              discover.isPending
                ? 'common.agent.quota.refreshing'
                : dirty || !base.id
                  ? 'common.agent.saveAndDiscover'
                  : 'common.agent.discoverModels',
            )}
          </Button>
        </FormActions>
        {discover.isPending ? (
          <Button type="button" onClick={discover.cancel}>
            {t('common.cancel')}
          </Button>
        ) : null}
        {modelsAt ? (
          <p className="nb-small nb-muted">
            {t('common.agent.quota.catalogueUpdated', { count: models.length })}{' '}
            <AgentTime value={modelsAt} />
            {discover.error ? <> · {t('common.agent.quota.stale')}</> : null}
          </p>
        ) : null}
        {discover.error ? (
          <AgentError
            error={discover.error}
            retryLabel={t('common.agent.drivers.retryCatalogue')}
            onRetry={
              blocked || discover.isPending || !base.id
                ? undefined
                : () => void discover.run(base.id).catch(() => undefined)
            }
          />
        ) : null}
        <Fold title={t('common.agent.advanced')} summary={numbers.summary}>
          <Fields>
            {numbers.field('context_window', t('common.agent.drivers.contextHelp'))}
            {numbers.field('output_reserve_tokens', t('common.agent.drivers.reserveHelp'))}
            {draft.settings.provider !== 'chatgpt' && draft.settings.provider !== 'codex' ? (
              <>
                {numbers.field('max_output_tokens', t('common.agent.drivers.outputHelp'))}
                {draft.settings.provider === 'chat_completions' ? (
                  <Field label={t('common.agent.tokenParameter')} size="short">
                    {(props) => (
                      <select
                        {...props}
                        value={draft.settings.output_token_parameter}
                        onChange={(event) => field('output_token_parameter', event.target.value)}
                      >
                        <option value="max_tokens">max_tokens</option>
                        <option value="max_completion_tokens">max_completion_tokens</option>
                      </select>
                    )}
                  </Field>
                ) : null}
                {numbers.field('temperature')}
                {numbers.field('top_p')}
              </>
            ) : null}
            {numbers.field('timeout_seconds')}
            <Field
              label={t('common.agent.extraParameters')}
              size="long"
              help={t(
                draft.settings.provider === 'chat_completions'
                  ? 'common.agent.extraHelp'
                  : 'common.agent.drivers.responsesExtraHelp',
              )}
            >
              {(props) => (
                <textarea
                  {...props}
                  rows={5}
                  spellCheck={false}
                  value={extra}
                  onChange={(event) => setExtra(event.target.value)}
                />
              )}
            </Field>
          </Fields>
        </Fold>
        <SettingsReview {...review.fields} choose={(choice) => update(base, choice)} />
        {review.compared && !missing && !unresolved && (
          <Note>{t(dirty ? 'common.keyLimits.compared' : 'common.keyLimits.matched')}</Note>
        )}
        <FormActions>
          <Button type="submit" variant="primary" disabled={blocked || invalid}>
            {t('common.save')}
          </Button>
          {base.id ? (
            <Button
              type="button"
              onClick={() => {
                setDeleting(false);
                void read.run(base.id).catch(() => undefined);
              }}
            >
              {t('common.agent.loadCurrent')}
            </Button>
          ) : null}
          <Button
            type="button"
            disabled={unresolved || !!current}
            onClick={() => {
              accept(base);
              save.reset();
              setError(null);
            }}
          >
            {t('common.agent.restoreSaved')}
          </Button>
          <Button type="button" onClick={onDismiss}>
            {t('common.close')}
          </Button>
          {base.id ? (
            <Button
              type="button"
              variant="danger-outline"
              disabled={blocked || bound}
              onClick={() => setDeleting(true)}
            >
              {t('common.connections.delete')}
            </Button>
          ) : null}
        </FormActions>
        {bound && <p className="nb-small nb-muted">{t('common.agent.drivers.assignedSource')}</p>}
        {deleting && !bound ? (
          <Note tone="warn">
            <p>{t('common.agent.drivers.deleteHelp', { name: driverLabel(base) })}</p>
            <div className="nb-actions">
              <Button
                type="button"
                variant="danger"
                disabled={blocked}
                onClick={() => {
                  setDeleting(false);
                  void save
                    .run({ action: 'delete', id: base.id, revision: base.settings.revision })
                    .catch(() => undefined);
                }}
              >
                {t('common.connections.delete')}
              </Button>
              <Button type="button" onClick={() => setDeleting(false)}>
                {t('common.cancel')}
              </Button>
            </div>
          </Note>
        ) : null}
        {save.error ? <AgentError error={save.error} /> : null}
        {save.refreshError ? (
          <AgentError
            error={save.refreshError}
            retryLabel={t(
              save.isSuccess
                ? 'common.agent.drivers.reloadList'
                : 'common.agent.drivers.checkStatus',
            )}
            onRetry={() => void (save.isSuccess ? save.refresh() : save.check())}
          />
        ) : null}
        {error ? <AgentError error={error} /> : null}
        {read.error ? <AgentError error={read.error} /> : null}
        {unresolved ? (
          <Note tone="warn">
            <p>{t('common.agent.drivers.writeUncertain')}</p>
            {!save.refreshError && (
              <Button type="button" onClick={() => void save.check()}>
                {t('common.agent.drivers.checkStatus')}
              </Button>
            )}
          </Note>
        ) : null}
        {current ? (
          <Note>
            <p>
              {t('common.agent.drivers.currentRevision', { revision: current.settings.revision })}
            </p>
            <div className="nb-actions">
              <Button
                type="button"
                onClick={() => {
                  update(current);
                  save.reset();
                }}
              >
                {t('common.agent.keepDraft')}
              </Button>
              <Button
                type="button"
                onClick={() => {
                  accept(current);
                  save.reset();
                }}
              >
                {t('common.agent.restoreSaved')}
              </Button>
            </div>
          </Note>
        ) : null}
        {candidates.length ? (
          <Note>
            <p>{t('common.agent.drivers.creationCandidates')}</p>
            {candidates.map((candidate) => (
              <Button key={candidate.id} type="button" onClick={() => onSelect(candidate)}>
                {candidate.name} · {candidate.id}
              </Button>
            ))}
          </Note>
        ) : null}
        {save.isSuccess && !dirty && !missing ? (
          <Note tone="ok">{t('common.outcome.saved')}</Note>
        ) : null}
      </fieldset>
    </form>
  );
}
