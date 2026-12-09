import { useTranslation } from 'react-i18next';
import { useMemo } from 'react';
import { Icon, type IconName } from '@shared/components/Icon';
import { Button, Fold } from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import { ChatCodexLogin } from './CodexLogin';
import { AgentData, RawData } from './AgentParts';
import type { AgentMessage, AgentPlan } from './api';
import { readToolCalls } from './toolActivityData';

const toolIcons: Record<string, IconName> = {
  donations: 'charity',
  donation_models: 'models',
  review_history: 'logs',
  charity_models: 'models',
  charity_binding_presets: 'models',
  users: 'users',
  site_status: 'dashboard',
  web_search: 'search',
  propose_operations: 'steward',
  edit_memory: 'reports',
  management_history: 'logs',
  management_catalog: 'search',
  management_read: 'dashboard',
  refresh_models: 'models',
  propose_management_operation: 'steward',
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
const activityLabels = {
  returned: 'common.agent.activity.states.returned',
  completed: 'common.agent.activity.states.completed',
  approved: 'common.agent.activity.states.approved',
  failed: 'common.agent.activity.states.failed',
  rejected: 'common.agent.activity.states.rejected',
  waiting_confirmation: 'common.agent.activity.states.waiting_confirmation',
  invalidated: 'common.agent.activity.states.invalidated',
  running: 'common.agent.activity.states.running',
  unrecorded: 'common.agent.activity.states.unrecorded',
  interrupted: 'common.agent.activity.states.interrupted',
  cancelled: 'common.agent.activity.states.cancelled',
  unknown: 'common.agent.states.unknown',
};
function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function downloadTarget(target: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(target, null, 2) + '\n'], { type: 'application/json' }),
  );
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'instance-target.json';
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ToolActivity({
  message,
  results,
  adminAccount,
  plans = [],
  running = false,
}: {
  message: AgentMessage;
  results?: Map<number, AgentMessage>;
  adminAccount?: string;
  plans?: AgentPlan[];
  running?: boolean;
}) {
  const { t } = useTranslation();
  const calls = useMemo(() => readToolCalls(message), [message]);
  const callData = useMemo(
    () =>
      calls.map((call, index) => ({
        call,
        response: results?.get(index),
        inputValue: parsed(call.arguments),
        outputValue: parsed(results?.get(index)?.content),
      })),
    [calls, results],
  );
  if (!calls.length)
    return <RawData title={t('common.agent.toolCalls')} value={message.tool_calls} />;
  return (
    <div className="agent-tool-stack">
      {callData.map(({ call, response, inputValue, outputValue }, index) => {
        const input = object(inputValue);
        const showRaw = !toolIcons[call.name] || !call.id || call.arguments === undefined;
        const inputTitle = t(
          showRaw ? 'common.agent.toolCalls' : 'common.agent.activity.arguments',
        );
        const output = object(outputValue);
        const plan = plans.find((item) => call.id && item.tool_call_ids?.includes(call.id));
        const planStatus = object(plan?.result).status;
        const download =
          call.name === 'management_read' &&
          output.status === 'ready_to_download' &&
          typeof output.download_path === 'string' &&
          /^\/(admin\/api|api\/steward)\//.test(output.download_path)
            ? output.download_path
            : undefined;
        const target =
          call.name === 'propose_management_operation' &&
          input.route === 'POST /admin/api/ai/chatgpt/target' &&
          output.status === 'completed'
            ? object(output.result).body
            : undefined;
        const login = object(
          object(
            call.name === 'management_read' && input.route === 'GET /admin/api/ai/codex'
              ? output.body
              : call.name === 'propose_management_operation' &&
                  input.route === 'POST /admin/api/ai/codex/login' &&
                  output.status === 'completed'
                ? object(output.result).body
                : undefined,
          ).login,
        );
        const errorInfo = object(output.error ?? object(output.body).error);
        const error =
          typeof output.error === 'string'
            ? output.error
            : typeof errorInfo.message === 'string'
              ? [errorInfo.message, errorInfo.retry]
                  .filter((part) => typeof part === 'string')
                  .join(' ')
              : '';
        const state =
          output.status === 'unknown' || planStatus === 'unknown'
            ? 'unknown'
            : error ||
                output.status === 'failed' ||
                plan?.state === 'failed' ||
                Number(output.status_code) >= 400
              ? 'failed'
              : output.status === 'interrupted' || output.status === 'cancelled'
                ? output.status
                : output.status === 'rejected' || plan?.state === 'rejected'
                  ? 'rejected'
                  : output.status === 'completed'
                    ? 'completed'
                    : response
                      ? 'returned'
                      : plan?.state === 'pending'
                        ? 'waiting_confirmation'
                        : planStatus === 'executing'
                          ? 'running'
                          : plan?.state === 'approved'
                            ? 'approved'
                            : plan?.state === 'superseded' || plan?.state === 'invalidated'
                              ? 'invalidated'
                              : running
                                ? 'running'
                                : 'unrecorded';
        const tone =
          state === 'failed'
            ? 'bad'
            : ['waiting_confirmation', 'interrupted', 'cancelled', 'unknown'].includes(state)
              ? 'warn'
              : state === 'completed'
                ? 'ok'
                : 'quiet';
        const title =
          call.name === 'edit_memory' && input.action === 'read'
            ? t('common.agent.activity.readMemory')
            : toolIcons[call.name]
              ? t(toolLabels[call.name]!)
              : call.name || t('common.agent.toolCalls');
        const subject =
          call.name === 'edit_memory'
            ? input.kind === 'chat'
              ? t('common.agent.chatMemory')
              : input.kind === 'auto_review'
                ? t('common.agent.reviewMemory')
                : ''
            : typeof input.route === 'string'
              ? input.route
              : typeof input.query === 'string'
                ? input.query
                : typeof input.donation_id === 'string'
                  ? t('common.agent.donation') + ' #' + input.donation_id
                  : '';
        const items = [output.items, output.data, output.models, output.results].find(
          Array.isArray,
        );
        const detail =
          error ||
          (typeof output.reason === 'string' ? output.reason : '') ||
          (typeof output.message === 'string' ? output.message : '') ||
          (typeof output.revision === 'string' && call.name === 'edit_memory'
            ? t('common.agent.activity.memoryVersion', { version: output.revision })
            : items
              ? t('common.agent.activity.returnedItems', {
                  count: items.length,
                  value: formatCount(items.length).display,
                })
              : plan
                ? t('common.agent.activity.operationCount', {
                    count: plan.operations.length,
                    value: formatCount(plan.operations.length).display,
                  })
                : '');
        return (
          <div key={index} className="nb-stack nb-stack--sm">
            <Fold
              className={'agent-tool-activity agent-tool-activity--' + tone}
              title={
                <span className="agent-tool-title">
                  <Icon name={toolIcons[call.name] ?? 'settings'} />
                  {title}
                </span>
              }
              summary={
                subject || detail ? (
                  <span
                    className="agent-tool-summary"
                    title={[subject, detail].filter(Boolean).join(' · ')}
                  >
                    {[subject, detail].filter(Boolean).join(' · ')}
                  </span>
                ) : undefined
              }
              meta={
                <span className={'agent-tool-status agent-tool-status--' + tone}>
                  <Icon
                    name={
                      tone === 'ok'
                        ? 'check'
                        : tone === 'bad'
                          ? 'error'
                          : state === 'rejected'
                            ? 'close'
                            : 'info'
                    }
                  />
                  {t(activityLabels[state])}
                </span>
              }
              lazy
            >
              <h4>{inputTitle}</h4>
              <AgentData title={inputTitle} value={showRaw ? call.raw : inputValue} />
              {response ? (
                <>
                  <h4>{t('common.agent.toolResult')}</h4>
                  <AgentData title={t('common.agent.toolResult')} value={outputValue} />
                </>
              ) : null}
            </Fold>
            {adminAccount &&
            typeof login.id === 'string' &&
            (login.state === 'pending' || login.state === 'starting') ? (
              <ChatCodexLogin account={adminAccount} id={login.id} />
            ) : null}
            {download ? (
              <div className="nb-actions">
                <a className="nb-btn nb-btn--secondary" download href={download}>
                  {t('common.agent.downloadExport')}
                </a>
              </div>
            ) : null}
            {target && typeof target === 'object' ? (
              <div className="nb-actions">
                <Button variant="secondary" onClick={() => downloadTarget(target)}>
                  {t('common.agent.drivers.downloadTarget')}
                </Button>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
