import { isApiError } from '@shared/query/http';
import { compactInstructions, roleLabels } from './presentation';
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CopyValue } from '@shared/components/CopyValue';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { LoadingState } from '@shared/components/States';
import { Button, Field, Fold, Note, Panel, PanelBody, PanelHead } from '@shared/components/ui';
import { operationKey, responseOutcomeUnknown } from '@shared/operations/api';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { formatCount } from '@shared/utils/formatNumber';
import {
  agentRoot,
  getConversation,
  getMessages,
  getPlans,
  sendMessage,
  editMessage,
  clearConversation,
  cancelJob,
  activeJob,
  type AgentMessage,
  type AgentPlan,
  type AgentRole,
  type SendMessage,
  type Conversation,
} from './api';
import {
  AgentEmpty,
  AgentError,
  AgentMarkdown,
  AgentState,
  AgentTime,
  RawData,
} from './AgentParts';
import { OperationPlan } from './OperationPlan';
import { ToolActivity } from './ToolActivity';
import { indexToolResults, planMessageID } from './toolActivityData';

type Intent =
  | { kind: 'send' | 'edit'; id?: string; body: SendMessage }
  | { kind: 'clear'; generation: string }
  | { kind: 'cancel'; id: string };
const noPlans: AgentPlan[] = [];
const MemoOperationPlan = memo(OperationPlan);
export const ChatMessage = memo(function ChatMessage({
  message,
  editable,
  onEdit,
  toolResults,
  adminAccount,
  plans,
  running,
}: {
  message: AgentMessage;
  editable?: boolean;
  onEdit?: (message: AgentMessage) => void;
  toolResults?: Map<number, AgentMessage>;
  adminAccount?: string;
  plans?: AgentPlan[];
  running?: boolean;
}) {
  const { t } = useTranslation();
  const command = message.role === 'user' ? compactInstructions(message.content) : null;
  return (
    <article
      className={
        'agent-message agent-message--' +
        message.role +
        (message.tool_calls && !message.content ? ' agent-message--activity' : '') +
        (command !== null ? ' agent-message--command' : '')
      }
    >
      <div className="agent-message__head">
        <strong>
          {t(
            command !== null
              ? 'common.agent.compactCommand'
              : (roleLabels[message.role] ?? 'common.agent.roles.tool'),
          )}
        </strong>
        <AgentTime value={message.created_at} />
        {!message.active ? <span>{t('common.agent.archived')}</span> : null}
        {message.role === 'assistant' && message.content ? (
          <CopyValue
            value={message.content}
            label={t('common.agent.roles.assistant')}
            showValue={false}
          />
        ) : null}
        {editable ? (
          <Button variant="ghost" onClick={() => onEdit?.(message)}>
            {t('common.agent.editRegenerate')}
          </Button>
        ) : null}
      </div>
      {command !== null ? (
        <div className="agent-command">
          <code>/compact</code>
          {command ? <p>{command}</p> : null}
          <p className="nb-small nb-muted">{t('common.agent.compactCommandHelp')}</p>
        </div>
      ) : message.content && message.role !== 'tool' ? (
        <AgentMarkdown>{message.content}</AgentMarkdown>
      ) : null}
      {message.tool_calls != null ? (
        <ToolActivity
          adminAccount={adminAccount}
          message={message}
          results={toolResults}
          plans={plans}
          running={running}
        />
      ) : null}
      {message.role === 'tool' && message.content ? (
        <RawData title={t('common.agent.toolResult')} value={message.content} />
      ) : null}
    </article>
  );
});
function transientConversationError(error: unknown) {
  return (
    isApiError(error) &&
    (error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500)
  );
}

