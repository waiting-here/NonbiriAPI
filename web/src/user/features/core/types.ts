import type { KeyQueueConfig } from '@shared/operations/keyQueue';
import type {
  NativeServiceOption,
  ServiceProjection,
  MainstreamEntry,
  DiscoveryPreset,
  ModelMapping,
} from '@shared/connections';
import type { NativeService, RerankFormat } from '@shared/nativeServices';
import type { AutomaticRestriction } from '@shared/operations/restrictions';
import type { RolePolicy } from '@shared/rolePolicy';
import type { TransportRule } from '@shared/transportRule';
export type { RoleAction, RolePolicy } from '@shared/rolePolicy';

import type { ConnectorType } from '@shared/connections';
export { CONNECTOR_TYPES, type ConnectorType } from '@shared/connections';

export type CreditAsset = 'general' | 'game';
export type AccountLanguage = '' | 'zh' | 'en';
export type ExplicitLanguage = Exclude<AccountLanguage, ''>;
export type RouteStrategy = 'ordered' | 'random' | 'cache_balanced';
export const isRouteStrategy = (value: string): value is RouteStrategy =>
  value === 'ordered' || value === 'random' || value === 'cache_balanced';
export type CatalogSourceType = 'automatic' | 'manual';
export type SuspensionState = 'none' | 'security_processing';

export interface Page<T> {
  data: T[];
  next_cursor: string | null;
}

export interface UsageSummary {
  total_requests: string;
  total_uncached_input_tokens: string;
  total_cache_write_input_tokens: string;
  total_cache_read_input_tokens: string;
  total_output_tokens: string;
  total_prompt_tokens: string;
  total_completion_tokens: string;
  total_unknown_usage_requests: string;
}

export interface UserProfile {
  discord_access?: 'frozen' | 'unavailable';
  blocked_inherited_limits?: import('@shared/operations/userInferenceLimits').ManagedLimitKey[];
  steward_permissions?: import('@shared/operations/stewardPermissions').StewardPermissions;
  id: string;
  username: string;
  avatar: string | null;
  avatar_url: string | null;
  guild_nick: string | null;
  guild_avatar_url: string | null;
  lang: AccountLanguage;
  is_banned: boolean;
  banned_until: number | null;
  charity_suspended_until: number | null;
  endpoint_limit: string | null;
  effective_endpoint_limit: string;
  global_rpm_limit: string | null;
  effective_global_rpm_limit: string;
  light_rpm_limit: string | null;
  effective_light_rpm_limit: string;
  light_concurrency_limit: string | null;
  effective_light_concurrency_limit: string;
  rpm_limit: string | null;
  effective_rpm_limit: string;
  concurrency_limit: string | null;
  effective_concurrency_limit: string;
  balance: string;
  game_balance: string;
  donation_credit: string;
  effective_level: 1 | 2 | 3 | 4 | 5 | 6;
  level_display_name: string;
  game_profile_public: boolean;
  charity_profile_public: boolean;
  automatic_restrictions: AutomaticRestriction[];
  created_at: number;
  updated_at: number;
  usage: UsageSummary;
}

export interface UserEnvelope {
  user: UserProfile;
}

export type EndpointSource = 'mainstream' | 'custom';

export type EndpointOrigin =
  { kind: 'custom' } | { kind: 'mainstream'; channel_id: string; name: string };

export interface MainstreamChannelOption {
  revision: string;
  entries: MainstreamEntry[];
  discovery_source: DiscoveryPreset | null;
  model_mappings: ModelMapping[];
  id: string;
  name: string;
  connector_type: ConnectorType;
  base_url: string;
}

export interface EndpointCreateOptions {
  native_service_options: NativeServiceOption[];
  base_connector_types: ConnectorType[];
  mainstream_channels: MainstreamChannelOption[];
  matching_mainstream_entries?: { channel_id: string; entry_id: string }[];
}

export type EndpointBrowseState = 'available' | 'endpoint_disabled' | 'no_keys' | 'no_usable_key';

export type KeyBindingState =
  'available' | 'endpoint_disabled' | 'key_disabled' | 'key_suspended' | 'unsupported';

export interface EndpointBrowse {
  model_count: string;
  available_key_count: string;
  state: EndpointBrowseState;
  mainstream_categories?: ('subscription' | 'api_platform')[];
}

export interface EndpointKeyBrowse {
  donation_eligibility: 'eligible' | 'already_donated' | 'security_processing' | 'unavailable';
  model_count: string;
  binding_count: string;
  available_binding_count: string;
  discovery: DiscoveryEvidence;
  preview: KeyBindingView[];
}

