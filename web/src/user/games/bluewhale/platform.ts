import { ApiError } from '@shared/query/http';
import { createIdempotencyKey, gameRequest } from '../common/request';
import type { GamesSnapshot, GamePayment } from '../common/types';
import type { Mode } from './harbor/content';

const base = '/api/games/bluewhale';
export const sessionKey = ['user', 'games', 'bluewhale', 'session'] as const;
export const boardKey = ['user', 'games', 'bluewhale', 'leaderboard'] as const;
export type BoardKind = 'speedrun' | 'score';
export type BoardWindow = '7d' | '30d' | 'all';
export interface BoardRow {
  rank: string;
  score: number;
  elapsed_seconds: number;
  achieved_at: number;
  is_me: boolean;
  identity: unknown;
}
export interface BoardResponse {
  as_of: number;
  mode: Mode;
  board: BoardKind;
  window: BoardWindow;
  rows: BoardRow[];
  me: BoardRow | null;
}
export interface Voyage {
  id: string;
  mode: Mode;
  seed: number;
  status: 'playing' | 'sealed' | 'completed' | 'returned' | 'failed' | 'abandoned' | 'cancelled';
  score: number;
  elapsed_seconds?: number;
  sealed_at?: number | null;
  first_clear: boolean;
  reward: string;
  first_clear_reward: string;
  payment: GamePayment;
}
export function formatElapsedSeconds(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
}
export async function latestVoyage(signal?: AbortSignal) {
  return (await gameRequest<Voyage | null>(base + '/session', { signal })).data;
}

type Pending =
  | { action: 'start'; mode: Mode; key: string }
  | { action: 'finish' | 'abandon'; id: string; body: object; key: string };

export class VoyageRequests {
  latest: Voyage | null = null;
  pending: Pending | null = null;
  private readonly storageKey: string;
  constructor(userID: string) {
    this.storageKey = 'nb.bluewhale.request.' + userID;
    try {
      this.pending = JSON.parse(sessionStorage.getItem(this.storageKey) ?? 'null');
    } catch {
      /* A restricted browser can retry requests in memory. */
    }
  }
  reconcile(latest: Voyage | null) {
    this.latest = latest;
    const op = this.pending;
    if (!op || !latest) return;
    if (
      op.action === 'start'
        ? latest.status === 'playing'
        : latest.id !== op.id || latest.status !== 'playing'
    ) {
      this.remember(null);
    }
  }
  private remember(value: Pending | null) {
    this.pending = value;
    try {
      if (value) sessionStorage.setItem(this.storageKey, JSON.stringify(value));
      else sessionStorage.removeItem(this.storageKey);
    } catch {
      /* Retain the in-memory request. */
    }
  }
  async start(mode: Mode) {
    if (this.latest?.status === 'playing') {
      this.remember(null);
      return this.latest;
    }
    const op =
      this.pending?.action === 'start'
        ? this.pending
        : { action: 'start' as const, mode, key: createIdempotencyKey() };
    this.remember(op);
    try {
      const { data } = await gameRequest<Voyage>(base + '/sessions', {
        method: 'POST',
        json: { mode: op.mode },
        idempotencyKey: op.key,
      });
      this.latest = data;
      this.remember(null);
      return data;
    } catch (error) {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        if (error.status === 409) {
          const active = await latestVoyage();
          if (active?.status === 'playing') {
            this.latest = active;
            this.remember(null);
            return active;
          }
        }
        this.remember(null);
      }
      throw error;
    }
  }
  async finish(id: string, body: object, abandon = false) {
    const op =
      this.pending &&
      this.pending.action !== 'start' &&
      this.pending.id === id &&
      (!abandon || this.pending.action === 'abandon')
        ? this.pending
        : {
            action: abandon ? ('abandon' as const) : ('finish' as const),
            id,
            body: abandon ? {} : body,
            key: createIdempotencyKey(),
          };
    this.remember(op);
    let result: Voyage;
    try {
      result = (
        await gameRequest<Voyage>(base + '/sessions/' + encodeURIComponent(id) + '/' + op.action, {
          method: 'POST',
          json: op.body,
          idempotencyKey: op.key,
        })
      ).data;
    } catch (error) {
      const known = await latestVoyage().catch(() => null);
      if (!known || known.id !== id || known.status === 'playing') throw error;
      result = known;
    }
    this.latest = result;
    this.remember(null);
    return result;
  }
}

export type HarborPhase = 'home' | 'sailing' | 'settling';

export interface HarborHost {
  config: GamesSnapshot['bluewhale'];
  open: boolean;
  requests: VoyageRequests;
  refresh: (result: Voyage) => void;
  notifySound: (enabled: boolean) => void;
  notifyPhase?: (phase: HarborPhase) => void;
}
export interface HarborFrame extends HTMLIFrameElement {
  harborHost?: HarborHost;
}
export interface HarborWindow extends Window {
  harborControls?: { update(): void; rules(): void; sound(): void };
}
