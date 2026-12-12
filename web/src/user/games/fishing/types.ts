import type { PublicIdentity } from '../common/strict';
import type { Bait, GamePayment } from '../common/types';

export const FISHING_TIERS = [
  'small',
  'regular',
  'big',
  'giant',
  'legend',
  'junk',
  'treasure',
] as const;
export type FishingTier = (typeof FISHING_TIERS)[number];

export interface FishingRake {
  readonly platform: string;
  readonly welfare: string;
  readonly thursday: string;
}

export interface FishingPondOutcome {
  readonly returnState: 'available' | 'returned' | 'released' | 'gift';
  readonly gift: PublicIdentity | null;
}

export interface FishingPondReceipt {
  readonly batchID: string;
  readonly ordinal: number;
  readonly returnState: 'returned' | 'released';
  readonly returnedAt: number;
}

export interface FishingPondBatchReceipt {
  readonly batchID: string;
  readonly receipts: readonly FishingPondReceipt[];
}

export type FishingPondBoard = 'cleanup' | 'gifts';
export type FishingPondPeriod = '7d' | '30d' | 'all';

export interface FishingPondRow {
  readonly rank: string;
  readonly itemCount: string;
  readonly identity: PublicIdentity;
  readonly isMe: boolean;
}

export interface FishingPondLeaderboard {
  readonly board: FishingPondBoard;
  readonly period: FishingPondPeriod;
  readonly windowStart: number | null;
  readonly entries: readonly FishingPondRow[];
  readonly me: FishingPondRow | null;
}

export interface FishingOutcome {
  readonly pond?: FishingPondOutcome | null;
  readonly netReward: string;
  readonly rake: FishingRake;
  readonly ordinal: number;
  readonly speciesKey: string;
  readonly tier: FishingTier;
  readonly sizeCM: number;
  /** A display-only blue fat fish length; kept as a decimal string for arbitrary precision. */
  readonly blueFatFishLengthCM: string | null;
  readonly milkCrabLengthCM: string | null;
  readonly reward: string;
}

export interface FishingBatchResult {
  readonly netPayoutTotal: string;
  readonly rake: FishingRake;
  readonly rulesVersion: number;
  readonly payment: GamePayment;
  readonly batchID: string;
  readonly bait: Bait;
  readonly count: 1 | 10;
  readonly unitPrice: string;
  readonly entryTotal: string;
  readonly outcomes: readonly FishingOutcome[];
  readonly payoutTotal: string;
  readonly balance: string;
  readonly gameBalance: string;
  readonly settledAt: number;
  readonly idempotentReplay: boolean;
}

export interface FishingSettlementPending {
  readonly rulesVersion: number;
  readonly payment: GamePayment;
  readonly batchID: string;
  readonly bait: Bait;
  readonly count: 1 | 10;
  readonly entryTotal: string;
  readonly state: 'settlement_pending' | 'recovery_required';
  readonly nextAttemptAt: number | null;
  readonly retryExhausted: boolean;
}

export interface FishingState {
  readonly settlementPending: FishingSettlementPending | null;
  readonly unrevealed: FishingBatchResult | null;
  readonly hasMoreUnrevealed: boolean;
}

interface FishingLeaderboardBase {
  readonly rank: string;
  readonly identity: PublicIdentity;
  readonly isMe: boolean;
}

export interface FishingSingleRow extends FishingLeaderboardBase {
  readonly speciesKey: string;
  readonly sizeCM: number;
  /** A display-only blue fat fish length; kept as a decimal string for arbitrary precision. */
  readonly blueFatFishLengthCM: string | null;
  readonly milkCrabLengthCM: string | null;
}

export interface FishingTotalRow extends FishingLeaderboardBase {
  readonly totalCredits: string;
}

export type FishingLeaderboard =
  | {
      readonly board: 'single';
      readonly windowStart: null;
      readonly entries: readonly FishingSingleRow[];
      readonly me: FishingSingleRow | null;
    }
  | {
      readonly board: 'recent_single';
      readonly windowStart: number;
      readonly entries: readonly FishingSingleRow[];
      readonly me: FishingSingleRow | null;
    }
  | {
      readonly board: 'total';
      readonly windowStart: number;
      readonly entries: readonly FishingTotalRow[];
      readonly me: FishingTotalRow | null;
    };

export type FishingLeaderboardBoard = FishingLeaderboard['board'];

export interface FishingStartIntent {
  readonly bait: Bait;
  readonly count: 1 | 10;
  readonly expectedPrice: string;
  readonly idempotencyKey: string;
}

export type FishingStartResult = FishingBatchResult | FishingSettlementPending;
