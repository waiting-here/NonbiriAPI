import { decoded, queryPath } from './api';
import { normalizePageMetadata, type PageMetadata, type PageSize } from './pageNumbers';
import { array, boolean, integer, oneOf, record, string } from './wire';

export type DonationKeyCatalogRole = 'admin' | 'steward';

export interface DonationKeyCatalogSource {
  scope: 'pending' | 'approved';
  discovery_source_id: string;
  discovery_source_revision: string;
  discovery_state: 'unknown' | 'checking' | 'succeeded' | 'failed';
  discovered_count?: number;
}

export interface DonationKeyCatalogItem {
  model_id: string;
  display_name: string;
  in_pending_discovery: boolean;
  in_approved_discovery: boolean;
  in_donor_manual: boolean;
  in_charity_manual: boolean;
  discovery_source_id?: string;
  discovery_source_revision?: string;
}

export interface DonationKeyCatalogPage {
  sources: DonationKeyCatalogSource[];
  data: DonationKeyCatalogItem[];
  pagination: PageMetadata;
}

const SCOPES = ['pending', 'approved'] as const;
const DISCOVERY_STATES = ['unknown', 'checking', 'succeeded', 'failed'] as const;

function normalizeCatalogSource(value: unknown): DonationKeyCatalogSource {
  const row = record(
    value,
    [
      'scope',
      'discovery_source_id',
      'discovery_source_revision',
      'discovery_state',
      'discovered_count',
    ],
    'donation key catalog source',
    ['scope', 'discovery_source_id', 'discovery_source_revision', 'discovery_state'],
  );
  return {
    scope: oneOf(row.scope, SCOPES, 'catalog source scope'),
    discovery_source_id: string(row.discovery_source_id, 'discovery source'),
    discovery_source_revision: string(row.discovery_source_revision, 'discovery source revision'),
    discovery_state: oneOf(row.discovery_state, DISCOVERY_STATES, 'catalog discovery state'),
    ...(row.discovered_count == null
      ? {}
      : { discovered_count: integer(row.discovered_count, 'discovered count', 0) }),
  };
}

function normalizeCatalogItem(value: unknown): DonationKeyCatalogItem {
  const row = record(
    value,
    [
      'model_id',
      'display_name',
      'in_pending_discovery',
      'in_approved_discovery',
      'in_donor_manual',
      'in_charity_manual',
      'discovery_source_id',
      'discovery_source_revision',
    ],
    'donation key catalog item',
    [
      'model_id',
      'display_name',
      'in_pending_discovery',
      'in_approved_discovery',
      'in_donor_manual',
      'in_charity_manual',
    ],
  );
  return {
    model_id: string(row.model_id, 'model ID', { min: 1 }),
    display_name: string(row.display_name, 'model display name'),
    in_pending_discovery: boolean(row.in_pending_discovery, 'pending discovery flag'),
    in_approved_discovery: boolean(row.in_approved_discovery, 'approved discovery flag'),
    in_donor_manual: boolean(row.in_donor_manual, 'donor manual flag'),
    in_charity_manual: boolean(row.in_charity_manual, 'charity manual flag'),
    ...(row.discovery_source_id == null || row.discovery_source_id === ''
      ? {}
      : { discovery_source_id: string(row.discovery_source_id, 'item discovery source') }),
    ...(row.discovery_source_revision == null
      ? {}
      : {
          discovery_source_revision: string(row.discovery_source_revision, 'item source revision'),
        }),
  };
}

export function normalizeDonationKeyCatalogPage(value: unknown): DonationKeyCatalogPage {
  const row = record(
    value,
    ['sources', 'data', 'pagination', 'next_cursor'],
    'donation key catalog page',
    ['sources', 'data', 'pagination'],
  );
  return {
    sources: array(row.sources, 'catalog sources', 64).map(normalizeCatalogSource),
    data: array(row.data, 'catalog models', 500).map(normalizeCatalogItem),
    pagination: normalizePageMetadata(row.pagination),
  };
}

const catalogAccount = (role: DonationKeyCatalogRole, accountId: string) =>
  [
    ...(role === 'admin' ? (['admin', 'operations'] as const) : (['user'] as const)),
    'donation-key-catalog',
    accountId,
  ] as const;
const catalogDonation = (role: DonationKeyCatalogRole, accountId: string, donationId: string) =>
  [...catalogAccount(role, accountId), donationId] as const;
const catalogKey = (
  role: DonationKeyCatalogRole,
  accountId: string,
  donationId: string,
  keyId: string,
) => [...catalogDonation(role, accountId, donationId), keyId] as const;

export const donationKeyCatalogKeys = {
  account: catalogAccount,
  donation: catalogDonation,
  key: catalogKey,
  page: (
    role: DonationKeyCatalogRole,
    accountId: string,
    donationId: string,
    keyId: string,
    page: string,
    pageSize: PageSize,
    q: string,
  ) => [...catalogKey(role, accountId, donationId, keyId), page, pageSize, q] as const,
};

export function getDonationKeyCatalog(
  role: DonationKeyCatalogRole,
  donationId: string,
  keyId: string,
  page: string,
  pageSize: PageSize,
  q: string,
  signal?: AbortSignal,
): Promise<DonationKeyCatalogPage> {
  const prefix = role === 'admin' ? '/admin/api' : '/api/steward';
  const endpoint = `${prefix}/donations/${encodeURIComponent(donationId)}/keys/${encodeURIComponent(keyId)}/catalog`;
  return decoded(
    queryPath(endpoint, { page, page_size: pageSize, q: q.trim() || undefined }),
    normalizeDonationKeyCatalogPage,
    { signal },
  );
}
