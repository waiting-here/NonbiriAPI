import { hasOwn } from '../utils/hasOwn';
import { LogReadError, logAccessLost } from './logReadAccess';
import { Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { withWordBreaks } from '@shared/components/messageText';
import { Fold } from '@shared/components/ui/Fold';
import { useCopyFeedback } from '@shared/components/useCopyFeedback';
import {
  errorBytes,
  getErrorBody,
  getErrorList,
  getSource,
  type DiagnosticRole,
  type ErrorBody,
  type ErrorPage,
  type SourceFacts,
} from './api';
import type { FormattedError } from './formatError';
import { sourceFlagLabel, sourceQualityLabel } from './sourceLabels';
import { fieldLabel } from '@shared/riskAudit/copy';
import './observability.css';

const sourceTerms = [
  '来源',
  '详情',
  '暂不可用',
  '记录',
  '请求头',
  '客户端',
  '自报',
  '线索',
  '可信',
  '代理',
  '地址',
] as const;

export function RequestSource(props: { role: DiagnosticRole; requestID: string }) {
  return <ScopedRequestSource key={props.role + ':' + props.requestID} {...props} />;
}

function ScopedRequestSource({ role, requestID }: { role: DiagnosticRole; requestID: string }) {
  const { t } = useTranslation();
  const report = useContext(LogReadError);
  const [source, setSource] = useState<SourceFacts | null>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    getSource(role, requestID, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setSource(value);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (logAccessLost(error)) report(error);
        setError(true);
      });
    return () => controller.abort();
  }, [role, requestID, report]);
  if (error)
    return (
      <p role="status">
        {withWordBreaks(t('common.diagnostics.sourceDetailsAreUnavailable'), sourceTerms)}
      </p>
    );
  if (source === undefined)
    return (
      <p role="status" aria-busy="true">
        {t('common.loading')}
      </p>
    );
  if (source === null)
    return <p>{withWordBreaks(t('common.diagnostics.noSourceDetailsRecorded'), sourceTerms)}</p>;
  return <RequestSourceDetails source={source} />;
}

/** Show source addresses as plain text. Let the browser wrap at host labels
 * without inserting whitespace into a selection or changing the recorded value. */