export interface ModelBrowse {
  available_binding_count: string;
  preview: KeyBindingView[];
}

export interface KeyBindingView extends Partial<KeyQueueConfig> {
  connection_name?: string;
  credential_note?: string;
  target_id?: string;
  id: string;
  model_id: string;
  model_full_name: string;
  endpoint_id: string;
  endpoint_key_id: string;
  endpoint_base_url: string;
  connector_type: ConnectorType;
  endpoint_note: string;
  display_head: string;
  display_tail: string;
  key_note: string;
  upstream_model_id: string;
  ord: number;
  max_concurrency: number;
  max_rpm: number;
  state: KeyBindingState;
}

export interface Endpoint {
  connection_id: string | null;
  connection_name: string;
  configuration_type: ConnectorType;
  native_services: NativeService[];
  rerank_format: RerankFormat | '';
  rerank_path: string;
  rerank_url?: string;
  rerank_path_configurable: boolean;

  id: string;
  connector_type: ConnectorType;
  base_url: string;
  origin: EndpointOrigin;
  note: string;
  enabled: boolean;
  revision: string;
  key_count: string;
  created_at: number;
  updated_at: number;
  browse?: EndpointBrowse;
}

export interface EndpointDeletionReview {
  endpoint_id: string;
  revision: string;
  key_count: string;
  manual_count: string;
  model_count: string;
  donation_count: string;
  scope: string;
}

export interface EndpointKey extends Partial<KeyQueueConfig> {
  credential_available: boolean;
  discovery_source_id: string | null;
  credential_id: string;
  credential_note?: string;
  credential_version: string;
  grant_revision: string;
  native_services: NativeService[];
  id: string;
  endpoint_id: string;
  display_head: string;
  display_tail: string;
  note: string;
  enabled: boolean;
  force_store_false: boolean;
  max_concurrency: number;
  max_rpm: number;
  suspension_state: SuspensionState;
  revision: string;
  created_at: number;
  updated_at: number;
  browse?: EndpointKeyBrowse;
}

export interface CallerKeyMetadata {
  display: string;
  created_at: number;
  updated_at: number;
  generation: string;
}

export interface CallerKeyAuthority {
  generation: string;
  metadata: CallerKeyMetadata | null;
}

export interface CallerKeySecret {
  secret: string;
  metadata: CallerKeyMetadata;
}

export type DiscoveryState = 'unknown' | 'checking' | 'succeeded' | 'failed';
export type DiscoveryResult = 'empty' | 'nonempty' | null;
export type DiscoverySafeClass =
  | 'none'
  | 'auth'
  | 'rate_limit'
  | 'timeout'
  | 'protocol'
  | 'transport'
  | 'interrupted'
  | 'region'
  | 'unavailable';

export interface DiscoveryEvidence {
  last_success_at?: number | null;
  added_count?: string | null;
  removed_count?: string | null;
  state: DiscoveryState;
  revision: string;
  result: DiscoveryResult;
  safe_class: DiscoverySafeClass;
  observed_at: number | null;
  count: string | null;
}

export interface CatalogEntry {
  native_services?: NativeService[];
  id: string;
  source_type: CatalogSourceType;
  upstream_model_id: string;
  provider: string;
  source_revision: string;
  pair_revision: string;
  created_at: number;
  updated_at: number;
}

export interface CatalogView {
  evidence: DiscoveryEvidence;
  automatic_entries: CatalogEntry[];
  manual_entries: CatalogEntry[];
  next_cursor: string | null;
}

export interface Model {
  session_headers?: import('@shared/sessionHeaders').StoredSessionHeader[];
  cloudflare_proxy_enabled: boolean;
  cloudflare_proxy_mode: import('@shared/cloudflareProxy').CloudflareProxyMode;
  model_types: import('@shared/modelTypes').ModelType[];
  transport_rule: string;
  id: string;
  provider: string;
  model: string;
  full_name: string;
  route_strategy: string;
  silent_retry: boolean;
  flatten_tool_calls: boolean;
  auto_ignore_unsupported_parameters?: boolean;
  revision: string;
  binding_revision: string;
  binding_count: string;
  created_at: number;
  updated_at: number;
  browse?: ModelBrowse;
  role_policy?: RolePolicy;
}

interface BindingIdentity {
  endpoint_key_id: string;
  endpoint_base_url: string;
  connector_type: ConnectorType;
  endpoint_note: string;
  endpoint_key_display_head: string;
  endpoint_key_display_tail: string;
  endpoint_key_note: string;
  upstream_model_id: string;
}

