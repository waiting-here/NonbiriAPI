import { apiFetch } from '@shared/query/http';
import { queryPath } from '@shared/operations/api';
import {
  normalizePageMetadata,
  type PageMetadata,
  type PageSize,
} from '@shared/operations/pageNumbers';
import {
  array,
  boolean,
  decimalID,
  integer,
  record,
  string,
  unixSecond,
} from '@shared/operations/wire';
import type { RiskRole } from './api';

export interface BrowserAssociation {
  user_id: string;
  username?: string;
  discord_id?: string;
  first_seen: number;
  last_seen: number;
}

export interface SharedBrowser {
  browser_id: string;
  users: number;
  member_position?: number;
  preview: BrowserAssociation[];
  last_added: number;
  last_seen: number;
}

export interface SharedBrowserPage extends PageMetadata {
  items: SharedBrowser[];
  can_read_users: boolean;
}

export interface BrowserAccountsPage extends PageMetadata {
  associations: BrowserAssociation[];
  can_read_users: boolean;
  last_added?: number;
}

function browserAccounts(value: unknown): BrowserAssociation[] {
  return array(value, 'browser accounts').map((value) => {
    const item = record(
      value,
      ['user_id', 'first_seen', 'last_seen', 'username', 'discord_id'],
      'browser account',
      ['user_id', 'first_seen', 'last_seen'],
    );
    return {
      user_id: decimalID(item.user_id, 'user ID'),
      username: typeof item.username === 'string' ? item.username : undefined,
      discord_id: typeof item.discord_id === 'string' ? item.discord_id : undefined,
      first_seen: unixSecond(item.first_seen, 'first observation'),
      last_seen: unixSecond(item.last_seen, 'latest observation'),
    };
  });
}

function sharedBrowser(value: unknown): SharedBrowser {
  const required = ['browser_id', 'users', 'last_added', 'last_seen', 'preview'];
  const row = record(value, [...required, 'member_position'], 'shared browser', required);
  const users = integer(row.users, 'account count');
  const position = row.member_position;
  return {
    browser_id: string(row.browser_id, 'browser group'),
    users,
    member_position:
      typeof position === 'number' &&
      Number.isSafeInteger(position) &&
      position > 0 &&
      position <= users
        ? position
        : undefined,
    preview: browserAccounts(row.preview),
    last_added: unixSecond(row.last_added, 'latest member'),
    last_seen: unixSecond(row.last_seen, 'latest observation'),
  };
}

export async function getBrowserAccounts(
  role: RiskRole,
  browserID: string,
  page: string,
  pageSize: PageSize,
  signal?: AbortSignal,
): Promise<BrowserAccountsPage> {
  const base = role === 'admin' ? '/admin/api' : '/api/steward';
  const value = await apiFetch<unknown>(
    queryPath(base + '/abuse-audit/shared-browsers/' + encodeURIComponent(browserID), {
      page,
      page_size: pageSize,
    }),
    { signal },
  );
  const root = record(value, ['associations', 'can_read_users', 'last_added'], 'browser accounts', [
    'associations',
    'can_read_users',
  ]);
  return {
    ...normalizePageMetadata(value),
    associations: browserAccounts(root.associations),
    last_added: typeof root.last_added === 'number' ? root.last_added : undefined,
    can_read_users: boolean(root.can_read_users, 'profile access'),
  };
}

export interface BrowserFilters {
  user_id?: string;
  q?: string;
  sort?: string;
  lookback_hours?: string;
  min_users?: string;
}

export async function getSharedBrowsers(
  role: RiskRole,
  page: string,
  pageSize: PageSize,
  signal?: AbortSignal,
  filters: BrowserFilters = {},
): Promise<SharedBrowserPage> {
  const base = role === 'admin' ? '/admin/api' : '/api/steward';
  const value = await apiFetch<unknown>(
    queryPath(base + '/abuse-audit/shared-browsers', { page, page_size: pageSize, ...filters }),
    { signal },
  );
  const root = record(value, ['items', 'can_read_users'], 'browser audit');
  return {
    ...normalizePageMetadata(value),
    can_read_users: boolean(root.can_read_users, 'profile access'),
    items: array(root.items, 'browser groups').map(sharedBrowser),
  };
}
