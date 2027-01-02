import { hasOwn } from '@shared/utils/hasOwn';
import { CopyValue } from '@shared/components/CopyValue';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { BreakableIdentifier, MessageField, MessagesView } from '@shared/components/MessagesView';
import { ModelCallName } from '@shared/components/ModelCallName';
import { Card, EmptyState, ErrorState, LoadingState } from '@shared/components/States';
import { DataTable, Fold, Note, StatusBadge } from '@shared/components/ui';
import '@shared/operations/operations.css';
import { isEmbeddingRoute, isDecisionRoute } from '@shared/operations/requestKind';
import { useSearchState } from '@shared/operations/useSearchState';
import { ApiError } from '@shared/query/http';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserSession } from '../data';
import { RecordsHeader } from '../components/RecordsHeader';
import '../features/debug/debug-v2.css';
import { TestCommand } from '../features/debug/TestCommand';
import { useDebugConfirmation, useDebugV2 } from '../features/debug/useDebugV2';
import type { DebugObserverStatus } from '../features/debug/v2stream';
import {
  safeRequestJSON,
  valuePresence,
  type DebugEndReason,
  type DebugGapReason,
  type DebugMode,
  type DebugTrace,
  type Presence,
} from '../features/debug/v2types';

const PARAMETER_ORDER = [
  'model',
  'stream',
  'temperature',
  'top_p',
  'max_tokens',
  'tools',
  'tool_choice',
  'response_format',
] as const;
const EMBEDDING_PARAMETER_ORDER = [
  'model',
  'input',
  'encoding_format',
  'dimensions',
  'user',
] as const;

const ROUTE_LABEL_KEYS = {
  openai_chat_completions: 'user.debug.state.route.openaiChatCompletions',
  charity_chat_completions: 'user.debug.state.route.charityChatCompletions',
  openai_embeddings: 'user.debug.state.route.openaiEmbeddings',
  charity_embeddings: 'user.debug.state.route.charityEmbeddings',
  openai_images_generations: 'user.debug.state.route.openaiImagesGenerations',
  charity_images_generations: 'user.debug.state.route.charityImagesGenerations',
  openai_decisions: 'user.debug.state.route.openaiDecisions',
  charity_decisions: 'user.debug.state.route.charityDecisions',
  openai_responses: 'common.operations.logs.route.openai_responses',
  charity_responses: 'common.operations.logs.route.charity_responses',
  openai_responses_compact: 'common.operations.logs.route.openai_responses_compact',
  charity_responses_compact: 'common.operations.logs.route.charity_responses_compact',
  openai_responses_input_tokens: 'common.operations.logs.route.openai_responses_input_tokens',
  charity_responses_input_tokens: 'common.operations.logs.route.charity_responses_input_tokens',
  openai_completions: 'common.operations.logs.route.openai_completions',
  charity_completions: 'common.operations.logs.route.charity_completions',
  openai_images_edits: 'common.operations.logs.route.openai_images_edits',
  charity_images_edits: 'common.operations.logs.route.charity_images_edits',
  openai_images_variations: 'common.operations.logs.route.openai_images_variations',
  charity_images_variations: 'common.operations.logs.route.charity_images_variations',
  openai_audio_speech: 'common.operations.logs.route.openai_audio_speech',
  charity_audio_speech: 'common.operations.logs.route.charity_audio_speech',
  openai_audio_transcriptions: 'common.operations.logs.route.openai_audio_transcriptions',
  charity_audio_transcriptions: 'common.operations.logs.route.charity_audio_transcriptions',
  openai_audio_translations: 'common.operations.logs.route.openai_audio_translations',
  charity_audio_translations: 'common.operations.logs.route.charity_audio_translations',
  openai_moderations: 'common.operations.logs.route.openai_moderations',
  charity_moderations: 'common.operations.logs.route.charity_moderations',
  openai_rerank: 'common.operations.logs.route.openai_rerank',
  charity_rerank: 'common.operations.logs.route.charity_rerank',
  openai_systemone: 'common.operations.logs.route.openai_systemone',
  charity_systemone: 'common.operations.logs.route.charity_systemone',
} as const satisfies Record<DebugTrace['request']['route_kind'], string>;

const TRACE_STATE_LABEL_KEYS = {
  capturing: 'user.debug.state.trace.capturing',
  terminal: 'user.debug.state.trace.terminal',
} as const satisfies Record<DebugTrace['state'], string>;