export interface BindingCandidate extends BindingIdentity, ServiceProjection {
  source_types: CatalogSourceType[];
}

export interface Binding extends BindingIdentity {
  targets: BindingTarget[];
  id: string;
  ord: number;
}

export interface BindingTargetInput {
  catalog_entry_id?: string;
  expected_pair_revision?: string;
  endpoint_key_id: string;
  upstream_model_id: string;
  native_services: NativeService[];
}
export interface BindingTarget extends BindingTargetInput, ServiceProjection {
  available_native_services?: NativeService[];
  connection_name?: string;
  credential_note?: string;
  endpoint_note?: string;
  key_note?: string;
  display_head?: string;
  display_tail?: string;
  id: string;
  revision: string;
  endpoint_id: string;
  connector_type: ConnectorType;
  configuration_type: ConnectorType;
  base_url: string;
  credential_id: string;
  credential_version: string;
  grant_revision: string;
}

export interface BindingsResponse {
  bindings: Binding[];
  binding_revision: string;
}

export interface DiscoveryAccepted {
  operation_id: string;
  evidence: DiscoveryEvidence;
}

export interface ManualEntriesResponse {
  entries: CatalogEntry[];
}

export interface AffectedModel {
  model: Model;
  bindings: Binding[];
}

export interface ManualUpdateResponse {
  entries: CatalogEntry[];
  affected_models: AffectedModel[];
}

export interface OperationIdentity {
  idempotencyKey: string;
  actionId: string;
}

export type EndpointCreateInput = (
  | {
      source: 'mainstream';
      channel_id: string;
      channel_entry_id?: string;
      channel_revision?: string;
      note: string;
      enabled: boolean;
    }
  | {
      source: 'custom';
      connector_type: ConnectorType;
      base_url: string;
      note: string;
      enabled: boolean;
    }
) & {
  connection_id?: string;
  native_services?: NativeService[];
  rerank_format?: RerankFormat | '';
  rerank_path?: string;
};

export interface EndpointPatchInput {
  connection_id?: string;
  native_services?: NativeService[];
  rerank_format?: RerankFormat | '';
  rerank_path?: string;
  note?: string;
  enabled?: boolean;
  expected_revision: string;
}

export interface EndpointKeyCreateInput extends Partial<KeyQueueConfig> {
  discovery_source_id?: string | null;
  secret?: string;
  credential_id?: string;
  native_services?: NativeService[];
  note: string;
  enabled: boolean;
  force_store_false: boolean;
  ownership_confirmed: true;
  max_concurrency?: number;
  max_rpm?: number;
}

export interface EndpointKeyPatchInput extends Partial<KeyQueueConfig> {
  discovery_source_id?: string | null;
  credential_id?: string;
  native_services?: NativeService[];
  note?: string;
  enabled?: boolean;
  force_store_false?: boolean;
  expected_revision: string;
  max_concurrency?: number;
  max_rpm?: number;
}

export interface ModelCreateInput {
  session_headers?: import('@shared/sessionHeaders').SessionHeaderInput[];
  cloudflare_proxy_enabled?: boolean;
  model_types?: import('@shared/modelTypes').ModelType[];
  transport_rule?: TransportRule;
  provider: string;
  model: string;
  route_strategy?: RouteStrategy;
  silent_retry?: boolean;
  flatten_tool_calls?: boolean;
  auto_ignore_unsupported_parameters?: boolean;
  role_policy?: RolePolicy;
}

export interface ModelPatchInput {
  session_headers?: import('@shared/sessionHeaders').SessionHeaderInput[];
  cloudflare_proxy_enabled?: boolean;
  model_types?: import('@shared/modelTypes').ModelType[];
  transport_rule?: TransportRule;
  provider?: string;
  model?: string;
  route_strategy?: RouteStrategy;
  silent_retry?: boolean;
  flatten_tool_calls?: boolean;
  auto_ignore_unsupported_parameters?: boolean;
  role_policy?: RolePolicy;
  expected_revision: string;
}

export interface BindingSelection {
  native_services?: NativeService[];
  targets?: BindingTargetInput[];
  endpoint_key_id: string;
  upstream_model_id: string;
}

export interface BindingReplacement {
  binding_id: string;
  replacement_upstream_model_id: string;
}

export interface CandidateFilters {
  endpointId?: string;
  keyId?: string;
  source?: CatalogSourceType;
  query?: string;
  cursor?: string;
  limit?: number;
}

