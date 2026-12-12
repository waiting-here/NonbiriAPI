import type { BlueWhaleRewards } from '@shared/games/bluewhale';
import type { LakeSettings } from '@shared/lakenotes/api';
import type { DuelConfig } from './duel/types';
import type { BlackjackSnapshot } from '@shared/games/blackjack';

export const BAITS = ['worm', 'lure', 'premium'] as const;
export const LINKLINK_SPECS = ['6x8', '8x8', '10x10'] as const;
export const RPS_MODES = ['quick', 'standard', 'deathmatch'] as const;

export type Bait = (typeof BAITS)[number];
export type LinkLinkSpec = (typeof LINKLINK_SPECS)[number];
export type RPSMode = (typeof RPS_MODES)[number];

export interface RPSModeConfig {
  readonly enabled: boolean;
  readonly base: string;
  readonly queueSeconds: number;
  readonly rules?: {
    readonly gestureSeconds: number;
    readonly dealerSeconds: number;
    readonly followerSeconds: number;
    readonly pumpsBP: {
      readonly platform: number;
      readonly welfare: number;
      readonly thursday: number;
    };
  };
}

export interface GamePayment {
  readonly general: string;
  readonly game: string;
}

export type GameID =
  | 'fishing'
  | 'linklink'
  | 'rps'
  | 'bidding'
  | 'likes'
  | 'blackjack'
  | 'gwent'
  | 'bluewhale'
  | 'steadycatch'
  | 'lakenotes';
export type OnboardingGameID = Exclude<GameID, 'gwent' | 'steadycatch' | 'lakenotes' | 'bluewhale'>;
export type OnboardingTaskKey =
  | Bait
  | LinkLinkSpec
  | RPSMode
  | 'complete_tier_1'
  | 'complete_tier_2'
  | 'complete_tier_3'
  | 'first_win'
  | 'quick_complete'
  | 'quick_win'
  | 'standard_complete'
  | 'standard_win'
  | 'complete'
  | 'first_bust'
  | 'first_21'
  | 'first_natural_21';

export interface OnboardingItem {
  readonly key: OnboardingTaskKey;
  readonly reward: string;
  readonly assetType: 'general';
  readonly completed: boolean;
}

export interface OnboardingProgress {
  readonly items: readonly OnboardingItem[];
  readonly allCompleted: boolean;
}

export interface GamesSnapshot {
  readonly serverNow: number;
  readonly balance: string;
  readonly gameBalance: string;
  readonly tutorialRPSSeen: boolean;
  readonly onboarding: Readonly<Record<OnboardingGameID, OnboardingProgress>>;
  readonly gamesEnabled: boolean;
  readonly bidding: DuelConfig;
  readonly likes: DuelConfig;
  readonly gwent: DuelConfig;
  readonly lakenotes: LakeSettings;
  readonly bluewhale: BlueWhaleRewards & {
    enabled: boolean;
    available: boolean;
    price: string;
    express_first_cleared: boolean;
    voyage_first_cleared: boolean;
  };
  readonly steadycatch: {
    readonly enabled: boolean;
    readonly available: boolean;
    readonly price: string;
    readonly firstClearReward: string;
    readonly firstCleared: boolean;
  };
  readonly blackjack: BlackjackSnapshot;
  readonly fishing: {
    readonly enabled: boolean;
    readonly available: boolean;
    readonly blueFishChanceBPS: number;
    readonly milkCrabChanceBPS: number;
    readonly baitPrices: Readonly<Record<Bait, string>>;
  };
  readonly linklink: {
    readonly enabled: boolean;
    readonly specs: Readonly<
      Record<
        LinkLinkSpec,
        {
          readonly enabled: boolean;
          readonly price: string;
          readonly seconds: 150 | 180 | 240;
        }
      >
    >;
  };
  readonly rps: {
    readonly enabled: boolean;
    readonly modes: Readonly<Record<RPSMode, RPSModeConfig>>;
  };
}