export function ChatPanel({
  role,
  account,
  active,
}: {
  role: AgentRole;
  account: string;
  active: boolean;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const root = agentRoot(role, account);
  const query = useQuery({
    queryKey: [...root, 'chat'],
    queryFn: ({ signal }) => getConversation(role, signal),
    enabled: active,
    retry: false,
    refetchInterval: ({ state }) =>
      (!state.error || transientConversationError(state.error)) &&
      state.data?.job &&
      ['pending', 'running', 'waiting_confirmation'].includes(state.data.job.state)
        ? 1500
        : false,
  });
  const [draft, setDraft] = useState('');
  const composer = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(false);
  const opened = useRef(false);
  const [replaceDraft, setReplaceDraft] = useState<AgentMessage | null>(null);
  const [editing, setEditing] = useState<AgentMessage | null>(null);
  const [older, setOlder] = useState<AgentMessage[]>([]);
  const [olderPlans, setOlderPlans] = useState<AgentPlan[]>([]);
  const [more, setMore] = useState(true);
  const [olderBusy, setOlderBusy] = useState(false);
  const historyRequest = useRef(0);
  const [olderError, setOlderError] = useState<unknown>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [generation, setGeneration] = useState(query.data?.generation);
  if (query.data && generation !== query.data.generation) {
    setGeneration(query.data.generation);
    if (older.length) setOlder([]);
    if (olderPlans.length) setOlderPlans([]);
    if (!more) setMore(true);
  }
  const refresh = () => client.invalidateQueries({ queryKey: root }, { throwOnError: true });
  const execute = async (intent: Intent, signal: AbortSignal) => {
    if (intent.kind === 'send') return sendMessage(role, intent.body, signal);
    if (intent.kind === 'edit') return editMessage(role, intent.id!, intent.body, signal);
    if (intent.kind === 'clear') return clearConversation(role, intent.generation, signal);
    return cancelJob(role, intent.id!, signal);
  };
  const operation = useRetainedOperation<Intent, unknown>(
    (intent, _key, context) => execute(intent, context.signal),
    async (intent, error, context) => {
      if (error && responseOutcomeUnknown(error)) {
        if (intent.kind === 'clear') {
          const current = await getConversation(role, context.signal);
          if (BigInt(current.generation) <= BigInt(intent.generation))
            await execute(intent, context.signal);
        } else await execute(intent, context.signal);
      }
      if (!error || responseOutcomeUnknown(error))
        context.commit(() => {
          if (intent.kind === 'send' || intent.kind === 'edit') {
            setDraft('');
            setEditing(null);
          }
          if (intent.kind === 'edit' || intent.kind === 'clear') {
            historyRequest.current++;
            setOlder([]);
            setOlderPlans([]);
            setOlderBusy(false);
            setOlderError(null);
          }
          if (intent.kind === 'clear') {
            setDraft('');
            setEditing(null);
            setConfirmClear(false);
          }
        });
      await refresh();
      if (error && responseOutcomeUnknown(error)) return { operationConfirmed: true };
    },
    role === 'admin' ? ['admin'] : ['user'],
  );
  const rows = useMemo(
    () =>
      [
        ...new Map(
          [...older, ...(query.data?.messages ?? [])].map((row) => [row.id, row]),
        ).values(),
      ].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)),
    [older, query.data?.messages],
  );
  const plans = useMemo(
    () => [
      ...new Map(
        [...olderPlans, ...(query.data?.plans ?? [])].map((row) => [row.id, row]),
      ).values(),
    ],
    [olderPlans, query.data?.plans],
  );
  const toolResults = useMemo(() => indexToolResults(rows), [rows]);
  const { plansByMessage, unattachedPlans } = useMemo(() => {
    const plansByMessage = new Map<string, AgentPlan[]>();
    const unattachedPlans: AgentPlan[] = [];
    for (const plan of plans) {
      const messageID = planMessageID(plan, rows, query.data?.job);
      if (!messageID) unattachedPlans.push(plan);
      else {
        const attached = plansByMessage.get(messageID) ?? [];
        attached.push(plan);
        plansByMessage.set(messageID, attached);
      }
    }
    return { plansByMessage, unattachedPlans };
  }, [plans, rows, query.data?.job]);
  const lastUser = useMemo(() => [...rows].reverse().find((row) => row.role === 'user'), [rows]);
  const loadEdit = useCallback((message: AgentMessage) => {
    setEditing(message);
    setDraft(message.content);
    setReplaceDraft(null);
    requestAnimationFrame(() => {
      composer.current?.focus({ preventScroll: true });
      composer.current?.scrollIntoView?.({ block: 'center' });
    });
  }, []);
  const edit = useCallback(
    (message: AgentMessage) => {
      if (composer.current?.value.trim() && composer.current.value !== message.content)
        setReplaceDraft(message);
      else loadEdit(message);
    },
    [loadEdit],
  );
  useEffect(() => {
    if (!active || query.isPending || !composer.current) return;
    const check = () => {
      const box = composer.current?.getBoundingClientRect();
      follow.current = Boolean(box && box.top <= window.innerHeight + 64 && box.bottom >= 0);
    };
    if (!opened.current) {
      opened.current = true;
      composer.current.scrollIntoView?.({ block: 'nearest' });
    }
    check();
    window.addEventListener('scroll', check, { capture: true, passive: true });
    window.addEventListener('resize', check);
    return () => {
      window.removeEventListener('scroll', check, true);
      window.removeEventListener('resize', check);
    };
  }, [active, query.isPending]);
  const tailId = rows.at(-1)?.id;
  const tailText = rows.at(-1)?.content;
  useEffect(() => {
    if (active && tailId && follow.current)
      composer.current?.scrollIntoView?.({ block: 'nearest' });
  }, [active, tailId, tailText]);
  const locked =
    operation.isPending || operation.outcome === 'unknown' || Boolean(operation.refreshError);
  const { enabled = false, generation: chatGeneration, job } = query.data ?? {};
  const running = activeJob(job) || job?.state === 'waiting_confirmation';
  // Reuse history elements across draft changes.
  const renderedHistory = useMemo(() => {
    const editable = enabled && !locked;
    const renderPlan = (plan: AgentPlan) => (
      <MemoOperationPlan
        key={plan.id}
        role={role}
        account={account}
        plan={plan}
        readOnly={!enabled}
      />
    );
    return {
      messages: rows
        .filter((row) => !toolResults.consumed.has(row.id))
        .map((row) => {
          const attachedPlans = plansByMessage.get(row.id) ?? noPlans;
          return (
            <Fragment key={row.id}>
              <ChatMessage
                message={row}
                toolResults={toolResults.results.get(row.id)}
                adminAccount={role === 'admin' ? account : undefined}
                plans={attachedPlans}
                running={Boolean(
                  running &&
                  job &&
                  row.generation === chatGeneration &&
                  row.created_at >= job.created_at,
                )}
                editable={
                  editable &&
                  ((role === 'admin' && (row.role === 'user' || row.role === 'assistant')) ||
                    (role === 'steward' && row.id === lastUser?.id))
                }
                onEdit={edit}
              />
              {attachedPlans.map(renderPlan)}
            </Fragment>
          );
        }),
      unattachedPlans: unattachedPlans.map(renderPlan),
    };
  }, [
    account,
    chatGeneration,
    edit,
    enabled,
    job,
    lastUser,
    locked,
    plansByMessage,
    role,
    rows,
    running,
    toolResults,
    unattachedPlans,
  ]);
  const compactDraft = editing?.role !== 'assistant' && compactInstructions(draft) !== null;
  const loadOlder = async () => {
    const generation = query.data?.generation;
    const request = ++historyRequest.current;
    const current = () =>
      request === historyRequest.current &&
      generation === client.getQueryData<Conversation>([...root, 'chat'])?.generation;
    setOlderBusy(true);
    setOlderError(null);
    try {
      const before = plans.length
        ? plans.reduce((id, row) => (BigInt(row.id) < BigInt(id) ? row.id : id), plans[0]!.id)
        : '0';
      const [value, history] = await Promise.all([
        getMessages(role, rows[0]?.id ?? '0'),
        getPlans(role, before),
      ]);
      if (!current()) return;
      setOlder((previous) => [...value, ...previous]);
      setOlderPlans((previous) => [...history.items, ...previous]);
      setMore(value.length === 100);
    } catch (error) {
      if (current()) setOlderError(error);
    } finally {
      if (request === historyRequest.current) setOlderBusy(false);
    }
  };
  return (
    <Panel className="agent-chat">
      <PanelHead
        title={t('common.agent.chat')}
        description={t('common.agent.chatHelp')}
        actions={
          <Button
            variant="secondary"
            disabled={locked || Boolean(query.error) || !query.data?.id || query.data.id === '0'}
            onClick={() => setConfirmClear(true)}
          >
            {t('common.agent.clearChat')}
          </Button>
        }
      />
      <PanelBody>
        {query.isPending ? (
          <LoadingState />
        ) : !query.data || (query.error && !transientConversationError(query.error)) ? (
          <AgentError error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <>
            {query.error ? (
              <AgentError error={query.error} onRetry={() => void query.refetch()} />
            ) : null}
            {!enabled ? <Note tone="warn">{t('common.agent.chatUnavailable')}</Note> : null}
            {query.data.summary ? (
              <Fold title={t('common.agent.compactedContext')}>
                <AgentMarkdown>{query.data.summary}</AgentMarkdown>
              </Fold>
            ) : null}
            <div className="agent-transcript" role="log" aria-label={t('common.agent.chat')}>
              {query.data.has_older && more ? (
                <Button variant="secondary" disabled={olderBusy} onClick={() => void loadOlder()}>
                  {t('common.agent.loadOlder')}
                </Button>
              ) : null}
              {olderError ? (
                <AgentError error={olderError} onRetry={() => void loadOlder()} />
              ) : null}
              {!rows.length ? (
                <AgentEmpty body={t('common.agent.chatEmpty')} />
              ) : (
                renderedHistory.messages
              )}
            </div>
            {renderedHistory.unattachedPlans}
            {query.data.job ? (
              <div className="agent-job">
                <AgentState
                  state={query.data.job.queue.position > 0 ? 'pending' : query.data.job.state}
                />
                {['compaction', 'compact'].includes(query.data.job.kind) ? (
                  <span>{t('common.agent.compaction')}</span>
                ) : null}
                {running ? (
                  <>
                    {query.data.job.queue.position > 0 ? (
                      <span className="agent-number">
                        {t('common.agent.queue', {
                          position: formatCount(query.data.job.queue.position).display,
                          length: formatCount(query.data.job.queue.length).display,
                        })}
                      </span>
                    ) : null}
                    <Button
                      variant="secondary"
                      disabled={locked}
                      onClick={() => operation.mutate({ kind: 'cancel', id: query.data.job!.id })}
                    >
                      {t('common.agent.stop')}
                    </Button>
                  </>
                ) : null}
                {query.data.job.error ? (
                  <p className="field-error" role="alert">
                    {t('common.agent.failureDetails')} · {query.data.job.error}
                  </p>
                ) : null}
              </div>
            ) : null}
            {editing ? (
              <Note>
                <p>{t('common.agent.editingHelp')}</p>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setEditing(null);
                    setDraft('');
                  }}
                >
                  {t('common.cancel')}
                </Button>
              </Note>
            ) : null}
            <form
              className="agent-composer nb-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (!enabled || !draft.trim() || locked || (running && !editing)) return;
                operation.mutate({
                  kind: editing ? 'edit' : 'send',
                  id: editing?.id,
                  body: {
                    content: draft,
                    expected_generation: query.data.generation,
                    request_key: operationKey(),
                  },
                });
              }}
            >
              <Field span label={t('common.agent.message')} help={t('common.agent.compactHelp')}>
                {(props) => (
                  <textarea
                    {...props}
                    ref={composer}
                    rows={4}
                    onKeyDown={(event) => {
                      if (
                        event.key !== 'Enter' ||
                        !(event.ctrlKey || event.metaKey) ||
                        event.nativeEvent.isComposing ||
                        event.keyCode === 229
                      )
                        return;
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }}
                    value={draft}
                    disabled={locked || !enabled}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                )}
              </Field>
              {compactDraft ? <Note>{t('common.agent.compactCommandHelp')}</Note> : null}
              <div className="nb-actions">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={locked || !enabled || Boolean(running) || compactDraft}
                  onClick={() => {
                    setDraft((current) => '/compact ' + current);
                    composer.current?.focus();
                  }}
                >
                  /compact
                </Button>
                <Button
                  variant="primary"
                  type="submit"
                  disabled={!enabled || locked || !draft.trim() || Boolean(running && !editing)}
                >
                  {t(
                    compactDraft
                      ? 'common.agent.compactNow'
                      : editing
                        ? 'common.agent.regenerate'
                        : 'common.agent.send',
                  )}
                </Button>
              </div>
            </form>
          </>
        )}
        {operation.error ? <AgentError error={operation.error} /> : null}
        {operation.outcome === 'unknown' ? (
          <Note tone="warn">
            <p>{t('common.agent.unknownWrite')}</p>
            <Button
              variant="secondary"
              disabled={operation.isPending}
              onClick={() => void operation.check()}
            >
              {t('common.connections.checkResult')}
            </Button>
          </Note>
        ) : null}
        {operation.refreshError ? (
          <AgentError error={operation.refreshError} onRetry={() => void operation.refresh()} />
        ) : null}
      </PanelBody>
      <ConfirmDialog
        open={Boolean(replaceDraft)}
        title={t('common.agent.editRegenerate')}
        description={t('common.agent.replaceMessageDraft')}
        confirmLabel={t('common.agent.editRegenerate')}
        onCancel={() => setReplaceDraft(null)}
        onConfirm={() => {
          if (replaceDraft) loadEdit(replaceDraft);
        }}
      />
      <ConfirmDialog
        danger
        open={confirmClear}
        title={t('common.agent.clearChat')}
        description={
          draft.trim()
            ? t('common.agent.clearHelp') + ' ' + t('common.agent.clearDraftHelp')
            : t('common.agent.clearHelp')
        }
        confirmLabel={t('common.agent.clearChat')}
        busy={operation.isPending}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() =>
          query.data && operation.mutate({ kind: 'clear', generation: query.data.generation })
        }
      />
    </Panel>
  );
}
