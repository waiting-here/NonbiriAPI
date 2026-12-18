import type { KeyQueueConfig } from '@shared/operations/keyQueue';
import type { RecurringDiscount, EffectiveDiscount } from '@shared/operations/recurringDiscount';
import type { SmartBackoff } from '@shared/operations/smartBackoff';
export type CharityCapabilityState =
  'feature_disabled' | 'no_models' | 'no_candidates' | 'available';

export interface CharityCapabilityTokenPrices {
  uncachedInput: string;
  cacheWriteInput: string;
  cacheReadInput: string;
  output: string;
}

export interface CharityModalityPricing {
  inputEnabled: boolean;
  outputEnabled: boolean;
  text?: CharityCapabilityTokenPrices;
  image?: CharityCapabilityTokenPrices;
  audio?: CharityCapabilityTokenPrices;
  video?: CharityCapabilityTokenPrices;
}
export type CharityBasePricing = (
  | {
      mode: 'per_request' | 'per_search_unit';
      userPriceMilli: string;
      discountedUserPriceMilli: string;
      currentUserPriceMilli: string;
    }
  | {
      mode: 'per_token';
      userPricesMilli: CharityCapabilityTokenPrices;
      discountedUserPricesMilli: CharityCapabilityTokenPrices;
      currentUserPricesMilli: CharityCapabilityTokenPrices;
    }
) & {
  userModalitiesMilli?: CharityModalityPricing;
  discountedUserModalitiesMilli?: CharityModalityPricing;
  currentUserModalitiesMilli?: CharityModalityPricing;
};

export type CharityCapabilityPricing = CharityBasePricing & {
  longContext?: CharityBasePricing & { inputThreshold: string };
  contextPenalty?: { inputThreshold: string; fineMilli: string };
};

export interface CharityCapabilityDiscount {
  enabled: boolean;
  percent: number;
  startAt: number | null;
  endAt: number | null;
}

export interface CharityCapabilityModel {
  modelTypes: import('@shared/modelTypes').ModelType[];
  recentSuccess?: import('@shared/operations/charitySuccess').CharitySuccess | null;
  id: string;
  provider: string;
  model: string;
  fullName: string;
  pricing: CharityCapabilityPricing;
  discount: CharityCapabilityDiscount;
  recurringDiscount: RecurringDiscount;
  effectiveDiscount: EffectiveDiscount;
}

export interface CharityCapability {
  state: CharityCapabilityState;
  models: CharityCapabilityModel[];
  donationIntake: DonationIntakeState;
  serverNow: number;
}

export type DonationIntakeState = 'open' | 'closed';

export type DonationStatus = 'pending' | 'approved' | 'rejected' | 'deleted' | 'expired';

export type DonationKeyState =
  | 'pending'
  | 'disabled'
  | 'suspended'
  | 'exhausted'
  | 'expired'
  | 'ended'
  | 'available'
  | 'rate_limited';

export type DonationKeyEndedReason =
  'member_removed' | 'withdrawn' | 'terminated' | 'expired' | 'account_deleted';

export interface DonationLimits {
  inputTokens?: string | null;
  outputTokens?: string | null;
  price: string | null;
  calls: string | null;
  tokens: string | null;
}

export interface DonationUsage {
  inputTokensUsed?: string;
  outputTokensUsed?: string;
  inputTokensInflight?: string;
  outputTokensInflight?: string;
  unattributedTotalTokens?: string;
  priceUsed: string;
  priceInflight: string;
  callsUsed: string;
  callsInflight: string;
  tokensUsed: string;
  tokensInflight: string;
}

export interface DonationStreak {
  generation: string;
  count: string;
  failureDisabled: boolean;
}

export interface DonationCustomSource {
  kind: 'custom';
  connectorType: string;
  baseUrl: string;
}

export interface DonationMainstreamSource {
  kind: 'mainstream';
  channelId: string;
  name: string;
  connectorType: string;
  baseUrl: string;
}

export type DonationKeySource = DonationCustomSource | DonationMainstreamSource;

export interface EndpointOriginCustom {
  kind: 'custom';
}

export interface EndpointOriginMainstream {
  kind: 'mainstream';
  channelId: string;
  name: string;
}

export type EndpointOrigin = EndpointOriginCustom | EndpointOriginMainstream;

export interface DonationKey {
  serviceStatuses?: import('@shared/operations/resourceHealth').ServiceStatus[];
  endpointId?: string | null;
  inputTokenReserve?: string | null;
  outputTokenReserve?: string | null;
  breakdownStartedAt?: number;
  failureDisableThreshold: string;
  smartBackoff: SmartBackoff | null;
  id: string;
  endpointKeyId: string | null;
  displayHead: string;
  displayTail: string;
  source: DonationKeySource;
  physicalEnabled: boolean;
  charityState: DonationKeyState;
  rateLimitedUntil: number | null;
  limits: DonationLimits;
  usage: DonationUsage;
  tokenReserve: number;
  streak: DonationStreak;
  expiresAt: number | null;
  endedReason: DonationKeyEndedReason | null;
}