function SourceAddress({ value }: { value: string }) {
  const prefix = value.match(/^https?:\/\//u)?.[0];
  if (!prefix) return value;
  const parts = value.slice(prefix.length).split(/(?=[./])/u, 17);
  // Avoid creating a node per character for a punctuation-heavy header.
  if (parts.length === 17) return value;
  return (
    <>
      {prefix}
      {parts.map((part, index) => (
        <Fragment key={index}>
          <wbr />
          {part}
        </Fragment>
      ))}
    </>
  );
}

export function RequestSourceDetails({ source }: { source: SourceFacts }) {
  const { t } = useTranslation();
  const labels = { ip: t('common.riskAudit.ip'), quality: t('common.riskAudit.quality') };
  const fields = Object.entries(source).filter(([key]) => key !== 'quality');
  // An invalid or fully truncated header can have quality flags but no stored value.
  for (const [key, flags] of Object.entries(source.quality ?? {})) {
    if (!hasOwn(source, key) && Object.values(flags).some(Boolean)) fields.push([key, '']);
  }
  return (
    <section className="request-diagnostics" aria-label={t('common.diagnostics.requestSource')}>
      <p>
        {withWordBreaks(t('common.diagnostics.clientHeadersAreSelfreportedClues'), sourceTerms)}
      </p>
      <dl className="nb-facts nb-facts--inline request-source-fields">
        {fields.map(([key, value]) => {
          const flags = Object.entries(source.quality?.[key] ?? {})
            .filter(([, flag]) => flag)
            .map(([flag]) => sourceFlagLabel(flag, t))
            .join(' · ');
          return (
            <div key={key}>
              <dt>{key === 'ip_quality' ? labels.quality : fieldLabel(key, labels)}</dt>
              <dd>
                {key === 'ip_quality' ? (
                  withWordBreaks(sourceQualityLabel(String(value), t), sourceTerms)
                ) : key === 'origin' || key === 'referer' || key === 'http_referer' ? (
                  <SourceAddress value={String(value)} />
                ) : (
                  String(value)
                )}
                {flags && <span className="nb-small">{value ? ` (${flags})` : flags}</span>}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

export function AttemptErrors(props: {
  role: DiagnosticRole;
  requestID: string;
  attempt: number;
  readMetadata?: boolean;
}) {
  return (
    <ScopedAttemptErrors
      key={props.role + ':' + props.requestID + ':' + props.attempt}
      {...props}
    />
  );
}

function ScopedAttemptErrors({
  role,
  requestID,
  attempt,
  readMetadata,
}: {
  readMetadata?: boolean;
  role: DiagnosticRole;
  requestID: string;
  attempt: number;
}) {
  const report = useContext(LogReadError);
  const { t } = useTranslation();
  const [page, setPage] = useState<ErrorPage>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const load = useCallback(
    (after = 0) => {
      controller.current?.abort();
      const request = new AbortController();
      controller.current = request;
      return getErrorList(role, requestID, attempt, after, request.signal).then(
        (result) => {
          if (request.signal.aborted) return;
          setPage(result);
          setFailed(false);
          setBusy(false);
        },
        (error) => {
          if (request.signal.aborted) return;
          if (logAccessLost(error)) report(error);
          setFailed(true);
          setBusy(false);
        },
      );
    },
    [role, requestID, attempt, report],
  );
  const startLoad = (after = 0) => {
    setBusy(true);
    setFailed(false);
    void load(after);
  };
  const loading = busy || (readMetadata && !page && !failed);
  useEffect(() => {
    if (readMetadata) void load();
  }, [readMetadata, load]);
  return (
    <section className="request-diagnostics">
      <button
        className="nb-btn nb-btn--secondary"
        type="button"
        disabled={loading}
        onClick={() => startLoad()}
      >
        {t('common.diagnostics.upstreamErrorDetails')}
      </button>
      {failed && <p role="alert">{t('common.diagnostics.couldNotLoadDiagnostics')}</p>}
      {page && page.data.length === 0 && <p>{t('common.diagnostics.noErrorBodyWasRecorded')}</p>}
      {page?.data.map((error, index) => (
        <Fold
          key={error.event_seq}
          plain
          defaultOpen={index === 0}
          title={
            <>
              {t('common.diagnostics.errorEvent')} {error.event_seq} · HTTP{' '}
              {error.http_status ?? '—'} · {error.bytes_saved} B{' '}
              {error.truncated ? t('common.diagnostics.truncated') : ''}
            </>
          }
        >
          {error.save_state === 'saved' ? (
            <LazyErrorBody
              role={role}
              requestID={requestID}
              attempt={attempt}
              event={error.event_seq}
            />
          ) : (
            <p>
              {error.save_state === 'capacity_exhausted'
                ? t('common.diagnostics.rawBodyWasNotSavedBecauseThe')
                : error.failure_reason === 'read_failure'
                  ? t('common.diagnostics.rawBodyReadFailed')
                  : error.failure_reason === 'storage_failure'
                    ? t('common.diagnostics.rawBodyStorageFailed')
                    : t('common.diagnostics.rawBodyUnspecifiedFailure')}
            </p>
          )}
        </Fold>
      ))}
      {page?.next_after != null && (
        <button
          className="nb-btn nb-btn--secondary"
          type="button"
          disabled={loading}
          onClick={() => startLoad(page.next_after!)}
        >
          {t('common.diagnostics.nextEvents')}
        </button>
      )}
    </section>
  );
}

function LazyErrorBody({
  role,
  requestID,
  attempt,
  event,
}: {
  role: DiagnosticRole;
  requestID: string;
  attempt: number;
  event: number;
}) {
  const report = useContext(LogReadError);
  const { t } = useTranslation();
  const [body, setBody] = useState<ErrorBody>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function load() {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setFailed(false);
    try {
      const result = await getErrorBody(role, requestID, attempt, event, request.signal);
      if (!request.signal.aborted) setBody(result);
    } catch (error) {
      if (!request.signal.aborted) {
        if (logAccessLost(error)) report(error);
        setFailed(true);
      }
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }
  return body ? (
    <RawErrorViewer body={body} domainPrivacy />
  ) : (
    <>
      <button
        className="nb-btn nb-btn--secondary"
        type="button"
        disabled={busy}
        onClick={() => void load()}
      >
        {t('common.diagnostics.loadOriginalBody')}
      </button>
      {failed && <p role="alert">{t('common.diagnostics.couldNotLoadTheErrorBody')}</p>}
    </>
  );
}

// Only interpret a small, complete problem response that was explicitly loaded.
// Keep arbitrary server text and URLs out of the hint and its actions.
function reportedCloudflareLimit(body: ErrorBody, size: number) {
  if (
    body.http_status !== 429 ||
    body.save_state !== 'saved' ||
    body.truncated ||
    body.failure_reason ||
    body.encoding !== 'utf-8' ||
    size > 16 * 1024 ||
    !/^application\/(?:problem\+)?json(?:\s*;|$)/i.test(body.content_type)
  )
    return;
  let problem: unknown;
  try {
    problem = JSON.parse(body.body);
  } catch {
    return;
  }
  if (!problem || typeof problem !== 'object' || Array.isArray(problem)) return;
  const fields = problem as Record<string, unknown>;
  if (
    fields.status !== 429 ||
    fields.error_code !== 1015 ||
    fields.error_name !== 'rate_limited' ||
    typeof fields.type !== 'string' ||
    !fields.type.startsWith('https://developers.cloudflare.com/')
  )
    return;
  const seconds = fields.retry_after;
  return {
    seconds:
      fields.retryable === true &&
      typeof seconds === 'number' &&
      Number.isSafeInteger(seconds) &&
      seconds > 0
        ? seconds
        : null,
  };
}

export function RawErrorViewer({
  body,
  domainPrivacy = false,
}: {
  body: ErrorBody;
  domainPrivacy?: boolean;
}) {
  const { t } = useTranslation();
  const decoded = useMemo(() => {
    try {
      const bytes = errorBytes(body);
      let text: string | undefined;
      return {
        bytes,
        text: () => (text ??= new TextDecoder().decode(bytes)),
        limit: reportedCloudflareLimit(body, bytes.length),
      };
    } catch {
      return null;
    }
  }, [body]);
  const synthetic = body.content_type === 'application/vnd.nonbiriapi.image-diagnostic+json';
  const emptyBody =
    body.save_state === 'saved' && body.bytes_saved === 0 && decoded?.bytes.length === 0;
  const [formatted, setFormatted] = useState<string>();
  const [formatting, setFormatting] = useState(false);
  const [notice, setNotice] = useState('');
  const [showRaw, setShowRaw] = useState(true);
  const worker = useRef<Worker | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      worker.current?.terminate();
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  function format() {
    if (!decoded) return;
    worker.current?.terminate();
    if (timer.current) clearTimeout(timer.current);
    setFormatting(true);
    setNotice('');
    try {
      const current = new Worker(new URL('./errorFormatter.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.current = current;
      const finish = () => {
        current.terminate();
        setFormatting(false);
        if (timer.current) clearTimeout(timer.current);
      };
      current.onmessage = (event: MessageEvent<FormattedError>) => {
        finish();
        if (event.data.text !== undefined) {
          setFormatted(event.data.text);
          setShowRaw(false);
        } else setNotice(t('common.diagnostics.formattingIsUnavailableUseTheOriginalText'));
      };
      current.onerror = () => {
        finish();
        setNotice(t('common.diagnostics.formattingIsUnavailable'));
      };
      timer.current = setTimeout(() => {
        finish();
        setNotice(t('common.diagnostics.formattingTimedOut'));
      }, 2000);
      current.postMessage({ raw: decoded.text(), truncated: body.truncated });
    } catch {
      setFormatting(false);
      setNotice(t('common.diagnostics.formattingIsUnavailable'));
    }
  }
  function download() {
    if (!decoded) return;
    const url = URL.createObjectURL(
      new Blob([decoded.bytes], { type: 'application/octet-stream' }),
    );
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `upstream-error-${body.event_seq}.bin`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  const displayText = useCallback(
    () => (showRaw ? decoded?.text() : (formatted ?? decoded?.text())) ?? '',
    [decoded, formatted, showRaw],
  );
  const { copy, copied, failed } = useCopyFeedback(displayText);
  if (!decoded) return <p role="alert">{t('common.diagnostics.couldNotLoadTheErrorBody')}</p>;
  return (
    <div className="request-diagnostics">
      {body.ipv4_redacted && (
        <p role="status">
          {t(
            domainPrivacy
              ? 'common.diagnostics.logPrivacyRedacted'
              : 'common.diagnostics.ipv4Redacted',
          )}
        </p>
      )}
      {decoded.limit && (
        <p role="status">
          {decoded.limit.seconds === null
            ? t('common.diagnostics.cloudflareRateLimit')
            : t('common.diagnostics.cloudflareRateLimitWait', { seconds: decoded.limit.seconds })}
        </p>
      )}
      {synthetic && (
        <p role="status">{t('common.diagnostics.thisIsASafeDiagnosticSummaryGenerated')}</p>
      )}
      {body.truncated && <p role="status">{t('common.diagnostics.theBodyWasTruncatedAt1Mib')}</p>}
      {body.encoding === 'base64' && (
        <p>{t('common.diagnostics.nonutf8BytesAreReplacedForDisplayDownload')}</p>
      )}
      <div className="diagnostic-actions">
        <button
          className="nb-btn nb-btn--secondary"
          type="button"
          disabled={emptyBody || body.truncated || body.encoding === 'base64' || formatting}
          onClick={format}
        >
          {t('common.diagnostics.formatJson')}
        </button>
        {formatted && (
          <button
            className="nb-btn nb-btn--secondary"
            type="button"
            onClick={() => setShowRaw((value) => !value)}
          >
            {showRaw
              ? t('common.diagnostics.formatted')
              : synthetic
                ? t('common.diagnostics.summaryText')
                : t('common.diagnostics.original')}
          </button>
        )}
        <button
          className="nb-btn nb-btn--secondary"
          type="button"
          disabled={emptyBody}
          onClick={() => void copy()}
        >
          {t('common.diagnostics.copyText')}
        </button>
        <button className="nb-btn nb-btn--secondary" type="button" onClick={download}>
          {synthetic
            ? t('common.diagnostics.downloadDiagnosticSummary')
            : t('common.diagnostics.downloadOriginal')}
        </button>
      </div>
      {(copied || failed) && (
        <p role="status">
          {t(copied ? 'common.diagnostics.copied' : 'common.diagnostics.copyFailed')}
        </p>
      )}
      <Fold
        title={t('common.diagnostics.bodyPreview')}
        defaultOpen={body.bytes_saved <= 16_384}
        lazy
      >
        {emptyBody && !synthetic ? (
          <p>{t('common.diagnostics.savedBodyEmpty')}</p>
        ) : (
          <BodyPreview text={displayText} />
        )}
      </Fold>
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}

function BodyPreview({ text }: { text: () => string }) {
  return <pre>{text()}</pre>;
}
