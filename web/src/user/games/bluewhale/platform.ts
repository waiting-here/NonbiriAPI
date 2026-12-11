import { ApiError } from '@shared/query/http';
import { createIdempotencyKey, gameRequest } from '../common/request';
import type { GamesSnapshot, GamePayment } from '../common/types';
import { savedVoyageID } from './savedVoyage';
import type { Mode } from './harbor/content';

const base = '/api/games/bluewhale';
export const sessionKey = ['user', 'games', 'bluewhale', 'session'] as const;
export {
  boardKey,
  formatElapsedSeconds,
  type BoardRow,
  type BoardWindow,
  type BoardResponse,
} from './boardModel';
export interface HarborProgress {
  clears: Partial<Record<Mode, number[]>>;
  badges: string[];
}
export interface HarborState {
  current: Voyage | null;
  pending_closure?: Voyage;
  sealed: Voyage[];
  progress: HarborProgress;
}
export interface RuleClosure {
  status: 'cancelled' | 'returned';
  score: number;
  elapsed_centis?: number;
  standard?: Outcome;
  id: string;
  mode: Mode;
  challenge: number;
  created_at: number;
  terminal_at: number;
  payment: GamePayment;
  closure_reason: string;
}
export function ruleClosures(cursor: string | null, signal?: AbortSignal) {
  const query = cursor ? '?' + new URLSearchParams({ cursor }).toString() : '';
  return gameRequest<{ items: RuleClosure[]; next_cursor: string | null }>(
    base + '/rule-closures' + query,
    { signal },
  ).then(({ data }) => data);
}
export interface BoardTarget {
  mode: Mode;
  challenge?: number;
}
export interface Outcome {
  first_clear: boolean;
  reward: string;
  score: number;
  elapsed_centis?: number;
  elapsed_seconds?: number;
  personal_best?: boolean;
}
export interface Voyage extends Outcome {
  id: string;
  mode: Mode;
  seed: number;
  challenge?: number;
  segment?: number;
  terminal_at?: number | null;
  sealed_at?: number | null;
  resumed_at?: number | null;
  sealed_snapshot?: object;
  standard?: Outcome;
  mark?: {
    mode: Mode;
    challenge: number;
    progress: number;
    elapsed_centis: number;
    score: number;
    overloads: number;
    loss_tenths: number;
    build: string;
    live: boolean;
  };
  progress?: HarborProgress;
  closure_reason?: string;
  status: 'playing' | 'sealed' | 'completed' | 'returned' | 'failed' | 'abandoned' | 'cancelled';
  first_clear_reward: string;
  endless_first_clear_reward?: string;
  payment: GamePayment;
}
// The four slots plus a live voyage each carry at most one bounded snapshot.
const responseBudget = 3 * 1024 * 1024;
// Saved IDs only hint which closure to return alongside the normal harbor state.
function voyageHint(id: unknown): string | undefined {
  return typeof id === 'string' && /^bw_[A-Za-z0-9_-]{22}$/.test(id) ? id : undefined;
}
export async function harborState(signal?: AbortSignal, pendingID?: string) {
  const hint = voyageHint(pendingID);
  const query = hint ? '?pending_id=' + hint : '';
  return (
    await gameRequest<HarborState>(base + '/state' + query, {
      signal,
      maxResponseBytes: responseBudget,
    })
  ).data;
}
type Action = 'resume' | 'seal' | 'checkpoint' | 'finish' | 'abandon';
type Mutation = {
  action: Action;
  id: string;
  body: object;
  key: string;
  segment: number;
  checkpoint?: object;
};
type Pending = { action: 'start'; mode: Mode; challenge: number; key: string } | Mutation;
export class VoyageRequests {
  state: HarborState = { current: null, sealed: [], progress: { clears: {}, badges: [] } };
  get latest() {
    return this.state.current;
  }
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

  recoveryID(): string | undefined {
    const op = this.pending;
    return (
      (op && op.action !== 'start' ? voyageHint(op.id) : undefined) ?? voyageHint(savedVoyageID())
    );
  }

  reconcile(state: HarborState) {
    this.state = state;
    const op = this.pending;
    if (!op) return;
    // A start has no voyage ID until its idempotent response returns.
    if (op.action === 'start') return;
    const active =
      state.current?.status === 'playing' && state.current.id === op.id ? state.current : null;
    const sealed = state.sealed?.find((v) => v.id === op.id);
    if (op.checkpoint && active?.standard && active.segment === op.segment) {
      this.remember({ ...op, checkpoint: undefined });
      return;
    }
    const current =
      op.action === 'resume' ? sealed : op.action === 'abandon' ? (sealed ?? active) : active;
    if (!current || (current.segment ?? 0) > (op.segment ?? 0)) this.complete(op);
  }
  private remember(value: Pending | null) {
    this.pending = value;
    this.persist(value);
  }
  private complete(op: Pending) {
    if (this.pending?.key === op.key) this.pending = null;
    try {
      const saved = JSON.parse(sessionStorage.getItem(this.storageKey) ?? 'null');
      if (saved?.key === op.key) sessionStorage.removeItem(this.storageKey);
    } catch {
      /* Keep unrelated requests intact when storage is unavailable. */
    }
  }
  private persist(value: Pending | null) {
    try {
      if (value) sessionStorage.setItem(this.storageKey, JSON.stringify(value));
      else sessionStorage.removeItem(this.storageKey);
    } catch {
      /* Retain the in-memory request. */
    }
  }