export type HomeCapability<T> =
  { state: 'available'; load: (signal?: AbortSignal) => Promise<T> } | { state: 'unavailable' };

export type HomeCheckinStatus =
  | { enabled: false; mutually_exclusive: boolean; blocked_by_other_checkin: boolean }
  | {
      enabled: true;
      mutually_exclusive: boolean;
      blocked_by_other_checkin: boolean;
      asset_type: CreditAsset;
      checked_in_today: boolean;
      balance: string;
      award_min: string;
      award_max: string;
      balance_cap: string;
    };

export interface HomeCheckinResult {
  asset_type: CreditAsset;
  award: string;
  balance: string;
}

export type HomeCheckinCapability =
  | {
      state: 'available';
      load: (accountId: string, signal?: AbortSignal) => Promise<HomeCheckinStatus>;
      submit: (accountId: string, signal?: AbortSignal) => Promise<HomeCheckinResult>;
    }
  | { state: 'unavailable' };

export type HomeGameSummary =
  | {
      game: 'gwent';
      route_id: 'game-gwent';
      kind: 'continue';
      resource_id: string;
      state: 'waiting' | 'active';
    }
  | {
      game: 'lakenotes';
      route_id: 'game-lake-notes';
      kind: 'continue';
      resource_id: string;
      state: 'active';
    }
  | {
      game: 'bluewhale';
      route_id: 'game-bluewhale';
      kind: 'continue';
      resource_id: string;
      state: 'active';
    }
  | {
      game: 'steadycatch';
      route_id: 'game-steady-catch';
      kind: 'continue';
      resource_id: string;
      state: 'active';
    }
  | {
      game: 'blackjack';
      route_id: 'game-blackjack';
      kind: 'continue';
      resource_id: string;
      state: 'waiting' | 'active';
    }
  | {
      game: 'bidding';
      route_id: 'game-bidding';
      kind: 'continue';
      resource_id: string;
      state: 'waiting' | 'active';
    }
  | {
      game: 'likes';
      route_id: 'game-likes';
      kind: 'continue';
      resource_id: string;
      state: 'waiting' | 'active';
    }
  | {
      game: 'fishing';
      route_id: 'game-fishing';
      kind: 'continue';
      resource_id: string;
      state: 'settlement_pending' | 'recovery_required';
    }
  | {
      game: 'linklink';
      route_id: 'game-linklink';
      kind: 'continue';
      resource_id: string;
      state: 'active';
    }
  | {
      game: 'rps';
      route_id: 'game-rps';
      kind: 'continue';
      resource_id: string;
      state: 'started' | 'terminal_processing';
    }
  | {
      game: 'fishing';
      route_id: 'game-fishing';
      kind: 'view';
      resource_id: string;
      created_at: number;
    }
  | {
      game: 'rps';
      route_id: 'game-rps';
      kind: 'view';
      resource_id: string;
      created_at: number;
    };

export type HomeAnnouncementSummary = import('../operations/data').AnnouncementSummary;

export interface HomeAnnouncementPage {
  data: HomeAnnouncementSummary[];
  next_cursor: string | null;
}

export type HomeAnnouncementLoadResult = HomeAnnouncementPage;

export type HomeAnnouncementLoader = (
  cursor: string | null,
  signal?: AbortSignal,
) => Promise<HomeAnnouncementLoadResult>;

export type HomeAnnouncementCapability =
  { state: 'available'; load: HomeAnnouncementLoader } | { state: 'unavailable' };

export interface HomeAdapters {
  checkin: HomeCheckinCapability;
  gameCheckin: HomeCheckinCapability;
  games: HomeCapability<HomeGameSummary[]>;
  announcements: HomeAnnouncementCapability;
}

export type LifecycleIntent = 'export' | 'delete';

export interface AccountExportAttachment {
  blob: Blob;
  schemaVersion: number;
}

export type AccountAuthority = 'active' | 'deleted';

export interface AccountLifecycleAdapter {
  capabilities: Readonly<{ exportAccount: boolean; deleteAccount: boolean }>;
  beginElevation(intent: LifecycleIntent, accountId: string, signal?: AbortSignal): Promise<string>;
  exportAccount(input: {
    accountId: string;
    elevatedToken: string;
    signal?: AbortSignal;
  }): Promise<AccountExportAttachment>;
  deleteAccount(input: {
    accountId: string;
    elevatedToken: string;
    signal?: AbortSignal;
    confirmation: 'DELETE';
  }): Promise<void>;
  readAccountAuthority(accountId: string, signal?: AbortSignal): Promise<AccountAuthority>;
}