export interface DonationReviewResult {
  decision: 'approve' | 'reject';
  reason: string;
  reviewedAt: number;
}

export interface Donation {
  useSummary?: import('@shared/operations/donationUses').UseSummary;
  ownerHiddenAt?: number | null;
  discordPublicThanks?: boolean | null;
  id: string;
  status: DonationStatus;
  revision: string;
  description: string;
  reviewResult: DonationReviewResult | null;
  keys: DonationKey[];
  createdAt: number;
  updatedAt: number;
}

export interface CursorPage<T> {
  data: T[];
  nextCursor: string | null;
}

export interface EndpointSummary {
  id: string;
  connectorType: string;
  baseUrl: string;
  origin: EndpointOrigin;
  note: string;
  enabled: boolean;
  revision: string;
  keyCount: string;
  createdAt: number;
  updatedAt: number;
}

export interface EndpointKeySummary {
  nativeServices?: import('@shared/nativeServices').NativeService[];
  credentialId?: string;
  credentialVersion?: string;
  grantRevision?: string;
  discoverySourceId?: string | null;
  id: string;
  endpointId: string;
  displayHead: string;
  displayTail: string;
  note: string;
  enabled: boolean;
  forceStoreFalse: boolean;
  maxConcurrency: number;
  maxRPM: number;
  queue?: KeyQueueConfig;
  suspensionState: 'none' | 'security_processing';
  revision: string;
  createdAt: number;
  updatedAt: number;
}

export type EndpointKeyEligibility =
  'eligible' | 'already_donated' | 'security_processing' | 'unavailable';

export interface EndpointKeyChoice {
  snapshotStale?: boolean;
  endpoint: EndpointSummary;
  key: EndpointKeySummary;
  eligibility: EndpointKeyEligibility;
}

export type ActivitiesMasterReason = 'available' | 'disabled' | 'configuration_error';

export interface ActivitiesMaster {
  enabled: boolean;
  available: boolean;
  reason: ActivitiesMasterReason;
}

export type WelfareState =
  'unavailable' | 'available' | 'claimed' | 'ineligible' | 'empty' | 'configuration_error';

export interface WelfareView {
  asset: 'game';
  poolAsset: 'general';
  enabled: boolean;
  state: WelfareState;
  siteDay: string;
  threshold: string;
  cap: string;
  poolBalance: string;
  claimedToday: boolean;
}

export type ThursdayState =
  'unavailable' | 'not_open' | 'open' | 'settling' | 'ended' | 'configuration_error';

export interface ThursdayCurrent {
  periodId: string;
  revision: string;
  opensAt: number;
  closesAt: number;
  literature: string;
  entry: string;
  perUserLimit: number;
  poolBalance: string;
  myCount: string;
  myContributed: string;
}

export interface ThursdayNext {
  periodId: string;
  opensAt: number;
  closesAt: number;
  literature: string;
  entry: string;
  perUserLimit: number;
  poolBalance: string;
}

export type ThursdayUnpaidReason = 'account_banned' | 'account_deleted';

export interface ThursdayLastResult {
  periodId: string;
  myCount: string;
  myContributed: string;
  payout: string;
  unpaidReason: ThursdayUnpaidReason | null;
}

export interface ThursdayView {
  enabled: boolean;
  state: ThursdayState;
  serverNow: number;
  current: ThursdayCurrent | null;
  next: ThursdayNext | null;
  lastResult: ThursdayLastResult | null;
}

export interface ActivitiesSnapshot {
  refreshAt?: number;
  loan: import('@shared/operations/loans').LoanView;
  master: ActivitiesMaster;
  welfare: WelfareView;
  thursday: ThursdayView;
}

export interface WelfareClaimResult {
  asset: 'game';
  poolAsset: 'general';
  gameBalance: string;
  awarded: string;
  balance: string;
  poolBalance: string;
  siteDay: string;
}

export interface ThursdayContributionResult {
  count: string;
  balance: string;
  poolBalance: string;
}

export type MutationFeedbackKind = 'success' | 'rejected' | 'unknown' | 'reconciled';

export interface MutationFeedback {
  kind: MutationFeedbackKind;
  action: 'create' | 'edit' | 'withdraw' | 'terminate' | 'welfare' | 'thursday';
  error?: unknown;
  awarded?: string;
}