  private accept(v: Voyage) {
    const sealed = (this.state.sealed ?? []).filter((item) => item.id !== v.id);
    if (v.status === 'sealed') sealed.push(v);
    let current = this.latest;
    if (v.closure_reason === 'rules_changed' && current && current.id !== v.id) {
      this.state = { ...this.state, sealed, pending_closure: v };
      return v;
    }
    if (v.closure_reason === 'rules_changed') this.state = { ...this.state, pending_closure: v };
    if (v.status !== 'sealed') current = v;
    else if (current?.id === v.id) current = null;
    this.state = { ...this.state, current, sealed, progress: v.progress ?? this.state.progress };
    return v;
  }
  async start(mode: Mode, challenge: number) {
    if (this.latest?.status === 'playing' && this.pending?.action !== 'start') return this.latest;
    const op =
      this.pending?.action === 'start'
        ? this.pending
        : { action: 'start' as const, mode, challenge, key: createIdempotencyKey() };
    this.remember(op);
    try {
      const { data } = await gameRequest<Voyage>(base + '/sessions', {
        method: 'POST',
        json: { mode: op.mode, challenge: op.challenge ?? 0 },
        idempotencyKey: op.key,
        maxResponseBytes: responseBudget,
      });
      this.complete(op);
      return this.accept(data);
    } catch (error) {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        if (error.status === 409) {
          const state = await harborState();
          this.reconcile(state);
          if (state.current?.status === 'playing') {
            this.complete(op);
            return state.current;
          }
        }
        this.complete(op);
      }
      throw error;
    }
  }
  private async post(op: Mutation) {
    return (
      await gameRequest<Voyage>(
        base +
          '/sessions/' +
          encodeURIComponent(op.id) +
          '/' +
          op.action +
          '?segment=' +
          (op.segment ?? 0),
        {
          method: 'POST',
          json: op.body,
          idempotencyKey: op.key,
          maxResponseBytes: responseBudget,
        },
      )
    ).data;
  }
  // Record both segments before sending either. Losing a checkpoint response must
  // never replace an offline dive's terminal commands with just the standard clear.
  async submit(
    v: Voyage,
    action: Action,
    body: object = {},
    checkpoint?: object,
    inFlight?: Promise<Voyage>,
  ) {
    const previous = this.pending;
    const op: Mutation =
      previous && previous.action === action && previous.id === v.id
        ? previous
        : {
            id: v.id,
            action,
            key: createIdempotencyKey(),
            body,
            segment: (v.segment ?? 0) + (checkpoint ? 1 : 0),
            checkpoint,
          };
    // A quick dive can end before the standard clear comes back. A reload at
    // this point must recover both recordings while the first request is live.
    if (inFlight && checkpoint) {
      this.persist(op);
      const standard = await inFlight.catch((error: unknown) => {
        if (error instanceof Error && error.name === 'VoyageChanged') throw error;
      });
      if (standard) {
        if (standard.status !== 'playing') {
          this.complete(op);
          return standard;
        }
        op.checkpoint = undefined;
      }
    }
    this.remember(op);
    return this.retry(op);
  }
  async retry(op: Mutation) {
    try {
      if (op.checkpoint) {
        const standard = await this.post({
          ...op,
          action: 'checkpoint',
          segment: op.segment - 1,
          body: op.checkpoint,
        });
        this.accept(standard);
        if (standard.status !== 'playing') {
          this.complete(op);
          return standard;
        }
        op = { ...op, checkpoint: undefined };
        this.remember(op);
      }
      const v = await this.post(op);
      this.complete(op);
      return this.accept(v);
    } catch (error) {
      const known = await harborState(undefined, op.id).catch(() => null);
      if (known) {
        if (this.pending && this.pending.key !== op.key) {
          const previous = known.pending_closure;
          if (previous?.id === op.id) {
            this.complete(op);
            return this.accept(previous);
          }
          throw error;
        }
        this.reconcile(known);
        if (!this.pending) {
          if (known.pending_closure?.id === op.id) return known.pending_closure;
          const v = [known.current, ...(known.sealed ?? [])].find((item) => item?.id === op.id);
          const at = op.segment ?? 0;
          if (v && (v.segment ?? 0) === at) {
            if (op.action === 'seal' && v.status === 'sealed') return v;
            if (v.status !== 'sealed' && v.status !== 'playing') return v;
          }
          if (
            v?.status === 'playing' &&
            v.segment === at + 1 &&
            (op.action === 'resume' || (op.action === 'checkpoint' && !!v.standard))
          )
            return v;
          // A later resume can leave the same id live with a different snapshot.
          // Don't attach old commands to that newer segment or show a false receipt.
          const changed = new Error('航次已在其他窗口更新，已返回港口。');
          changed.name = 'VoyageChanged';
          throw changed;
        }
      }
      throw error;
    }
  }
}
export type HarborPhase = 'home' | 'sailing' | 'settling';

export interface HarborHost {
  config: GamesSnapshot['bluewhale'];
  open: boolean;
  requests: VoyageRequests;
  refresh: (result: Voyage) => void;
  openBoard: (target: BoardTarget) => void;
  standing: (target: BoardTarget) => Promise<string | undefined>;
  notifySound: (enabled: boolean) => void;
  notifyPhase?: (phase: HarborPhase) => void;
}
export interface HarborFrame extends HTMLIFrameElement {
  harborHost?: HarborHost;
}
export interface HarborWindow extends Window {
  harborControls?: { update(): void; rules(): void; sound(): void; mode(): Mode };
}