const RESULT_LABEL_KEYS = {
  response: 'user.debug.state.result.response',
  synthetic: 'user.debug.state.result.synthetic',
} as const satisfies Record<NonNullable<DebugTrace['upstream_result']>['result_kind'], string>;

const SOURCE_LABEL_KEYS = {
  platform: 'user.debug.state.source.platform',
  upstream: 'user.debug.state.source.upstream',
} as const satisfies Record<NonNullable<DebugTrace['caller_result']>['source'], string>;

const MODE_LABEL_KEYS = {
  dry: 'user.debug.state.mode.dry',
  live: 'user.debug.state.mode.live',
} as const satisfies Record<DebugMode, string>;

const OBSERVER_LABEL_KEYS = {
  connecting: 'user.debug.state.observer.connecting',
  connected: 'user.debug.state.observer.connected',
  reconnecting: 'user.debug.state.observer.reconnecting',
  disconnected: 'user.debug.state.observer.disconnected',
} as const satisfies Record<DebugObserverStatus, string>;

const GAP_LABEL_KEYS = {
  cursor_invalid: 'user.debug.state.gap.cursorInvalid',
  process_restart: 'user.debug.state.gap.processRestart',
  ring_expired: 'user.debug.state.gap.ringExpired',
  ring_evicted: 'user.debug.state.gap.ringEvicted',
  slow_consumer: 'user.debug.state.gap.slowConsumer',
} as const satisfies Record<DebugGapReason, string>;

const END_LABEL_KEYS = {
  stopped: 'user.debug.state.end.stopped',
  replaced: 'user.debug.state.end.replaced',
  idle_expired: 'user.debug.state.end.idleExpired',
  absolute_expired: 'user.debug.state.end.absoluteExpired',
  auth_revoked: 'user.debug.state.end.authRevoked',
  account_banned: 'user.debug.state.end.accountBanned',
  account_deleted: 'user.debug.state.end.accountDeleted',
  shutdown: 'user.debug.state.end.shutdown',
} as const satisfies Record<DebugEndReason, string>;

const PRESENCE_LABEL_KEYS = {
  missing: 'user.debug.state.presence.missing',
  null: 'user.debug.state.presence.null',
  false: 'user.debug.state.presence.false',
  zero: 'user.debug.state.presence.zero',
  'empty-string': 'user.debug.state.presence.emptyString',
  'empty-array': 'user.debug.state.presence.emptyArray',
  'empty-object': 'user.debug.state.presence.emptyObject',
  value: 'user.debug.state.presence.value',
} as const satisfies Record<Presence, string>;

function RequestDetails({ trace }: { trace: DebugTrace }) {
  const { t } = useTranslation();
  const parsed = safeRequestJSON(trace);
  const [formatted, setFormatted] = useState(false);
  const raw = trace.request.body.text;
  const displayed = formatted && parsed !== null ? JSON.stringify(parsed, null, 2) : raw;
  const root =
    parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  const titleId = trace.trace_id + '-request';
  return (
    <section aria-labelledby={titleId}>
      <h3 id={titleId}>{t('user.debug.request.title')}</h3>
      <p>{t('user.debug.request.ownerOnly')}</p>
      {trace.request.possible_ignored_parameters?.length ? (
        <Note title={t('samplingPolicy.preview')} tone="info">
          <code className="nb-wrap-anywhere">
            {trace.request.possible_ignored_parameters.join(', ')}
          </code>
          <p>{t('samplingPolicy.previewHelp')}</p>
        </Note>
      ) : null}
      {Array.isArray(root?.messages) ? (
        <MessagesView messages={root.messages} />
      ) : root && hasOwn(root, 'messages') ? (
        <dl>
          <MessageField name="messages" value={root.messages} />
        </dl>
      ) : null}
      <dl className="debug-v2-presence">
        {(isEmbeddingRoute(trace.request.route_kind)
          ? EMBEDDING_PARAMETER_ORDER
          : isDecisionRoute(trace.request.route_kind)
            ? [
                'model',
                'input',
                'questions',
                'prompt_cache_key',
                'prompt_cache_options',
                'safety_identifier',
              ]
            : PARAMETER_ORDER
        ).map((name) => {
          const present = Boolean(root && Object.prototype.hasOwnProperty.call(root, name));
          const value = root?.[name];
          const presence = valuePresence(value, present);
          return (
            <div key={name}>
              <dt>
                <BreakableIdentifier value={name} />
              </dt>
              <dd>
                <code>{t(PRESENCE_LABEL_KEYS[presence])}</code>
                {present ? (
                  <dl>
                    <MessageField name={name} value={value} />
                  </dl>
                ) : null}
              </dd>
            </div>
          );
        })}
      </dl>
      <Fold
        plain
        title={t(
          trace.request.body.truncated
            ? 'user.debug.request.rawBodyTruncated'
            : 'user.debug.request.rawBody',
          { bytes: trace.request.body.byte_count },
        )}
      >
        {raw !== null && raw !== undefined ? (
          <div className="nb-actions">
            {parsed !== null ? (
              <button
                type="button"
                aria-pressed={formatted}
                className="nb-btn nb-btn--secondary"
                onClick={() => setFormatted(!formatted)}
              >
                {t('common.diagnostics.formatJson')}
              </button>
            ) : null}
            <CopyValue
              value={displayed ?? ''}
              showValue={false}
              label={t('user.debug.request.title')}
            />
          </div>
        ) : null}
        <pre className="debug-v2-json">
          {displayed ??
            t('user.debug.request.base64Body', {
              characters: trace.request.body.base64?.length ?? 0,
            })}
        </pre>
      </Fold>
    </section>
  );
}

