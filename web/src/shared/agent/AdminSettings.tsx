import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { keepsSettingsEditor, settingsSection } from './settingsNavigation';
import { useSearchState } from '@shared/operations/useSearchState';
import { SuggestInput } from '@shared/components/ui/SuggestInput';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { driverTextErrors } from './driverText';
import { useDriverNumbers } from './useDriverNumbers';
import { isTemporaryReadError } from '@shared/query/http';
import { useDriverReview } from './useDriverReview';
import { LoadingState } from '@shared/components/States';
import {
  captureStationSession,
  stationSessionMatches,
  StationSessionChangedError,
} from '@shared/charityManagement';
import {
  Button,
  Field,
  Fields,
  FormActions,
  Fold,
  Note,
  Panel,
  PanelBody,
  PanelHead,
  Toggle,
  Tabs,
} from '@shared/components/ui';
import {
  AGENT_TOOLS,
  agentRoot,
  discoverModels,
  getDriver,
  getSettings,
  putDriver,
  putSettings,
  type AgentSettings,
  type DriverSettings,
  type TemplateMessage,
} from './api';
import { AgentError } from './AgentParts';
import { ChatGPTConnection } from './ChatGPTConnection';
import { CodexConnection } from './CodexConnection';
import { DriverPanel } from './DriverPanel';
import { ReasoningEffortField } from './ReasoningEffortField';
import { isToolSetting, mergeAgentSettings, type SettingChoice } from './settingsRevision';
import { SettingsReview } from './SettingsReview';

