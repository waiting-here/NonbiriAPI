import { useQuery } from '@tanstack/react-query';
import { ApiError, parseErrorBody, stationHeaders } from '@shared/query/http';
import { useUserSession, type UserSessionResponse } from '../../data';
import { decoded, queryPath } from '@shared/operations/api';
import {
  isPageNumber,
  isPageSize,
  normalizePageMetadata,
  validatePageResponse,
  type PageMetadata,
  type PageSize,
} from '@shared/operations/pageNumbers';
import {
  boolean,
  decimal,
  decimalID,
  array,
  invalidResponse,
  nullableUnixSecond,
  oneOf,
  opaqueID,
  page,
  record,
  string,
  unixSecond,
  type CursorPage,
} from '@shared/operations/wire';

interface IssueCommon {
  id: string;
  state: 'current' | 'closed';
  resource_label?: string;
  safe_detail: string;
  deep_link: {
    route_id: 'endpoint-detail' | 'models';
    resource_id: string;
    key_id?: string;
  } | null;
  first_seen_at: number;
  last_seen_at: number;
  count: string;
  closed_at: number | null;
}

type IssueTuple =
  | { source: 'model_discovery'; resource_kind: 'endpoint_key'; summary_code: 'discovery_failed' }
  | { source: 'routing_projection'; resource_kind: 'model'; summary_code: 'no_routable_binding' }
  | {
      source: 'resource_validator';
      resource_kind: 'endpoint' | 'endpoint_key';
      summary_code: 'credential_invalid' | 'configuration_invalid';
    };

export type Issue = IssueCommon & IssueTuple;

export interface IssuePage extends CursorPage<Issue> {
  projection_incomplete: boolean;
}

export interface AnnouncementSummary {
  epoch: string;
  id: string;
  revision: string;
  severity: 'info' | 'warning' | 'important';
  pinned: boolean;
  dismissible: boolean;
  published_at: number;
  expires_at: number | null;
  effective_language: 'zh' | 'en';
  fallback_from: 'zh' | 'en' | null;
  title: string;
  excerpt: string;
}

export interface AnnouncementDetail extends Omit<AnnouncementSummary, 'excerpt'> {
  rendered_body: string;
}

export interface AnnouncementPage extends CursorPage<AnnouncementSummary> {
  next_cursor: null;
  pagination: PageMetadata;
}

