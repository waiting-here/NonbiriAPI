import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { Button, Field, Fold, Note } from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import { captureStationSession, stationSessionMatches } from '@shared/charityManagement';
import { elevateAdmin, responseOutcomeUnknown } from '@shared/operations/api';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { ApiError } from '@shared/query/http';
import { agentRoot, decidePlan, type AgentPlan, type AgentRole, type PlanDecision } from './api';
import { AgentError, AgentState, MemoryDiff, RawData } from './AgentParts';
import { OperationSummary } from './OperationSummary';

const approvalLabels = {
  api_key: 'common.agent.approvalInput.api_key',
  search_api_key: 'common.agent.approvalInput.search_api_key',
  picture_book_secret: 'common.agent.approvalInput.picture_book_secret',
  connection_file: 'common.agent.approvalInput.connection_file',
  level_file: 'common.agent.approvalInput.level_file',
} as const;

export function OperationPlan({
  role,
  account,
  plan,
  readOnly = false,
}: {
  role: AgentRole;
  account: string;
  plan: AgentPlan;
  readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [feedback, setFeedback] = useState('');
  const [confirmation, setConfirmation] = useState(false);
  const [password, setPassword] = useState('');
  const token = useRef<string | undefined>(undefined);
  const slot = role === 'admin' ? plan.preview[0]?.approval_input : undefined;
  const needsFile = slot === 'connection_file' || slot === 'level_file';
  const fields =
    slot === 'protected_values'
      ? (plan.preview[0]?.approval_fields ?? [])
      : slot
        ? [t(approvalLabels[slot])]
        : [];
  const [privateDraft, setPrivateDraft] = useState<string[]>([]);
  const [selectedFile, setSelectedFile] = useState<File>();
  const [fileError, setFileError] = useState(false);
  // Keep approval-only values out of mutation variables and the query cache.
  const approval = useRef<string | undefined>(undefined);
  const clearDraft = () => {
    setPrivateDraft([]);
    setSelectedFile(undefined);
    setFileError(false);
  };
  const mounted = useRef(false);
  const [elevating, setElevating] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      token.current = undefined;
      approval.current = undefined;
    };
  }, []);
  const refresh = () =>
    client.invalidateQueries({ queryKey: agentRoot(role, account) }, { throwOnError: true });
  const send = (input: Pick<PlanDecision, 'approve' | 'feedback'>, signal: AbortSignal) =>
    decidePlan(
      role,
      plan.id,
      {
        ...input,
        ...(input.approve && token.current ? { elevation_token: token.current } : {}),
        ...(input.approve && approval.current ? { approval_value: approval.current } : {}),
      },
      signal,
    );
  const operation = useRetainedOperation<Pick<PlanDecision, 'approve' | 'feedback'>, unknown>(
    async (input, _key, context) => {
      try {
        const result = await send(input, context.signal);
        approval.current = undefined;
        return result;
      } catch (error) {
        if (!responseOutcomeUnknown(error)) approval.current = undefined;
        throw error;
      }
    },
    async (input, error, context) => {
      if (error && responseOutcomeUnknown(error)) {
        await send(input, context.signal);
        approval.current = undefined;
        await refresh();
        token.current = undefined;
        return { operationConfirmed: true };
      }
      await refresh();
      token.current = undefined;
    },
    role === 'admin' ? ['admin'] : ['user'],
  );
  const elevatedRequired =
    role === 'admin' &&
    (plan.preview.some((row) => row.requires_elevation) ||
      (operation.error instanceof ApiError && operation.error.code === 'elevated_required'));
  const locked =
    elevating ||
    operation.isPending ||
    operation.outcome === 'unknown' ||
    Boolean(operation.refreshError);
  const submit = async (approve: boolean) => {
    if (approve && elevatedRequired && !token.current) {
      const submitted = password;
      setPassword('');
      const snapshot = captureStationSession(client, 'admin');
      setElevating(true);
      setElevationError(null);
      try {
        const elevated = await elevateAdmin(submitted);
        if (!mounted.current || !stationSessionMatches(client, 'admin', snapshot)) return;
        token.current = elevated.token;
      } catch (error) {
        if (mounted.current && stationSessionMatches(client, 'admin', snapshot))
          setElevationError(error);
        return;
      } finally {
        if (mounted.current) setElevating(false);
      }
    }
    if (approve && slot) {
      if (needsFile) {
        if (!selectedFile) return;
        const snapshot = captureStationSession(client, 'admin');
        setElevating(true);
        try {
          const raw = await selectedFile.text();
          if (!mounted.current || !stationSessionMatches(client, 'admin', snapshot)) return;
          const parsed: unknown = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
          approval.current = raw;
        } catch {
          if (mounted.current) setFileError(true);
          return;
        } finally {
          if (mounted.current) setElevating(false);
        }
      } else {
        approval.current =
          slot === 'protected_values' ? JSON.stringify(privateDraft) : privateDraft[0];
      }
    }
    clearDraft();
    operation.mutate({
      approve,
      feedback,
    });
    setConfirmation(false);
  };
  const [elevationError, setElevationError] = useState<unknown>(null);
  const executionStatus =
    plan.result && typeof plan.result === 'object' && 'status' in plan.result
      ? String(plan.result.status)
      : '';
  const displayState =
    executionStatus === 'executing'
      ? 'running'
      : executionStatus === 'unknown'
        ? 'unknown'
        : plan.state;
  const content = (
    <section
      className={'agent-plan nb-stack' + (plan.state !== 'pending' ? ' agent-plan--history' : '')}
      aria-label={t('common.agent.plan')}
    >
      {plan.state === 'pending' ? (
        <div className="nb-inline">
          <h3>{t('common.agent.plan')}</h3>
          <AgentState state="waiting_confirmation" />
        </div>
      ) : null}
      <ol className="agent-operation-list">
        {plan.operations.map((op, index) => {
          const preview = plan.preview[index];
          return (
            <li key={index}>
              <OperationSummary operation={op} preview={preview} />
              {op.kind === 'memory.edit' && preview ? (
                <MemoryDiff before={preview.before ?? ''} after={preview.after ?? ''} />
              ) : null}
              <RawData
                title={t('common.agent.operationDetails')}
                value={{
                  kind: op.kind,
                  target_id: op.target_id,
                  input: op.input,
                  before: preview?.before,
                  after: preview?.after,
                  description: preview?.description,
                }}
              />
            </li>
          );
        })}
      </ol>
      {plan.result ? (
        <RawData title={t('common.agent.executionResult')} value={plan.result} />
      ) : null}
      {executionStatus === 'unknown' ? (
        <Note tone="warn">{t('common.agent.managementOutcomeUnknown')}</Note>
      ) : null}
      {plan.state === 'pending' && !readOnly ? (
        <>
          <Field label={t('common.agent.feedback')} optional>
            {(props) => (
              <textarea
                {...props}
                value={feedback}
                disabled={locked}
                onChange={(event) => setFeedback(event.target.value)}
              />
            )}
          </Field>
          <div className="nb-actions">
            <Button
              variant="primary"
              disabled={locked}
              onClick={() =>
                plan.preview.some((row) => row.dangerous) || elevatedRequired
                  ? setConfirmation(true)
                  : void submit(true)
              }
            >
              {t('common.agent.approvePlan')}
            </Button>
            <Button variant="secondary" disabled={locked} onClick={() => void submit(false)}>
              {t('common.agent.rejectPlan')}
            </Button>
          </div>
        </>
      ) : null}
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
      <ConfirmDialog
        open={confirmation && plan.state === 'pending' && !readOnly}
        title={t('common.agent.approvePlan')}
        description={t('common.agent.planConsequence')}
        danger={plan.preview.some((row) => row.dangerous)}
        confirmLabel={t('common.agent.approvePlan')}
        busy={operation.isPending || elevating}
        confirmDisabled={
          (elevatedRequired && !password) ||
          Boolean(
            slot &&
            (needsFile ? !selectedFile : !fields.length || fields.some((_, i) => !privateDraft[i])),
          )
        }
        onCancel={() => {
          setConfirmation(false);
          clearDraft();
          setPassword('');
          setElevationError(null);
        }}
        onConfirm={() => void submit(true)}
      >
        {plan.operations.map((op, index) => {
          const preview = plan.preview[index];
          return preview?.dangerous || preview?.requires_elevation ? (
            <OperationSummary key={index} operation={op} preview={preview} />
          ) : null;
        })}
        {needsFile ? (
          <Field
            label={fields[0]!}
            help={
              <>
                {selectedFile && <bdi className="agent-file-name">{selectedFile.name}</bdi>}{' '}
                {t('common.agent.approvalFileHelp')}
              </>
            }
            error={fileError ? t('common.agent.approvalFileError') : undefined}
          >
            {(props) => (
              <input
                {...props}
                className="agent-file-input"
                type="file"
                accept=".json,application/json"
                disabled={elevating}
                onChange={(event) => {
                  setSelectedFile(event.target.files?.[0]);
                  setFileError(false);
                }}
              />
            )}
          </Field>
        ) : (
          fields.map((field, i) => (
            <Field
              key={i}
              label={field}
              help={i === fields.length - 1 ? t('common.agent.approvalSecretHelp') : undefined}
            >
              {(props) => (
                <input
                  {...props}
                  type="password"
                  autoComplete="off"
                  value={privateDraft[i] ?? ''}
                  onChange={(event) => {
                    const next = privateDraft.slice();
                    next[i] = event.target.value;
                    setPrivateDraft(next);
                  }}
                />
              )}
            </Field>
          ))
        )}
        {elevatedRequired ? (
          <Field
            label={t('management.users.elevatedPassword')}
            help={t('management.users.elevatedPasswordHint')}
          >
            {(props) => (
              <input
                {...props}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            )}
          </Field>
        ) : null}
        {elevationError ? <AgentError error={elevationError} /> : null}
      </ConfirmDialog>
    </section>
  );
  return plan.state === 'pending' ? (
    content
  ) : (
    <Fold
      title={t('common.agent.plan')}
      summary={t('common.agent.activity.operationCount', {
        value: formatCount(plan.operations.length).display,
      })}
      meta={<AgentState state={displayState} />}
      lazy
    >
      {content}
    </Fold>
  );
}
