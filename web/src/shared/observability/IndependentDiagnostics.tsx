import { validUserID } from '@shared/utils/identifiers';
import { Field, FilterBar, Fold } from '@shared/components/ui';
import { FailureDetails } from './FailureDiagnostics';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CopyValue } from '@shared/components/CopyValue';
import { EmptyState, ErrorState, LoadingState } from '@shared/components/States';
import {
  isForbidden,
  isUnauthorized,
  isStewardPermissionDenied,
  isMfaRequired,
} from '@shared/query/http';
import { SimplePager } from '@shared/operations/SimplePager';
import { formatDateTime } from '@shared/utils/datetime';
import { useDisplayTimeContext } from '@shared/components/timeContextValue';
import { RawErrorViewer } from './RequestDiagnostics';
import type { DiagnosticRole } from './api';
import {
  getIndependentDiagnostic,
  getIndependentDiagnostics,
  validDiagnosticSubject,
  type IndependentDetail,
  type IndependentFilter,
  type IndependentItem,
  type IndependentKind,
  type IndependentPage,
} from './independentApi';
import './observability.css';
interface Props {
  role: DiagnosticRole;
  accountId?: string | number;
  scopeReady: boolean;
  enabled?: boolean;
  storage?: boolean;
  initialQuery?: DiagnosticQuery;
  remember?: (query?: DiagnosticQuery) => void;
}
interface DiagnosticPosition {
  page: number;
  cursors: (string | undefined)[];
}
export interface DiagnosticQuery {
  filter: IndependentFilter;
  position: DiagnosticPosition;
}
export function IndependentDiagnostics(props: Props) {
  if (!props.scopeReady || props.enabled === false || props.accountId === undefined) return null;
  return (
    <ScopedDiagnostics
      key={`${props.role}:${props.accountId}`}
      role={props.role}
      storage={props.storage}
      initialQuery={props.initialQuery}
      remember={props.remember}
    />
  );
}
function useWords() {
  const { i18n } = useTranslation();
  return (en: string, zh: string) => (i18n.resolvedLanguage?.startsWith('zh') ? zh : en);
}
function period(filter?: IndependentFilter, storage = false) {
  if (filter?.lookback_hours) return String(filter.lookback_hours);
  if (filter?.from !== undefined && filter.to !== undefined)
    return String((filter.to - filter.from) / 3600);
  return storage ? '720' : '24';
}
function ScopedDiagnostics({
  role,
  storage,
  initialQuery,
  remember,
}: Pick<Props, 'role' | 'storage' | 'initialQuery' | 'remember'>) {
  const time = useDisplayTimeContext();
  const words = useWords();
  const [kind, setKind] = useState<IndependentKind>(initialQuery?.filter.kind ?? 'all');
  const [user, setUser] = useState(initialQuery?.filter.user_id ?? '');
  const [subject, setSubject] = useState(initialQuery?.filter.subject_id ?? '');
  const [hours, setHours] = useState(() => period(initialQuery?.filter, storage));
  const [reason, setReason] = useState(initialQuery?.filter.storage ?? 'missing');
  const [page, setPage] = useState<IndependentPage>();
  const [applied, setApplied] = useState<IndependentFilter | undefined>(initialQuery?.filter);
  const [position, setPosition] = useState<DiagnosticPosition>(
    initialQuery?.position ?? { page: 1, cursors: [undefined] },
  );
  const lastQuery = useRef<DiagnosticQuery | null>(initialQuery ?? null);
  const [busy, setBusy] = useState(Boolean(initialQuery));
  const [readerGeneration, setReaderGeneration] = useState(0);
  const [failure, setFailure] = useState<unknown>();
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const labels = {
    all: words('All categories', '全部类别'),
    api_request: words('API requests', 'API 请求'),
    model_discovery: words('Model discovery', '模型列表拉取'),
    image_task: words('Image generation and polling', '绘本生成与查询'),
    image_discovery: words('Image model discovery', '绘本模型拉取'),
  };
  function fail(error: unknown) {
    setFailure(error);
    setPage(undefined);
    if (
      isUnauthorized(error) ||
      isForbidden(error) ||
      isStewardPermissionDenied(error) ||
      isMfaRequired(error)
    ) {
      remember?.();
      setApplied(undefined);
      setPosition({ page: 1, cursors: [undefined] });
      lastQuery.current = null;
    }
  }
  function read({ filter, position }: DiagnosticQuery, request: AbortController) {
    return getIndependentDiagnostics(role, filter, request.signal).then(
      (result) => {
        if (request.signal.aborted) return;
        if (filter.lookback_hours !== undefined) {
          // Resolve quick periods once, then use the same exclusive end across
          // pagination, retry and returning from the request log tab.
          const fixed = { ...filter, lookback_hours: undefined, from: result.from, to: result.to };
          setApplied(fixed);
          lastQuery.current = { filter: fixed, position };
          remember?.(lastQuery.current);
        }
        setPage(result);
        setBusy(false);
      },
      (error: unknown) => {
        if (request.signal.aborted) return;
        fail(error);
        setBusy(false);
      },
    );
  }
  function load(
    filter: IndependentFilter,
    target: DiagnosticPosition = { page: 1, cursors: [undefined] },
  ) {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    lastQuery.current = { filter, position: target };
    remember?.(lastQuery.current);
    // Keep list metadata visible, but discard sensitive body readers before refreshing.
    setReaderGeneration((generation) => generation + 1);
    setApplied(filter);
    setPosition(target);
    setBusy(true);
    setFailure(undefined);
    return read(lastQuery.current, request);
  }
  const restore = useEffectEvent(() => {
    if (!initialQuery) return;
    const request = new AbortController();
    controller.current = request;
    void read(initialQuery, request);
  });
  useEffect(() => {
    restore();
  }, []);
  const userID = user.trim();
  const subjectID = subject.trim();
  const badUser = userID !== '' && !validUserID(userID);
  const badSubject = subjectID !== '' && !validDiagnosticSubject(subjectID);
  const invalid = badUser || badSubject;
  const changed =
    applied &&
    ((applied.user_id ?? '') !== userID ||
      (applied.subject_id ?? '') !== subjectID ||
      applied.kind !== kind ||
      (storage && applied.storage !== reason) ||
      period(applied, storage) !== hours);
  function search(selection?: Partial<IndependentFilter>) {
    if (invalid) return;
    void load({
      kind,
      ...(storage ? { storage: reason } : {}),
      user_id: userID || undefined,
      subject_id: subjectID || undefined,
      lookback_hours: Number(hours),
      ...selection,
    });
  }
  function retry() {
    const query = lastQuery.current;
    if (query) void load(query.filter, query.position);
    else search();
  }
  function previous() {
    if (busy || !applied || position.page <= 1) return;
    const target = { ...position, page: position.page - 1 };
    void load({ ...applied, before: target.cursors[target.page - 1] }, target);
  }
  function next() {
    const cursor = page?.next_before;
    if (busy || !applied || !cursor) return;
    const target = {
      page: position.page + 1,
      cursors: [...position.cursors.slice(0, position.page), cursor],
    };
    void load({ ...applied, before: cursor }, target);
  }
  return (
    <section
      className="card request-diagnostics independent-diagnostics"
      aria-label={
        storage
          ? words('Missing raw error records', '未保存的错误原文')
          : words('Discovery and activity diagnostics', '模型拉取与活动诊断')
      }
    >
      <h2>
        {storage
          ? words('Missing raw error records', '未保存的错误原文')
          : words('Discovery and activity diagnostics', '模型拉取与活动诊断')}
      </h2>
      {!storage && (
        <p>
          {words(
            'You can view failures from the last 30 days within your permissions.',
            '可查询最近 30 天内你有权查看的失败记录。',
          )}
        </p>
      )}
      <FilterBar
        query={{ isFetching: busy, data: page }}
        submitDisabled={busy || invalid}
        activeCount={0}
        onSubmit={() => search()}
        onReset={() => {
          setKind('all');
          setReason('missing');
          setUser('');
          setSubject('');
          setHours(storage ? '720' : '24');
          void load({
            kind: 'all',
            storage: storage ? 'missing' : undefined,
            lookback_hours: storage ? 720 : 24,
          });
        }}
        search={
          <>
            <Field label={words('Category', '类别')} size="short">
              {(props) => (
                <select
                  {...props}
                  value={kind}
                  onChange={(event) => {
                    const kind = event.target.value as IndependentKind;
                    setKind(kind);
                    search({ kind });
                  }}
                >
                  {(Object.keys(labels) as IndependentKind[])
                    .filter((key) => storage || key !== 'api_request')
                    .map((key) => (
                      <option key={key} value={key}>
                        {labels[key]}
                      </option>
                    ))}
                </select>
              )}
            </Field>
            {storage ? (
              <Field label={words('Reason', '原因')} size="short">
                {(props) => (
                  <select
                    {...props}
                    value={reason}
                    onChange={(event) => {
                      setReason(event.target.value);
                      search({ storage: event.target.value });
                    }}
                  >
                    <option value="missing">{words('All missing bodies', '全部未保存')}</option>
                    <option value="capacity_exhausted">
                      {words('Storage budget full', '容量不足')}
                    </option>
                    <option value="read_failure">{words('Read failure', '读取失败')}</option>
                    <option value="storage_failure">{words('Storage failure', '保存失败')}</option>
                    <option value="unspecified">
                      {words('Unspecified older failure', '旧记录，原因未细分')}
                    </option>
                  </select>
                )}
              </Field>
            ) : null}
            <Field
              label={words('User ID', '用户 ID')}
              size="short"
              error={
                badUser
                  ? words(
                      'Check the user ID. Use up to 19 digits with no leading zero.',
                      '请核对站内用户 ID，最多 19 位，不能以 0 开头。',
                    )
                  : undefined
              }
            >
              {(props) => (
                <input
                  {...props}
                  placeholder={words('Search user ID', '搜索用户 ID')}
                  value={user}
                  inputMode="numeric"
                  onChange={(event) => setUser(event.target.value)}
                />
              )}
            </Field>
            <Field
              label={words('Request, task or operation ID', '请求、任务或操作 ID')}
              error={
                badSubject
                  ? words(
                      'Paste the complete ID starting with req_, img_ or op_.',
                      '请粘贴完整的 req_、img_ 或 op_ 编号。',
                    )
                  : undefined
              }
            >
              {(props) => (
                <input
                  {...props}
                  placeholder={words('Paste full ID', '粘贴完整编号')}
                  value={subject}
                  onChange={(event) => setSubject(event.target.value)}
                />
              )}
            </Field>
            <Field label={words('Period', '时间范围')} size="short">
              {(props) => (
                <select
                  {...props}
                  value={hours}
                  onChange={(event) => {
                    setHours(event.target.value);
                    search({ lookback_hours: Number(event.target.value) });
                  }}
                >
                  <option value="24">{words('Last 24 hours', '最近24小时')}</option>
                  <option value="168">{words('Last 7 days', '最近7天')}</option>
                  <option value="720">{words('Last 30 days', '最近30天')}</option>
                </select>
              )}
            </Field>
          </>
        }
      />
      {changed && !busy && (
        <p className="nb-small" role="status">
          {failure != null
            ? words('Retry uses the previous filters.', '重试会沿用上次的查询条件。')
            : words('These results still use the previous filters.', '下方仍是上次查询的结果。')}
        </p>
      )}
      {busy && !page && <LoadingState />}
      {failure != null && <ErrorState error={failure} onRetry={retry} />}
      {!applied && !busy && failure == null && (
        <p className="nb-small">
          {words(
            'Search the selected period, or enter an ID to narrow the results.',
            '可以直接搜索，也可以先填编号缩小范围。',
          )}
        </p>
      )}
      {!busy && page?.data.length === 0 && (
        <EmptyState
          title={words('No matching diagnostics.', '没有符合条件的诊断。')}
          body={words(
            'Adjust the filters or time period and try again.',
            '请调整筛选条件或时间范围后重试。',
          )}
        />
      )}
      <div key={readerGeneration} aria-busy={busy}>
        {page?.data.map((entry) => (
          <Fold
            key={entry.id}
            plain
            title={
              <>
                {labels[entry.kind]} · {entry.subject_id} ·{' '}
                <span className="independent-diagnostics__part">
                  {words('User', '用户')} {entry.user_id}
                </span>
                {' · '}
                <span className="independent-diagnostics__part">
                  {formatDateTime(entry.created_at, undefined, time, 'second')}
                </span>
                {' · '}
                <span className="independent-diagnostics__part">
                  {words('Attempt', '尝试')} {entry.attempt_seq} / {entry.event_seq}
                </span>
                {' · '}
                <span className="independent-diagnostics__part">
                  HTTP {entry.http_status ?? '—'}
                </span>
                {entry.truncated ? words(' · truncated', ' · 已截断') : ''}
                {entry.synthetic ? words(' · safe diagnostic', ' · 安全诊断') : ''}
              </>
            }
          >
            {busy ? (
              entry.save_state !== 'saved' && (
                <OmittedBody state={entry.save_state} reason={entry.failure_reason} />
              )
            ) : (
              <Detail role={role} entry={entry} onReadFailure={fail} />
            )}
          </Fold>
        ))}
      </div>
      {applied && (
        <SimplePager
          page={position.page}
          hasMore={Boolean(page?.next_before)}
          disabled={busy}
          onPrev={previous}
          onNext={next}
        />
      )}
    </section>
  );
}
export function OmittedBody({ state, reason }: { state: string; reason?: string }) {
  const words = useWords();
  return (
    <p role="status">
      {state === 'capacity_exhausted'
        ? words(
            'Raw body was not saved because the storage budget was full.',
            '原文因容量不足未保存。',
          )
        : reason === 'read_failure'
          ? words('The upstream body could not be read.', '读取上游原文失败。')
          : reason === 'storage_failure'
            ? words('The body was read but could not be stored.', '原文已读取，但保存失败。')
            : words(
                'This older record does not distinguish read and storage failures.',
                '此旧记录未区分读取失败或保存失败。',
              )}
    </p>
  );
}
function Detail({
  role,
  entry,
  onReadFailure,
}: {
  role: DiagnosticRole;
  entry: IndependentItem;
  onReadFailure: (error: unknown) => void;
}) {
  const words = useWords();
  const { id, synthetic } = entry;
  const [detail, setDetail] = useState<IndependentDetail>();
  const body = detail?.body ?? entry;
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function load() {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setDetail(undefined);
    try {
      const result = await getIndependentDiagnostic(role, id, request.signal);
      if (!request.signal.aborted) setDetail(result);
    } catch (error) {
      if (!request.signal.aborted) onReadFailure(error);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }
  return (
    <div>
      {body.save_state !== 'saved' && (
        <OmittedBody state={body.save_state} reason={body.failure_reason} />
      )}
      {!detail && (
        <button
          className="nb-btn nb-btn--secondary"
          type="button"
          disabled={busy}
          onClick={() => void load()}
        >
          {synthetic
            ? words('Load safe diagnostic and source', '加载安全诊断与来源')
            : words('Load error details and source', '加载错误详情与来源')}
        </button>
      )}
      {detail && (
        <>
          <FailureDetails failure={detail.error_diagnostics} showMissing={false} />
          {detail.item.kind === 'image_discovery' && (
            <DispatchDetails dispatch={detail.item.dispatch} />
          )}
          {detail.body.save_state === 'saved' && <RawErrorViewer key={id} body={detail.body} />}
          {detail.source && (
            <section aria-label={words('Request source', '请求来源')}>
              <p>
                {words('Client headers are self-reported clues.', '客户端请求头是客户端自报线索。')}
              </p>
              <dl className="nb-facts nb-facts--inline">
                {Object.entries(detail.source).map(([key, value]) => (
                  <div key={key}>
                    <dt>{key}</dt>
                    <dd>{typeof value === 'string' ? value : JSON.stringify(value)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </>
      )}
    </div>
  );
}

export function DispatchDetails({
  dispatch,
}: {
  dispatch?: {
    method: string;
    url: string;
    request_body: string;
    content_type: string;
    dispatched_at: number;
  };
}) {
  const words = useWords();
  return (
    <section aria-label={words('Actual upstream dispatch', '实际上游派发')}>
      <h4>{words('Actual upstream dispatch', '实际上游派发')}</h4>
      {!dispatch ? (
        <p>
          {words(
            'The actual upstream dispatch was not recorded for this operation.',
            '此操作未记录实际上游派发。',
          )}
        </p>
      ) : (
        <dl className="nb-facts nb-facts--inline">
          <div>
            <dt>{words('Method', '方法')}</dt>
            <dd>
              <code>{dispatch.method}</code>
            </dd>
          </div>
          <div>
            <dt>{words('URL', 'URL')}</dt>
            <dd>
              <CopyValue value={dispatch.url} label="URL" />
            </dd>
          </div>
          <div>
            <dt>{words('Request body', '请求体')}</dt>
            <dd>
              {dispatch.request_body === '' ? (
                words('Empty (GET request)', '空（GET 请求）')
              ) : (
                <CopyValue value={dispatch.request_body} label={words('request body', '请求体')} />
              )}
            </dd>
          </div>
          <div>
            <dt>{words('Request content type', '请求类型')}</dt>
            <dd>{dispatch.content_type || '—'}</dd>
          </div>
        </dl>
      )}
    </section>
  );
}