export function normalizeIssue(value: unknown): Issue {
  const required = [
    'id',
    'state',
    'source',
    'resource_kind',
    'summary_code',
    'safe_detail',
    'deep_link',
    'first_seen_at',
    'last_seen_at',
    'count',
    'closed_at',
  ] as const;
  const root = record(value, [...required, 'resource_label'], 'issue', required);
  const source = oneOf(
    root.source,
    ['model_discovery', 'routing_projection', 'resource_validator'] as const,
    'issue source',
  );
  const resourceKind = oneOf(
    root.resource_kind,
    ['endpoint', 'endpoint_key', 'model'] as const,
    'issue resource kind',
  );
  const summaryCode = oneOf(
    root.summary_code,
    [
      'discovery_failed',
      'no_routable_binding',
      'credential_invalid',
      'configuration_invalid',
    ] as const,
    'issue summary',
  );
  let tuple: IssueTuple;
  if (
    source === 'model_discovery' &&
    resourceKind === 'endpoint_key' &&
    summaryCode === 'discovery_failed'
  ) {
    tuple = { source, resource_kind: resourceKind, summary_code: summaryCode };
  } else if (
    source === 'routing_projection' &&
    resourceKind === 'model' &&
    summaryCode === 'no_routable_binding'
  ) {
    tuple = { source, resource_kind: resourceKind, summary_code: summaryCode };
  } else if (
    source === 'resource_validator' &&
    (resourceKind === 'endpoint' || resourceKind === 'endpoint_key') &&
    (summaryCode === 'credential_invalid' || summaryCode === 'configuration_invalid')
  ) {
    tuple = { source, resource_kind: resourceKind, summary_code: summaryCode };
  } else {
    return invalidResponse('issue source tuple');
  }

  let deepLink: Issue['deep_link'] = null;
  if (root.deep_link !== null) {
    const link = record(root.deep_link, ['route_id', 'resource_id', 'key_id'], 'issue deep link', [
      'route_id',
      'resource_id',
    ]);
    const routeID = oneOf(link.route_id, ['endpoint-detail', 'models'] as const, 'issue route id');
    const resourceID = decimalID(link.resource_id, 'issue resource id');
    if ((resourceKind === 'model') !== (routeID === 'models'))
      invalidResponse('issue deep link route');
    const key =
      link.key_id === undefined ? undefined : decimalID(link.key_id, 'issue endpoint key id');
    if (key && (resourceKind !== 'endpoint_key' || root.state !== 'current'))
      invalidResponse('issue endpoint key');
    deepLink = { route_id: routeID, resource_id: resourceID, ...(key ? { key_id: key } : {}) };
  }
  const state = oneOf(root.state, ['current', 'closed'] as const, 'issue state');
  const closedAt = nullableUnixSecond(root.closed_at, 'issue close time');
  if ((state === 'current') !== (closedAt === null))
    throw new ApiError('invalid_response', 'The server returned an invalid issue state.', 200);
  const resourceLabel =
    root.resource_label === undefined
      ? undefined
      : string(root.resource_label, 'issue resource label');
  return {
    id: opaqueID(root.id, 'iss_', 'issue id'),
    state,
    ...tuple,
    ...(resourceLabel ? { resource_label: resourceLabel } : {}),
    safe_detail: string(root.safe_detail, 'issue detail', { multiline: true }),
    deep_link: deepLink,
    first_seen_at: unixSecond(root.first_seen_at, 'issue first seen time'),
    last_seen_at: unixSecond(root.last_seen_at, 'issue last seen time'),
    count: decimal(root.count, 'issue count', { positive: true }),
    closed_at: closedAt,
  };
}

export function normalizeIssuePage(value: unknown): IssuePage {
  const root = record(value, ['data', 'next_cursor', 'projection_incomplete'], 'issues');
  const base = page({ data: root.data, next_cursor: root.next_cursor }, 'issues', normalizeIssue);
  return {
    ...base,
    projection_incomplete: boolean(root.projection_incomplete, 'issue projection marker'),
  };
}

function normalizeAnnouncementCommon(
  value: unknown,
  detail: boolean,
): AnnouncementSummary | AnnouncementDetail {
  const fields = [
    'epoch',
    'id',
    'revision',
    'severity',
    'pinned',
    'dismissible',
    'published_at',
    'expires_at',
    'effective_language',
    'fallback_from',
    'title',
    detail ? 'rendered_body' : 'excerpt',
  ];
  const root = record(value, fields, detail ? 'announcement detail' : 'announcement summary');
  const common = {
    epoch: opaqueID(root.epoch, 'b1e_', 'announcement epoch'),
    id: opaqueID(root.id, 'ann_', 'announcement id'),
    revision: decimal(root.revision, 'announcement revision', { positive: true }),
    severity: oneOf(
      root.severity,
      ['info', 'warning', 'important'] as const,
      'announcement severity',
    ),
    pinned: boolean(root.pinned, 'announcement pinned state'),
    dismissible: boolean(root.dismissible, 'announcement dismissible state'),
    published_at: unixSecond(root.published_at, 'announcement publish time'),
    expires_at: nullableUnixSecond(root.expires_at, 'announcement expiry'),
    effective_language: oneOf(
      root.effective_language,
      ['zh', 'en'] as const,
      'announcement language',
    ),
    fallback_from:
      root.fallback_from === null
        ? null
        : oneOf(root.fallback_from, ['zh', 'en'] as const, 'announcement fallback language'),
    title: string(root.title, 'announcement title', { min: 1 }),
  };
  if (detail) {
    return {
      ...common,
      rendered_body: string(root.rendered_body, 'rendered announcement body', { multiline: true }),
    };
  }
  return {
    ...common,
    excerpt: string(root.excerpt, 'announcement excerpt'),
  };
}

