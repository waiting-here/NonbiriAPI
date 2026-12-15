import { createIdempotencyKey, gameRequest, isResponseUnknown } from '../common/request';
import type {
  CatchActionKind,
  DecorItemId,
  FeedItemId,
  GameSnapshot,
  NeighborFilterKind,
  NeighborStation,
  WhaleOutfitId,
} from './game/types';

export const base = '/api/games/whale-haven';
type Settings = { enabled: boolean; exchange_enabled: boolean; values: Record<string, number> };
export interface Profile {
  snapshot: GameSnapshot;
  conch_reward?: string;
  settings: Settings;
  settings_revision: string;
  timezone_offset_minutes: number;
  social: {
    open: boolean;
    door: string;
    accept_work: boolean;
    away: null | {
      target: string;
      label: string;
      allow_hire: boolean;
      working: boolean;
      meal_paused?: boolean;
      started_at_ms: number;
      work_ends_at_ms?: number;
    };
    guests: {
      neighbor_id: string;
      label: string;
      whale_name: string;
      whale_outfit: WhaleOutfitId;
      allow_hire: boolean;
      hire_blocked?: 'quota' | 'wallet_full';
      working: boolean;
      started_at_ms: number;
      work_ends_at_ms?: number;
    }[];
  };
}
export type Action =
  | { type: 'adopt'; name: string; open: boolean }
  | { type: 'rename'; name: string }
  | { type: 'buy_feed'; feedId: FeedItemId; quantity?: number }
  | { type: 'use_feed'; feedId: FeedItemId; maxSpillGrams?: number }
  | { type: 'toggle_decor'; decorId: DecorItemId }
  | { type: 'select_outfit'; outfitId: WhaleOutfitId }
  | { type: 'toggle_sleep'; forceSleep?: boolean }
  | { type: 'interact'; zone: 'head' | 'body'; streak: number }
  | { type: 'set_open'; open: boolean }
  | { type: 'send_visit'; target: string; allowHire: boolean; presetId?: string }
  | { type: 'toggle_pin_neighbor'; neighborId: string }
  | { type: 'catch_guest'; neighborId: string; action: CatchActionKind; presetId?: string }
  | {
      type: 'set_preference';
      key: 'petRoamEnabled' | 'petLookEnabled' | 'autoVisitEnabled';
      enabled: boolean;
    }
  | {
      type:
        | 'recall_home'
        | 'harvest_pearls'
        | 'toggle_auto_refill'
        | 'activate_aroma'
        | 'spin_conch_gacha'
        | 'chat';
    };
export type Neighbor = NeighborStation & { pinned: boolean };
export interface NeighborHouse {
  house: Neighbor;
  guests: {
    whaleName: string;
    whaleOutfit: WhaleOutfitId;
    stage: 'eating' | 'working';
    mine: boolean;
  }[];
}
export interface Quote {
  quantity: string;
  max_lots: string;
  settings_revision: string;
  profile_revision: string;
  source_pearls: string;
  gross_general_milli: string;
  platform_milli: string;
  welfare_milli: string;
  thursday_milli: string;
  net_general_milli: string;
  daily_source_remaining: string;
  general_wallet_cap_milli: string;
  wallet_cap_blocked: boolean;
}
export async function fetchProfile(signal?: AbortSignal) {
  return (await gameRequest<Profile>(base + '/profile', { signal })).data;
}
export async function searchNeighbors(q: string, filter: NeighborFilterKind, signal: AbortSignal) {
  const params = new URLSearchParams({ q, filter });
  return (
    await gameRequest<{ items: Neighbor[] }>(base + '/neighbors/search?' + params, { signal })
  ).data.items;
}
export async function fetchNeighborHouse(door: string, signal: AbortSignal) {
  const params = new URLSearchParams({ door });
  return (await gameRequest<NeighborHouse>(base + '/neighbors/house?' + params, { signal })).data;
}
export type RecoveryState = {
  status: 'offline' | 'missing';
  canRetry: boolean;
};
export type RecoveryChoice = 'check' | 'retry' | 'leave';
export type Recover = (state: RecoveryState) => Promise<RecoveryChoice>;

async function post(path: string, json: unknown, recover: Recover): Promise<Profile | null> {
  const options = { method: 'POST' as const, json, idempotencyKey: createIdempotencyKey() };
  const started = Math.floor(Date.now() / 1000);
  const canRetry = () => {
    const elapsed = Math.floor(Date.now() / 1000) - started;
    return elapsed >= 0 && elapsed < 24 * 60 * 60;
  };
  const send = async () => {
    try {
      const { data } = await gameRequest<Profile>(base + path, options);
      if (data?.snapshot && data.settings_revision) return data;
    } catch (error) {
      if (!isResponseUnknown(error)) throw error;
    }
    return null;
  };

  // Preserve the single automatic retry. If both replies go missing, a
  // receipt lookup can confirm a committed operation without placing it.
  const first = await send();
  if (first) return first;
  if (canRetry()) {
    const second = await send();
    if (second) return second;
  }
  for (;;) {
    let status: RecoveryState['status'] = 'offline';
    try {
      const { data } = await gameRequest<{ receipt: Profile | null }>(
        base + path + '/receipt',
        options,
      );
      if (data?.receipt?.snapshot && data.receipt.settings_revision) return data.receipt;
      if (data?.receipt === null) status = 'missing';
    } catch {
      // An unavailable check says nothing about the original write.
    }
    const choice = await recover({ status, canRetry: canRetry() });
    if (choice === 'leave') return null;
    // The tab may have been suspended while the question was on screen.
    if (choice === 'retry' && canRetry()) {
      const retried = await send();
      if (retried) return retried;
    }
  }
}
export function act(profile: Profile, action: Action, recover: Recover) {
  return post(
    '/actions',
    {
      ...action,
      expected_profile_revision: String(profile.snapshot.revision),
      expected_settings_revision: profile.settings_revision,
    },
    recover,
  );
}
export async function getQuote(quantity: string, signal?: AbortSignal) {
  return (
    await gameRequest<Quote>(base + '/exchange/quote', {
      method: 'POST',
      json: { quantity },
      signal,
    })
  ).data;
}
export function exchange(quote: Quote, recover: Recover) {
  return post(
    '/exchange',
    {
      quantity: quote.quantity,
      expected_settings_revision: quote.settings_revision,
      expected_profile_revision: quote.profile_revision,
    },
    recover,
  );
}
export function costWithCoupon(profile: Profile, basePrice: number) {
  const discountBP = profile.settings.values.coupon_discount_bp ?? 0;
  if (!profile.snapshot.home.buffs?.wardrobeDiscountCoupons || basePrice <= 0 || discountBP <= 0)
    return basePrice;
  return Math.max(1, Math.floor((basePrice * (10_000 - discountBP)) / 10_000));
}