const configurationLabels: Record<string, string> = {
  chat_enabled: 'common.agent.chatEnabled',
  mode: 'common.agent.autoMode',
  auto_template: 'common.agent.reviewTemplate',
  chat_template: 'common.agent.chatTemplate',
  auto_prefill: 'common.agent.reviewPrefill',
  chat_prefill: 'common.agent.chatPrefill',
  search_url: 'common.agent.searchURL',
};
const toolLabels: Record<string, string> = {
  donations: 'common.agent.tools.donations',
  donation_models: 'common.agent.tools.donation_models',
  review_history: 'common.agent.tools.review_history',
  charity_models: 'common.agent.tools.charity_models',
  charity_binding_presets: 'common.agent.tools.charity_binding_presets',
  users: 'common.agent.tools.users',
  site_status: 'common.agent.tools.site_status',
  web_search: 'common.agent.tools.web_search',
  propose_operations: 'common.agent.tools.propose_operations',
  edit_memory: 'common.agent.tools.edit_memory',
  management_history: 'common.agent.tools.management_history',
  management_catalog: 'common.agent.tools.management_catalog',
  management_read: 'common.agent.tools.management_read',
  refresh_models: 'common.agent.tools.refresh_models',
  propose_management_operation: 'common.agent.tools.propose_management_operation',
};
function useAdminRequestGuard() {
  const client = useQueryClient();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return () => {
    const snapshot = captureStationSession(client, 'admin');
    const current = () => mounted.current && stationSessionMatches(client, 'admin', snapshot);
    const assertCurrent = () => {
      if (!current()) throw new StationSessionChangedError();
    };
    return { current, assertCurrent };
  };
}
function SecretField({
  hasKey,
  value,
  onChange,
  label,
}: {
  hasKey: boolean;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  label: string;
}) {
  const { t } = useTranslation();
  return (
    <Field label={label} help={t(hasKey ? 'common.agent.secretKeep' : 'common.agent.secretNew')}>
      {(props) => (
        <div className="nb-stack nb-stack--sm">
          <input
            {...props}
            type="password"
            autoComplete="new-password"
            value={value ?? ''}
            onChange={(event) => onChange(event.target.value || undefined)}
          />
          {hasKey ? (
            <div className="nb-actions">
              <Button
                type="button"
                variant="secondary"
                onClick={() => onChange(value === '' ? undefined : '')}
              >
                {t(value === '' ? 'common.agent.keepSecret' : 'common.agent.removeSecret')}
              </Button>
              {value === '' ? <span>{t('common.agent.secretRemoval')}</span> : null}
            </div>
          ) : null}
        </div>
      )}
    </Field>
  );
}
function TemplateEditor({
  value,
  onChange,
  chat,
}: {
  value: TemplateMessage[];
  onChange: (rows: TemplateMessage[]) => void;
  chat: boolean;
}) {
  const { t } = useTranslation();
  const patch = (index: number, row: Partial<TemplateMessage>) =>
    onChange(value.map((old, i) => (i === index ? { ...old, ...row } : old)));
  const move = (index: number, offset: number) => {
    const rows = value.slice();
    [rows[index], rows[index + offset]] = [rows[index + offset]!, rows[index]!];
    onChange(rows);
  };
  return (
    <div className="nb-stack">
      <p className="nb-small nb-muted">{t('common.agent.templateHelp')}</p>
      <ol className="agent-template-list">
        {value.map((row, index) => (
          <li key={index}>
            <div className="agent-template-row">
              {row.content === '{{conversation}}' ? (
                <strong>{t('common.agent.conversationNode')}</strong>
              ) : (
                <Field label={t('common.agent.messageRole')}>
                  {(props) => (
                    <select
                      {...props}
                      value={row.role}
                      onChange={(event) =>
                        patch(index, { role: event.target.value as TemplateMessage['role'] })
                      }
                    >
                      {(['system', 'user', 'assistant'] as const).map((role) => (
                        <option key={role} value={role}>
                          {t(
                            {
                              system: 'common.agent.roles.system',
                              user: 'common.agent.templateUser',
                              assistant: 'common.agent.roles.assistant',
                            }[role],
                          )}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
              )}
              <div className="nb-actions">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  {t('common.connections.moveUp')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={index === value.length - 1}
                  onClick={() => move(index, 1)}
                >
                  {t('common.connections.moveDown')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => onChange(value.filter((_, i) => i !== index))}
                >
                  {t('common.remove')}
                </Button>
              </div>
            </div>
            {row.content === '{{conversation}}' ? (
              <p className="nb-small nb-muted">{t('common.agent.conversationNodeHelp')}</p>
            ) : (
              <>
                <Field label={t('common.agent.templateContent')}>
                  {(props) => (
                    <textarea
                      {...props}
                      rows={3}
                      value={row.content}
                      readOnly={row.content === '{{conversation}}'}
                      onChange={(event) => patch(index, { content: event.target.value })}
                    />
                  )}
                </Field>
                <div className="nb-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => patch(index, { content: row.content + '\n{{memory}}' })}
                  >
                    {t('common.agent.insertMemory')}
                  </Button>
                  {chat ? (
                    <>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() =>
                          patch(index, { content: row.content + '\n{{interlocutor}}' })
                        }
                      >
                        {t('common.agent.insertInterlocutor')}
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() =>
                          patch(index, { content: row.content + '\n{{personal_memory}}' })
                        }
                      >
                        {t('common.agent.insertPersonalMemory')}
                      </Button>
                    </>
                  ) : null}
                  {!chat ? (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => patch(index, { content: row.content + '\n{{intelligence}}' })}
                    >
                      {t('common.agent.insertIntelligence')}
                    </Button>
                  ) : null}
                </div>
              </>
            )}
          </li>
        ))}
      </ol>
      <div className="nb-actions">
        <Button
          type="button"
          variant="secondary"
          onClick={() => onChange([...value, { role: 'system', content: '' }])}
        >
          {t('common.agent.addMessage')}
        </Button>
        {chat && !value.some((row) => row.content === '{{conversation}}') ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => onChange([...value, { role: 'user', content: '{{conversation}}' }])}
          >
            {t('common.agent.insertConversation')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
function DriverForm({
  initial,
  account,
  stale,
}: {
  initial: DriverSettings;
  account: string;
  stale: boolean;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const guard = useAdminRequestGuard();
  const [base, setBase] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const numbers = useDriverNumbers(draft);
  const text = driverTextErrors(t, draft);
  const invalid = numbers.invalid || text.invalid;
  const [key, setKey] = useState<string>();
  const [extra, setExtra] = useState(JSON.stringify(initial.extra_parameters ?? {}, null, 2));
  const [models, setModels] = useState<string[]>([]);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const review = useDriverReview(base, draft, {
    edits: numbers.edits,
    extra,
    keyEdited: key !== undefined,
  });
  const update = (saved: DriverSettings, choice?: SettingChoice) => {
    const merged = review.merge(saved, undefined, choice);
    setBase(saved);
    setDraft(merged.values);
    numbers.setEdits(merged.edits);
    setExtra(merged.extra);
    if (merged.clearKey) setKey(undefined);
    setModels([]);
    setError(null);
  };
  const patch = (change: Partial<DriverSettings>) => setDraft((old) => ({ ...old, ...change }));
  const dirty =
    key !== undefined ||
    invalid ||
    JSON.stringify(numbers.values) !== JSON.stringify(base) ||
    extra !== JSON.stringify(base.extra_parameters ?? {}, null, 2);
  const save = useMutation({
    mutationFn: async () => {
      const request = guard();
      const body: Omit<DriverSettings, 'revision' | 'has_key'> = {
        output_token_parameter: draft.output_token_parameter,
        base_url: draft.base_url,
        model: draft.model,
        context_window: numbers.values.context_window,
        max_output_tokens: numbers.values.max_output_tokens,
        temperature: numbers.values.temperature,
        top_p: numbers.values.top_p,
        extra_parameters: draft.extra_parameters,
        concurrency: numbers.values.concurrency,
        timeout_seconds: numbers.values.timeout_seconds,
      };
      const parameters: unknown = JSON.parse(extra);
      if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters))
        throw new Error(t('common.agent.extraObject'));
      const value = await putDriver({
        ...body,
        extra_parameters: parameters as Record<string, unknown>,
        expected_revision: base.revision,
        ...(key !== undefined ? { api_key: key } : {}),
      });
      request.assertCurrent();
      review.reset();
      setError(null);
      setBase(value);
      setDraft(value);
      numbers.setEdits({});
      setExtra(JSON.stringify(value.extra_parameters ?? {}, null, 2));
      setKey(undefined);
      client.setQueryData([...agentRoot('admin', account), 'driver'], value);
      return value;
    },
  });
  const loadModels = async () => {
    if (invalid || review.blocked || busy) return;
    const request = guard();
    setReading(true);
    setError(null);
    let discovering = false;
    try {
      if (dirty) await save.mutateAsync();
      request.assertCurrent();
      discovering = true;
      const models = await discoverModels();
      request.assertCurrent();
      setModels(models);
    } catch (failure) {
      if (request.current() && discovering) setError(failure);
    } finally {
      if (request.current()) setReading(false);
    }
  };
  const reload = async () => {
    setReading(true);
    const request = guard();
    setError(null);
    try {
      const current = await getDriver();
      request.assertCurrent();
      update(current);
      save.reset();
      client.setQueryData([...agentRoot('admin', account), 'driver'], current);
    } catch (failure) {
      if (request.current()) setError(failure);
    } finally {
      if (request.current()) setReading(false);
    }
  };
  const busy = stale || save.isPending || reading;
  const canSave = dirty && !busy && !invalid && !review.blocked;
  return (
    <Panel>
      <PanelHead title={t('common.agent.driver')} description={t('common.agent.driverHelp')} />
      <DraftLeaveGuard
        dirty={dirty || save.isPending || review.blocked}
        allowNavigation={keepsSettingsEditor}
      />
      <PanelBody>
        <form
          className="nb-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSave) save.mutate();
          }}
        >
          <fieldset className="nb-stack" disabled={busy}>
            <Fields>
              <Field
                size="long"
                label={t('common.connections.entryURL')}
                error={text.urlError}
                help={t('common.agent.driverURLHelp')}
              >
                {(props) => (
                  <input
                    {...props}
                    type="url"
                    value={draft.base_url}
                    onChange={(event) => {
                      setModels([]);
                      patch({ base_url: event.target.value });
                    }}
                  />
                )}
              </Field>
              <SecretField
                hasKey={base.has_key}
                value={key}
                onChange={(value) => {
                  setModels([]);
                  setKey(value);
                }}
                label={t('common.connections.secret')}
              />
              <div className="agent-template-row">
                <Field label={t('common.connections.model')} error={text.modelError}>
                  {(props) => (
                    <SuggestInput
                      disabled={busy}
                      {...props}
                      suggestions={models}
                      value={draft.model}
                      onChange={(value) => patch({ model: value })}
                    />
                  )}
                </Field>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={
                    busy || review.blocked || invalid || !draft.base_url || !(key ?? base.has_key)
                  }
                  onClick={(event) => {
                    if (event.currentTarget.form?.reportValidity()) void loadModels();
                  }}
                >
                  {t(dirty ? 'common.agent.saveAndDiscover' : 'common.agent.discoverModels')}
                </Button>
              </div>
              <ReasoningEffortField
                provider="chat_completions"
                value={extra}
                onChange={setExtra}
                disabled={busy}
              />
              {numbers.field('context_window')}
              {numbers.field('max_output_tokens')}
            </Fields>
            <Fold title={t('common.agent.advanced')} summary={numbers.summary}>
              <Fields>
                <Field size="short" label={t('common.agent.tokenParameter')}>
                  {(props) => (
                    <select
                      {...props}
                      value={draft.output_token_parameter}
                      onChange={(event) => patch({ output_token_parameter: event.target.value })}
                    >
                      <option value="max_tokens">max_tokens</option>
                      <option value="max_completion_tokens">max_completion_tokens</option>
                    </select>
                  )}
                </Field>
                {numbers.field('concurrency')}
                {numbers.field('timeout_seconds')}
                {numbers.field('temperature')}
                {numbers.field('top_p')}
              </Fields>
              <Field
                size="long"
                label={t('common.agent.extraParameters')}
                help={t('common.agent.extraHelp')}
              >
                {(props) => (
                  <textarea
                    {...props}
                    className="nb-mono"
                    rows={5}
                    value={extra}
                    onChange={(event) => setExtra(event.target.value)}
                  />
                )}
              </Field>
            </Fold>
            <SettingsReview {...review.fields} choose={(choice) => update(base, choice)} />
            {review.compared && (
              <Note>{t(dirty ? 'common.keyLimits.compared' : 'common.keyLimits.matched')}</Note>
            )}
            <FormActions>
              <Button variant="primary" type="submit" disabled={!canSave}>
                {t('common.save')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => void reload()}
              >
                {t('common.agent.loadCurrent')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setModels([]);
                  review.reset();
                  setDraft(base);
                  numbers.setEdits({});
                  setKey(undefined);
                  setExtra(JSON.stringify(base.extra_parameters ?? {}, null, 2));
                  save.reset();
                }}
              >
                {t('common.agent.restoreSaved')}
              </Button>
            </FormActions>
            {save.error ? <AgentError error={save.error} /> : null}
            {error ? <AgentError error={error} /> : null}
            {save.isSuccess && !dirty ? <Note tone="ok">{t('common.outcome.saved')}</Note> : null}
            <p className="nb-small nb-muted">{t('common.agent.configRecovery')}</p>
          </fieldset>
        </form>
      </PanelBody>
    </Panel>
  );
}
function configurationFields(conversation: AgentSettings, tools: AgentSettings) {
  return {
    chat_enabled: conversation.chat_enabled,
    mode: conversation.mode,
    auto_template: conversation.auto_template,
    chat_template: conversation.chat_template,
    auto_prefill: conversation.auto_prefill,
    chat_prefill: conversation.chat_prefill,
    tools: tools.tools,
    tool_descriptions: tools.tool_descriptions,
    search_url: tools.search_url,
  };
}
function AgentConfigForm({
  initial,
  account,
  stale,
  toolsView,
}: {
  initial: AgentSettings;
  stale: boolean;
  account: string;
  toolsView: boolean;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const guard = useAdminRequestGuard();
  const [base, setBase] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [key, setKey] = useState<string>();
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<string[]>([]);
  const [reading, setReading] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const unresolved = pending.length
    ? mergeAgentSettings(base, draft, base, pending, key !== undefined).conflicts.filter(
        (item) => isToolSetting(item.id) === toolsView,
      )
    : [];
  const update = (saved: AgentSettings, choice?: SettingChoice) => {
    const merged = mergeAgentSettings(base, draft, saved, pending, key !== undefined, choice);
    setDraft(merged.value);
    setBase(saved);
    if (merged.clearKey) setKey(undefined);
    setPending(merged.conflicts.map((item) => item.id));
    setReviewed(true);
  };
  function fieldName(id: string) {
    if (configurationLabels[id]) return t(configurationLabels[id]);
    const [group, name] = id.split('.');
    const tool = toolLabels[name] ? t(toolLabels[name]) : name;
    return group === 'tools' ? tool : t('common.agent.toolDescriptionFor', { tool });
  }
  const [lastToolsView, setLastToolsView] = useState(toolsView);
  if (lastToolsView !== toolsView) {
    setLastToolsView(toolsView);
    setKey(undefined);
  }
  const patch = (change: Partial<AgentSettings>) => setDraft((old) => ({ ...old, ...change }));
  const visible = toolsView ? configurationFields(base, draft) : configurationFields(draft, base);
  const dirty =
    JSON.stringify(visible) !== JSON.stringify(configurationFields(base, base)) ||
    key !== undefined;
  const restoreSection = (saved: AgentSettings) => {
    setDraft((old) => ({
      ...saved,
      ...(toolsView ? configurationFields(old, saved) : configurationFields(saved, old)),
    }));
    setPending((old) => old.filter((id) => isToolSetting(id) !== toolsView));
    setReviewed(false);
    setKey(undefined);
  };
  const save = useMutation({
    mutationFn: async () => {
      const request = guard();
      const value = await putSettings({
        ...visible,
        expected_revision: base.revision,
        ...(toolsView && key !== undefined ? { search_api_key: key } : {}),
      });
      request.assertCurrent();
      setBase(value);
      restoreSection(value);
      client.setQueryData([...agentRoot('admin', account), 'settings'], value);
      return value;
    },
  });
  const reload = async () => {
    const request = guard();
    setError(null);
    setReading(true);
    try {
      const current = await getSettings();
      request.assertCurrent();
      update(current);
      save.reset();
      client.setQueryData([...agentRoot('admin', account), 'settings'], current);
    } catch (failure) {
      if (request.current()) setError(failure);
    } finally {
      if (request.current()) setReading(false);
    }
  };
  const busy = stale || save.isPending || reading;
  const canSave = dirty && !busy && unresolved.length === 0;
  const anyChanges =
    key !== undefined ||
    pending.length > 0 ||
    save.isPending ||
    JSON.stringify(configurationFields(draft, draft)) !==
      JSON.stringify(configurationFields(base, base));
  return (
    <Panel>
      <PanelHead title={t('common.agent.agentSettings')} />
      <DraftLeaveGuard dirty={anyChanges} allowNavigation={keepsSettingsEditor} />
      <PanelBody>
        <form
          className="nb-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSave) save.mutate();
          }}
        >
          <fieldset className="nb-stack" disabled={busy}>
            {!toolsView && (
              <>
                <Fields>
                  <Toggle
                    disabled={busy}
                    label={t('common.agent.chatEnabled')}
                    description={t('common.agent.chatEnabledHelp')}
                    checked={draft.chat_enabled}
                    onChange={(chat_enabled) => patch({ chat_enabled })}
                  />
                  <Field label={t('common.agent.autoMode')} help={t('common.agent.modeHelp')}>
                    {(props) => (
                      <select
                        {...props}
                        value={draft.mode}
                        onChange={(event) =>
                          patch({ mode: event.target.value as AgentSettings['mode'] })
                        }
                      >
                        <option value="off">{t('common.agent.modes.off')}</option>
                        <option value="preview">{t('common.agent.modes.preview')}</option>
                        <option value="auto">{t('common.agent.modes.auto')}</option>
                      </select>
                    )}
                  </Field>
                </Fields>
                <Fold title={t('common.agent.templates')}>
                  <h3>{t('common.agent.reviewTemplate')}</h3>
                  <TemplateEditor
                    value={draft.auto_template}
                    onChange={(auto_template) => patch({ auto_template })}
                    chat={false}
                  />
                  <h3>{t('common.agent.chatTemplate')}</h3>
                  <TemplateEditor
                    value={draft.chat_template}
                    onChange={(chat_template) => patch({ chat_template })}
                    chat
                  />
                  <Field
                    label={t('common.agent.reviewPrefill')}
                    size="long"
                    help={t('common.agent.prefillHelp')}
                    optional
                  >
                    {(props) => (
                      <textarea
                        {...props}
                        value={draft.auto_prefill}
                        onChange={(event) => patch({ auto_prefill: event.target.value })}
                      />
                    )}
                  </Field>
                  <Field size="long" label={t('common.agent.chatPrefill')} optional>
                    {(props) => (
                      <textarea
                        {...props}
                        value={draft.chat_prefill}
                        onChange={(event) => patch({ chat_prefill: event.target.value })}
                      />
                    )}
                  </Field>
                </Fold>
              </>
            )}
            {toolsView && (
              <>
                <Fold title={t('common.agent.toolsTitle')} defaultOpen>
                  <p className="nb-small nb-muted">{t('common.agent.toolDescriptionHelp')}</p>
                  <Fields>
                    {AGENT_TOOLS.map((name) => (
                      <div key={name} className="nb-stack nb-stack--sm">
                        <Toggle
                          disabled={busy}
                          label={t(toolLabels[name]!)}
                          checked={draft.tools[name]}
                          onChange={(checked) =>
                            patch({ tools: { ...draft.tools, [name]: checked } })
                          }
                        />
                        <Fold plain title={t('common.agent.toolDescription')}>
                          <Field
                            label={t('common.agent.toolDescriptionFor', {
                              tool: t(toolLabels[name]!),
                            })}
                          >
                            {(props) => (
                              <textarea
                                {...props}
                                rows={6}
                                value={draft.tool_descriptions?.[name] ?? ''}
                                onChange={(event) =>
                                  patch({
                                    tool_descriptions: {
                                      ...draft.tool_descriptions,
                                      [name]: event.target.value,
                                    },
                                  })
                                }
                              />
                            )}
                          </Field>
                        </Fold>
                      </div>
                    ))}
                  </Fields>
                </Fold>
                <Fold title={t('common.agent.webSearch')}>
                  <Fields>
                    <Field
                      size="long"
                      label={t('common.agent.searchURL')}
                      help={t('common.agent.searchHelp')}
                    >
                      {(props) => (
                        <input
                          {...props}
                          type="url"
                          value={draft.search_url}
                          onChange={(event) => patch({ search_url: event.target.value })}
                        />
                      )}
                    </Field>
                    <SecretField
                      hasKey={base.search_has_key}
                      value={key}
                      onChange={setKey}
                      label={t('common.agent.searchKey')}
                    />
                    {key !== undefined && (
                      <p className="nb-sub" role="status">
                        {t('common.agent.searchKeyDraft')}
                      </p>
                    )}
                  </Fields>
                </Fold>
              </>
            )}
            <SettingsReview
              changes={unresolved}
              label={fieldName}
              choose={(choice) => update(base, choice)}
            />
            {reviewed && !unresolved.length && (
              <Note>{t(dirty ? 'common.keyLimits.compared' : 'common.keyLimits.matched')}</Note>
            )}
            <FormActions>
              <Button variant="primary" type="submit" disabled={!canSave}>
                {t('common.save')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => void reload()}
              >
                {t('common.agent.loadCurrent')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  restoreSection(base);
                  save.reset();
                }}
              >
                {t('common.agent.restoreSaved')}
              </Button>
            </FormActions>
            {save.error ? <AgentError error={save.error} /> : null}
            {error ? <AgentError error={error} /> : null}
            {save.isSuccess && !dirty ? <Note tone="ok">{t('common.outcome.saved')}</Note> : null}
            <p className="nb-small nb-muted">{t('common.agent.configRecovery')}</p>
          </fieldset>
        </form>
      </PanelBody>
    </Panel>
  );
}
export function AdminSettings({ account, active }: { account: string; active: boolean }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchState();
  const section = settingsSection(params);
  const setSection = (next: ReturnType<typeof settingsSection>) =>
    setParams(
      (updated) => {
        if (next === 'drivers') updated.delete('ai_settings');
        else updated.set('ai_settings', next);
        return updated;
      },
      { preventScrollReset: true },
    );
  const [defaultDriverOpen, setDefaultDriverOpen] = useState(false);
  const driver = useQuery({
    queryKey: [...agentRoot('admin', account), 'driver'],
    queryFn: ({ signal }) => getDriver(signal),
    enabled: active && section === 'drivers' && defaultDriverOpen,
    retry: false,
  });
  const settings = useQuery({
    queryKey: [...agentRoot('admin', account), 'settings'],
    queryFn: ({ signal }) => getSettings(signal),
    enabled: active && (section === 'conversation' || section === 'tools'),
    retry: false,
  });
  if (!active) return null;
  return (
    <div className="nb-stack">
      <Tabs
        label={t('common.agent.configuration')}
        value={section}
        onChange={setSection}
        tabs={[
          { value: 'drivers', label: t('common.agent.driverSourcesAndBindings') },
          { value: 'accounts', label: t('common.agent.connectedAccounts') },
          { value: 'conversation', label: t('common.agent.chatAndReview') },
          { value: 'tools', label: t('common.agent.toolsTitle') },
        ]}
      >
        {section === 'accounts' && (
          <>
            <ChatGPTConnection key={account + ':chatgpt'} account={account} active={active} />
            <CodexConnection key={account + ':codex'} account={account} active={active} />
          </>
        )}
        {section === 'drivers' && (
          <>
            <DriverPanel key={account} account={account} active={active} />
            <Fold
              lazy
              open={defaultDriverOpen}
              onOpenChange={setDefaultDriverOpen}
              title={t('common.agent.drivers.defaultDriver')}
            >
              {driver.isPending && <LoadingState />}
              {driver.error && (
                <AgentError error={driver.error} onRetry={() => void driver.refetch()} />
              )}
              {driver.data && (!driver.error || isTemporaryReadError(driver.error)) && (
                <DriverForm
                  key={account}
                  initial={driver.data}
                  account={account}
                  stale={!!driver.error}
                />
              )}
            </Fold>
          </>
        )}
        {(section === 'conversation' || section === 'tools') && (
          <>
            {settings.isPending && <LoadingState />}
            {settings.error && (
              <AgentError error={settings.error} onRetry={() => void settings.refetch()} />
            )}
            {settings.data && (!settings.error || isTemporaryReadError(settings.error)) && (
              <AgentConfigForm
                key={account}
                initial={settings.data}
                account={account}
                toolsView={section === 'tools'}
                stale={!!settings.error}
              />
            )}
          </>
        )}
      </Tabs>
    </div>
  );
}