export function normalizeAnnouncementSummary(value: unknown): AnnouncementSummary {
  return normalizeAnnouncementCommon(value, false) as AnnouncementSummary;
}

export function normalizeAnnouncementDetail(value: unknown): AnnouncementDetail {
  return normalizeAnnouncementCommon(value, true) as AnnouncementDetail;
}

function validateAnnouncementPageItems(
  data: AnnouncementSummary[],
  pagination: PageMetadata,
): void {
  const total = BigInt(pagination.total_items);
  const pageNumber = BigInt(pagination.page);
  const pageSize = BigInt(pagination.page_size);
  const remaining = total - (pageNumber - 1n) * pageSize;
  const expectedItems = remaining > pageSize ? pageSize : remaining;
  if (expectedItems < 0n || BigInt(data.length) !== expectedItems) {
    invalidResponse('announcement page');
  }
  const ids = new Set<string>();
  for (const item of data) {
    if (ids.has(item.id)) invalidResponse('announcement identities');
    ids.add(item.id);
  }
}

export function normalizeAnnouncementPage(value: unknown): AnnouncementPage {
  const root = record(value, ['data', 'next_cursor', 'pagination'], 'announcement page');
  if (root.next_cursor !== null) invalidResponse('announcement page cursor');
  const pagination = normalizePageMetadata(root.pagination);
  const data = array(root.data, 'announcement page data', pagination.page_size).map(
    normalizeAnnouncementSummary,
  );
  validateAnnouncementPageItems(data, pagination);
  return { data, next_cursor: null, pagination };
}

export const operationsKeys = {
  root: ['user', 'operations'] as const,
  session: ['user', 'session'] as const,
  issues: (state: 'current' | 'closed', cursor: string | null) =>
    ['user', 'operations', 'issues', state, cursor] as const,
  announcements: (cursor: string | null) =>
    ['user', 'operations', 'announcements', cursor] as const,
  announcementsPage: (accountID: string, pageNumber: string, pageSize: PageSize, language = '') =>
    [
      'user',
      'operations',
      'announcements-page',
      accountID,
      pageNumber,
      pageSize,
      language,
    ] as const,
  announcement: (accountID: string, language: string, id: string) =>
    ['user', 'operations', 'announcement', accountID, language, id] as const,
};

const selectAuthority = (session: UserSessionResponse | null) => session?.user ?? null;

export function useUserAuthority(enabled = true) {
  return useUserSession(enabled, selectAuthority);
}

export function useIssues(state: 'current' | 'closed', cursor: string | null, enabled = true) {
  return useQuery({
    queryKey: operationsKeys.issues(state, cursor),
    queryFn: () =>
      decoded(queryPath('/api/issues', { state, cursor, limit: 20 }), normalizeIssuePage),
    enabled,
  });
}

export function useAnnouncements(cursor: string | null, enabled = true) {
  return useQuery({
    queryKey: operationsKeys.announcements(cursor),
    queryFn: async () => {
      const result = await decoded(
        queryPath('/api/announcements', { cursor, limit: 20 }),
        (value) => page(value, 'announcements', normalizeAnnouncementSummary),
      );
      return {
        ...result,
        data: [...result.data].sort(
          (left, right) =>
            Number(right.pinned) - Number(left.pinned) || right.published_at - left.published_at,
        ),
      };
    },
    enabled,
  });
}

export async function getAnnouncementsPage(
  pageNumber: string,
  pageSize: PageSize,
  signal?: AbortSignal,
): Promise<AnnouncementPage> {
  if (!isPageNumber(pageNumber)) {
    throw new ApiError('invalid_request', 'Invalid announcement page.', 400);
  }
  if (!isPageSize(pageSize)) {
    throw new ApiError('invalid_request', 'Invalid announcement page size.', 400);
  }
  const result = await decoded(
    queryPath('/api/announcements', { page: pageNumber, page_size: pageSize }),
    normalizeAnnouncementPage,
    { signal },
  );
  validatePageResponse(result.pagination, pageNumber, pageSize);
  return result;
}

