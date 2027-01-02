import { apiFetch } from '@shared/query/http';
import { decoded, idempotentOptions, queryPath } from '@shared/operations/api';
import { array, integer, record, string } from '@shared/operations/wire';
export interface Asset {
  id: string;
  name: string;
  name_en: string;
  group: string;
  precision: number;
  maximum: string;
}
export interface Item {
  asset: string;
  quantity: string;
}
export interface Result extends Item {
  granted: string;
  skipped?: string;
  converted?: Item;
}
export interface Condition {
  op: 'all' | 'and' | 'or' | 'not' | 'compare';
  children?: Condition[];
  field?: string;
  asset?: string;
  compare?: string;
  value?: string;
}
export interface Input {
  kind: 'broadcast' | 'code';
  title: string;
  funding?: 'standard' | 'fund';
  rewards: Item[];
  conditions: Condition;
  code?: string;
  enabled: boolean;
  quota?: number;
  starts_at?: number;
  ends_at?: number;
}
export interface Campaign extends Input {
  id: string;
  reserved_milli?: string;
  revision: number;
  claimed: number;
  matched: number;
  skipped: number;
  pending: number;
  failed: number;
  created_at: number;
}
export interface Preview {
  required_milli?: string;
  preview_token?: string;
  matched: number;
  banned: number;
  at: number;
}
export interface Receipt {
  id: number;
  campaign_id: string;
  title: string;
  kind: string;
  status: string;
  results: Result[];
  created_at: number;
  completed_at?: number;
}
export interface Redemption extends Receipt {
  already_claimed: boolean;
}
export type RedemptionRejection =
  | { rejection: 'unavailable' | 'conditions' | 'capacity' }
  | { rejection: 'banned'; banned_until: number };
export interface Page<T> {
  items: T[];
  next_cursor: string;
}
export const rewardKeys = {
  admin: ['admin', 'rewards'] as const,
  list: (account: string) => ['admin', 'rewards', account, 'list'] as const,
  user: (id: string) => ['user', id, 'rewards'] as const,
};
function decodeAssets(value: unknown): Asset[] {
  return array(value, 'reward assets').map((item) => {
    const a = record(
      item,
      ['id', 'name', 'name_en', 'group', 'precision', 'maximum'],
      'reward asset',
    );
    return {
      id: string(a.id, 'asset id', { min: 1 }),
      name: string(a.name, 'asset name'),
      name_en: string(a.name_en, 'English asset name'),
      group: string(a.group, 'asset group'),
      precision: integer(a.precision, 'asset precision'),
      maximum: string(a.maximum, 'asset maximum'),
    };
  });
}

export const getAssets = (viewer: 'admin' | { account: string }, signal?: AbortSignal) =>
  decoded((viewer === 'admin' ? '/admin' : '') + '/api/rewards/assets', decodeAssets, {
    headers: viewer === 'admin' ? undefined : { 'X-Expected-User-ID': viewer.account },
    signal,
  });
export const listCampaigns = (
  cursor: string,
  signal?: AbortSignal,
  kind: Campaign['kind'] | 'all' = 'all',
  reserved = false,
) =>
  apiFetch<Page<Campaign> & { at: number }>(
    queryPath('/admin/api/rewards', {
      cursor,
      kind: kind === 'all' ? '' : kind,
      reserved: reserved ? 1 : undefined,
    }),
    { signal },
  );
export const campaignByID = (id: string, signal: AbortSignal) =>
  apiFetch<Page<Campaign> & { at: number }>(queryPath('/admin/api/rewards', { campaign_id: id }), {
    signal,
  });
export const previewReward = (input: Input) =>
  apiFetch<Preview>('/admin/api/rewards/preview', { method: 'POST', json: input });
export const createReward = (input: Input & { preview_token?: string }, key: string) =>
  apiFetch<Campaign>(
    '/admin/api/rewards/create',
    idempotentOptions(key, { method: 'POST', json: input }),
  );
export const updateReward = (
  input: Pick<
    Campaign,
    'id' | 'revision' | 'title' | 'enabled' | 'quota' | 'starts_at' | 'ends_at'
  >,
) =>
  apiFetch<Campaign>('/admin/api/rewards/update', {
    method: 'POST',
    json: {
      id: input.id,
      revision: input.revision,
      title: input.title,
      enabled: input.enabled,
      quota: input.quota,
      starts_at: input.starts_at,
      ends_at: input.ends_at,
    },
  });
export const retryReward = (id: string) =>
  apiFetch<Campaign>('/admin/api/rewards/retry', { method: 'POST', json: { id } });
export const getReceipts = (cursor: string, account: string, signal?: AbortSignal) =>
  apiFetch<Page<Receipt>>(queryPath('/api/rewards/history', { cursor }), {
    headers: { 'X-Expected-User-ID': account },
    signal,
  });
export const redeemReward = (code: string, key: string, account: string) =>
  apiFetch<Redemption | RedemptionRejection>(
    '/api/rewards/redeem',
    idempotentOptions(key, {
      method: 'POST',
      headers: { 'X-Expected-User-ID': account },
      json: { code },
    }),
  );