function TraceCard({ trace }: { trace: DebugTrace }) {
  const formatDateTime = useDateTimeFormatter();
  const { t } = useTranslation();
  const status = trace.caller_result?.http_status ?? trace.upstream_result?.status_code;
  const summary = [
    formatDateTime(trace.created_at),
    status == null ? null : `HTTP ${status}`,
    trace.upstream_result
      ? `${trace.upstream_result.usage.charge} ${t('common.creditsUnit')}`
      : null,
    trace.caller_result?.error_code ?? trace.upstream_result?.upstream_code,
  ]
    .filter(Boolean)
    .join(' · ');
  const upstreamTitleId = trace.trace_id + '-upstream';
  const callerTitleId = trace.trace_id + '-caller';
  return (
    <Card className="debug-v2-trace">
      <Fold
        plain
        lazy
        summary={<BreakableIdentifier value={summary} />}
        title={
          <>
            {t(ROUTE_LABEL_KEYS[trace.request.route_kind])} ·{' '}
            <ModelCallName value={trace.request.model} /> · {t(TRACE_STATE_LABEL_KEYS[trace.state])}
          </>
        }
      >
        <div className="debug-v2-sections">
          <RequestDetails trace={trace} />
          <section aria-labelledby={upstreamTitleId}>
            <h3 id={upstreamTitleId}>{t('user.debug.upstream.title')}</h3>
            {trace.upstream_result ? (
              <dl className="debug-v2-presence">
                <div>
                  <dt>{t('user.debug.upstream.kind')}</dt>
                  <dd>{t(RESULT_LABEL_KEYS[trace.upstream_result.result_kind])}</dd>
                </div>
                <div>
                  <dt>{t('user.debug.upstream.status')}</dt>
                  <dd>{trace.upstream_result.status_code ?? t('common.none')}</dd>
                </div>
                <div>
                  <dt>{t('user.debug.upstream.safeCode')}</dt>
                  <dd>
                    <BreakableIdentifier
                      value={trace.upstream_result.upstream_code ?? t('common.none')}
                    />
                  </dd>
                </div>
                <div>
                  <dt>{t('user.debug.upstream.safeDiagnostic')}</dt>
                  <dd>{trace.upstream_result.diag ?? t('common.none')}</dd>
                </div>
                <div>
                  <dt>{t('user.debug.upstream.charge')}</dt>
                  <dd>
                    {trace.upstream_result.usage.charge} {t('common.creditsUnit')}
                  </dd>
                </div>
                {typeof trace.upstream_result.gateway_user_attribution_sent === 'boolean' ? (
                  <div>
                    <dt>{t('common.gatewayAttribution.label')}</dt>
                    <dd>
                      {t(
                        trace.upstream_result.gateway_user_attribution_sent
                          ? 'common.gatewayAttribution.sent'
                          : 'common.gatewayAttribution.notSent',
                      )}
                    </dd>
                  </div>
                ) : null}
              </dl>
            ) : (
              <p>
                {t(
                  trace.state === 'capturing'
                    ? 'user.debug.upstream.awaitingProjection'
                    : 'user.debug.upstream.notDispatched',
                )}
              </p>
            )}
            <p className="inline-notice">{t('user.debug.upstream.rawSuppressed')}</p>
          </section>
          <section aria-labelledby={callerTitleId}>
            <h3 id={callerTitleId}>{t('user.debug.caller.title')}</h3>
            {trace.caller_result ? (
              <dl className="debug-v2-presence">
                <div>
                  <dt>{t('user.debug.caller.httpStatus')}</dt>
                  <dd>{trace.caller_result.http_status}</dd>
                </div>
                <div>
                  <dt>{t('user.debug.caller.errorCode')}</dt>
                  <dd>
                    <BreakableIdentifier
                      value={trace.caller_result.error_code ?? t('common.none')}
                    />
                  </dd>
                </div>
                <div>
                  <dt>{t('user.debug.caller.source')}</dt>
                  <dd>{t(SOURCE_LABEL_KEYS[trace.caller_result.source])}</dd>
                </div>
                <div>
                  <dt>{t('user.debug.caller.message')}</dt>
                  <dd>{trace.caller_result.message}</dd>
                </div>
              </dl>
            ) : (
              <p>{t('user.debug.caller.notTerminal')}</p>
            )}
          </section>
        </div>
      </Fold>
    </Card>
  );
}