export function useAnnouncementsPage(
  accountID: string | undefined,
  pageNumber: string,
  pageSize: PageSize,
  enabled = true,
  language = '',
) {
  const queryKey = operationsKeys.announcementsPage(
    accountID ?? 'none',
    pageNumber,
    pageSize,
    language,
  );
  return useQuery({
    queryKey,
    queryFn: ({ signal }) => getAnnouncementsPage(pageNumber, pageSize, signal),
    enabled: enabled && Boolean(accountID),
    placeholderData: (previous, previousQuery) =>
      previousQuery &&
      previousQuery.queryKey[3] === accountID &&
      previousQuery.queryKey[6] === language
        ? previous
        : undefined,
    retry: false,
  });
}

export function useAnnouncement(id: string | undefined, enabled = true) {
  const session = useUserAuthority(false);
  const accountID = session.data?.id ?? 'none';
  const language = session.data?.lang ?? '';
  return useQuery({
    queryKey: operationsKeys.announcement(accountID, language, id ?? 'none'),
    queryFn: () => {
      if (!id) throw new ApiError('invalid_request', 'An announcement id is required.', 400);
      return decoded(
        `/api/announcements/${encodeURIComponent(opaqueID(id, 'ann_', 'announcement id'))}`,
        normalizeAnnouncementDetail,
      );
    },
    enabled: enabled && Boolean(id),
  });
}

export interface CredentialReportInput {
  connector_type:
    | 'openai-compatible'
    | 'anthropic-compatible'
    | 'ai-sdk-gateway-v3'
    | 'ai-sdk-gateway-v4'
    | 'google-gemini'
    | 'openai-responses'
    | 'openai-decisions'
    | 'cohere-rerank'
    | 'jina-rerank'
    | 'siliconflow-rerank'
    | 'voyage-rerank'
    | 'typesafe-systemone'
    | 'openai-chat-completions';
  base_url: string;
  secret: string;
  note: string;
}

export const REPORT_ACCEPTED_MESSAGE =
  'If matching credentials exist, temporary protection will be applied and an administrator will review the report.';

export function shouldRetainCredentialReportIntent(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 0 || error.code === 'invalid_response' || error.status >= 500)
  );
}

export async function submitCredentialReport(
  input: CredentialReportInput,
  idempotencyKey: string,
  expectedAccount: string | null,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch('/api/reports/credential-theft', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: stationHeaders({
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        'X-Expected-User-ID': expectedAccount ?? 'anonymous',
      }),
      body: JSON.stringify(input),
    });
  } catch {
    throw new ApiError('network_error', 'The network request failed.', 0);
  }
  if (response.status !== 202) {
    const status = response.status;
    if (status === 409 && (await parseErrorBody(response))?.code === 'account_changed') {
      throw new ApiError('account_changed', 'The report identity changed.', status);
    }
    throw new ApiError(
      status === 409 ? 'conflict' : status === 503 ? 'service_unavailable' : 'http_error',
      status === 409
        ? 'This retry does not match the original submission.'
        : `Request failed (HTTP ${status}).`,
      status,
    );
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError('invalid_response', 'The server returned an invalid report receipt.', 202);
  }
  const root = record(payload, ['accepted', 'message'], 'report receipt');
  if (
    root.accepted !== true ||
    root.message !== REPORT_ACCEPTED_MESSAGE ||
    response.headers.get('X-Nonbiri-Report-Accepted') !== '1' ||
    response.headers.get('Cache-Control')?.toLowerCase() !== 'no-store'
  ) {
    throw new ApiError('invalid_response', 'The server returned an invalid report receipt.', 202);
  }
}

export function announcementDismissalKey(
  accountID: string,
  value: Pick<AnnouncementSummary, 'epoch' | 'id' | 'revision'>,
): string {
  return `nonbiri:announcement-dismissed:${value.epoch}:${accountID}:${value.id}:${value.revision}`;
}