function mutationErrorKey(error: unknown): string | null {
  if (error instanceof ApiError && (error.status === 409 || error.status === 404))
    return 'user.debug.error.sessionChanged';
  if (error instanceof ApiError && error.status === 0) return 'user.debug.error.resultUnknown';
  return null;
}

export function DebugPage() {
  const accountId = useUserSession(false).data?.user.id;
  return accountId ? <AccountDebugPage key={accountId} accountId={accountId} /> : <LoadingState />;
}

function AccountDebugPage({ accountId }: { accountId: string }) {
  const formatDateTime = useDateTimeFormatter();
  const { t } = useTranslation();
  const debug = useDebugV2(accountId);
  const [searchParams] = useSearchState();

  const session = debug.view.session;
  const { pending, changed, setConfirmation } = useDebugConfirmation(session);
  const confirmation = pending?.action;
  const changedNotice = useRef<HTMLParagraphElement>(null);
  // The replacement may arrive after the dialog has already returned focus.
  // Restoring its status and dates can push that notice below the viewport.
  useLayoutEffect(() => {
    const notice = changedNotice.current;
    if (!changed || !session.active || !notice || document.activeElement !== notice) return;
    const bounds = notice.getBoundingClientRect();
    if (bounds.bottom > window.innerHeight || bounds.top < 0) {
      notice.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  }, [changed, session.active]);
  const localizedMutationErrorKey = debug.mutationError
    ? mutationErrorKey(debug.mutationError)
    : null;
  const mutationErrorMessage = localizedMutationErrorKey
    ? t(localizedMutationErrorKey)
    : debug.mutationError instanceof Error
      ? debug.mutationError.message
      : t('user.debug.error.operationFailed');
  const confirmationCopy = useMemo(
    () =>
      ({
        live: [
          t('user.debug.confirm.liveTitle'),
          t('user.debug.confirm.liveBody'),
          t('user.debug.confirm.liveAction'),
        ],
        stop: [
          t('user.debug.confirm.stopTitle'),
          t(
            session.active && session.inflight_count > 0
              ? 'user.debug.confirm.stopInflightBody'
              : 'user.debug.confirm.stopIdleBody',
          ),
          t('user.debug.confirm.stopAction'),
        ],
        replace: [
          t('user.debug.confirm.replaceTitle'),
          t(
            session.active && session.inflight_count > 0
              ? 'user.debug.confirm.replaceInflightBody'
              : 'user.debug.confirm.replaceIdleBody',
          ),
          t('user.debug.confirm.replaceAction'),
        ],
      }) as const,
    [session, t],
  );

  if (debug.authority.isPending) {
    return (
      <div className="page nb-stack">
        <RecordsHeader description={t('user.debug.descriptionShort')} />
        <LoadingState />
      </div>
    );
  }
  if (debug.authority.error && !debug.authority.data) {
    return (
      <div className="page nb-stack">
        <RecordsHeader description={t('user.debug.descriptionShort')} />
        <ErrorState error={debug.authority.error} onRetry={() => void debug.authority.refetch()} />
      </div>
    );
  }

  return (
    <div className="page nb-stack debug-page">
      <RecordsHeader
        description={t('user.debug.description')}
        actions={
          !session.active ? (
            <button
              className="nb-btn nb-btn--primary"
              type="button"
              disabled={debug.mutating}
              onClick={() => {
                setConfirmation(null);
                void debug.start();
              }}
            >
              {t('user.debug.actions.start')}
            </button>
          ) : null
        }
      />
      {!session.active && debug.mutationError ? (
        <p className="field-error" role="alert">
          {mutationErrorMessage}
        </p>
      ) : null}
      {debug.authority.error ? (
        <ErrorState error={debug.authority.error} onRetry={() => void debug.authority.refetch()} />
      ) : null}
      <Card>
        <h2>{t('user.debug.connection.title')}</h2>
        {session.active ? (
          <Note tone="warn" role="status">
            {t(
              session.mode === 'live'
                ? 'user.debug.banner.activeLive'
                : 'user.debug.banner.activeDry',
            )}
          </Note>
        ) : null}
        <div className="nb-stats debug-v2-status">
          <div className="nb-stat">
            <div className="nb-stat__label">{t('user.debug.connection.observer')}</div>
            <div className="nb-stat__value">
              <StatusBadge
                tone={
                  !session.active
                    ? 'neutral'
                    : debug.observer === 'connected'
                      ? 'ok'
                      : debug.observer === 'connecting' || debug.observer === 'reconnecting'
                        ? 'warn'
                        : 'neutral'
                }
              >
                {t(
                  session.active
                    ? OBSERVER_LABEL_KEYS[debug.observer]
                    : 'user.debug.state.session.stopped',
                )}
              </StatusBadge>
            </div>
          </div>
          <div className="nb-stat debug-v2-mode">
            <div className="nb-stat__label">{t('user.debug.connection.mode')}</div>
            <div className="nb-stat__value">
              {session.active ? t(MODE_LABEL_KEYS[session.mode]) : t('common.none')}
            </div>
          </div>
          <div className="nb-stat">
            <div className="nb-stat__label">{t('user.debug.connection.inFlight')}</div>
            <div className="nb-stat__value">{session.active ? session.inflight_count : 0}</div>
          </div>
        </div>
        {session.active ? (
          <dl className="nb-facts debug-v2-lifetime">
            <div>
              <dt>{t('user.debug.connection.expiry')}</dt>
              <dd>{formatDateTime(session.expires_at)}</dd>
            </div>
            <div>
              <dt>{t('user.debug.connection.idleExpiry')}</dt>
              <dd>{formatDateTime(session.idle_expires_at)}</dd>
            </div>
            <div>
              <dt>{t('user.debug.connection.revision')}</dt>
              <dd>{session.revision}</dd>
            </div>
          </dl>
        ) : null}
        {debug.view.gap ? (
          <p className="inline-notice" role="status">
            {t('user.debug.connection.gap', { reason: t(GAP_LABEL_KEYS[debug.view.gap]) })}
          </p>
        ) : null}
        {debug.view.end ? (
          <p className="inline-notice" role="status">
            {t('user.debug.connection.ended', {
              reason: t(END_LABEL_KEYS[debug.view.end]),
              count: debug.view.cancelled_inflight_count,
            })}
          </p>
        ) : null}
        {debug.streamError ? (
          <ErrorState error={debug.streamError} onRetry={debug.connect} />
        ) : null}
      </Card>

      {changed ? (
        <p
          ref={changedNotice}
          tabIndex={-1}
          role="alert"
          className="nb-note nb-note--warn debug-v2-confirmation-change"
        >
          {t('user.debug.error.sessionChanged')}
        </p>
      ) : null}
      {session.active ? (
        <Card>
          <h2>{t('user.debug.operations.title')}</h2>
          {session.mode === 'dry' ? (
            <p className="nb-sub">{t('user.debug.confirm.liveBody')}</p>
          ) : null}
          <div className="debug-v2-actions">
            {debug.observer === 'disconnected' ? (
              <button className="nb-btn nb-btn--secondary" type="button" onClick={debug.connect}>
                {t('user.debug.operations.attachObserver')}
              </button>
            ) : null}
            {session.mode === 'dry' ? (
              <button
                className="nb-btn nb-btn--secondary"
                type="button"
                disabled={debug.mutating}
                onClick={() => setConfirmation({ action: 'live', session })}
              >
                {t('user.debug.operations.enableLive')}
              </button>
            ) : (
              <button
                className="nb-btn nb-btn--secondary"
                type="button"
                disabled={debug.mutating}
                onClick={() => {
                  setConfirmation(null);
                  void debug.setMode('dry', session);
                }}
              >
                {t('user.debug.operations.returnDry')}
              </button>
            )}
            <button
              className="nb-btn nb-btn--danger"
              type="button"
              disabled={debug.mutating}
              onClick={() => setConfirmation({ action: 'stop', session })}
            >
              {t('user.debug.operations.stop')}
            </button>
            <button
              className="nb-btn nb-btn--secondary"
              type="button"
              disabled={debug.mutating}
              onClick={() => setConfirmation({ action: 'replace', session })}
            >
              {t('user.debug.operations.startOver')}
            </button>
          </div>
          {!changed && debug.mutationError ? (
            <p className="field-error" role="alert">
              {mutationErrorMessage}
            </p>
          ) : null}
        </Card>
      ) : null}

      <Fold
        key={searchParams.toString()}
        lazy
        defaultOpen={searchParams.has('model')}
        title={t('user.debug.quickCurl.title')}
      >
        <TestCommand
          params={searchParams}
          mode={
            debug.authority.error || debug.mutating || debug.streamError
              ? 'unknown'
              : session.active
                ? session.mode
                : 'off'
          }
        />
      </Fold>

      <Fold title={t('user.records.debugResults')}>
        <div className="records-debug-results">
          <DataTable<readonly [string, string, number, string]>
            caption={`${t('user.records.case')} · ${t('user.records.clientResult')}`}
            columns={[
              {
                key: 'case',
                header: t('user.records.case'),
                cell: 'title',
                render: ([mode]) => t(mode),
              },
              {
                key: 'result',
                header: t('user.records.clientResult'),
                cell: 'meta',
                render: ([, code, status]) => (
                  <>
                    <code>
                      <BreakableIdentifier value={code} />
                    </code>{' '}
                    ({status})
                  </>
                ),
              },
              {
                key: 'explanation',
                header: t('user.records.explanation'),
                cell: 'meta',
                render: ([, , , description]) => t(description),
              },
            ]}
            rows={
              [
                [
                  'user.debug.state.mode.dry',
                  'debug_dry_run_intercepted',
                  422,
                  'user.debug.fixedResults.dryIntercepted',
                ],
                [
                  'user.debug.state.mode.live',
                  'debug_live_result_captured',
                  422,
                  'user.debug.fixedResults.liveCaptured',
                ],
                [
                  'user.records.cancelled',
                  'debug_live_cancelled',
                  409,
                  'user.debug.fixedResults.liveCancelled',
                ],
              ] as const
            }
            rowKey={([, code]) => code}
          />
          <p>
            {t('user.debug.fixedResults.callerKeyPrefix')} <code>&#36;NONBIRI_KEY</code>{' '}
            {t('user.debug.fixedResults.callerKeySuffix')}
          </p>
        </div>
      </Fold>

      <Card className="debug-v2-traces" aria-labelledby="debug-traces-title">
        <h2 id="debug-traces-title">{t('user.debug.requests.title')}</h2>
        {!session.active ? (
          <EmptyState
            title={t('user.debug.requests.noSessionTitle')}
            body={t('user.debug.requests.noSessionBody')}
          />
        ) : debug.view.traces.length === 0 ? (
          <EmptyState
            title={t('user.debug.requests.emptyTitle')}
            body={t('user.debug.requests.emptyBody')}
          />
        ) : (
          debug.view.traces.map((trace) => <TraceCard key={trace.trace_id} trace={trace} />)
        )}
      </Card>

      {pending && confirmation && session.active ? (
        <ConfirmDialog
          open
          returnFocusRef={changedNotice}
          title={confirmationCopy[confirmation][0]}
          description={confirmationCopy[confirmation][1]}
          confirmLabel={confirmationCopy[confirmation][2]}
          danger
          busy={debug.mutating}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => {
            const current = confirmation;
            const target = pending.session;
            setConfirmation(null);
            if (current === 'live') void debug.setMode('live', target);
            else if (current === 'stop') void debug.stop(target, target.inflight_count > 0);
            else void debug.replace(target, target.inflight_count > 0);
          }}
        />
      ) : null}
    </div>
  );
}
