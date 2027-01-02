import { ApiError, isAccountChanged, isStewardPermissionDenied } from '@shared/query/http';
import { operationKey } from './api';
import type {
  DiscoveryEvidence,
  DiscoveryRef,
  DiscoverySelection,
  DiscoveryTarget,
} from './donationDiscovery';

export type DiscoveryStatus =
  'succeeded' | 'failed' | 'ineligible' | 'conflict' | 'superseded' | 'unconfirmed';
export interface DiscoveryResult extends DiscoveryRef {
  status: DiscoveryStatus;
  count?: string;
  reason?: DiscoveryEvidence['safe_class'];
  observedAt?: number;
}
interface Transport {
  select: (donationID: string | null, cursor: string | null) => Promise<DiscoverySelection>;
  start: (item: DiscoveryRef, key: string) => Promise<DiscoveryEvidence>;
  read: (item: DiscoveryRef) => Promise<DiscoveryEvidence>;
  guard: () => void;
  progress: () => void;
  wait: () => Promise<void>;
}

// Selection and work are streamed one bounded page at a time. A lost response
// keeps the exact request key; resume never guesses that a send did not happen.
export class DonationDiscoveryRun {
  phase: 'running' | 'paused' | 'done' = 'paused';
  error: unknown = null;
  readonly counts = { selected: 0, processed: 0, succeeded: 0, failed: 0, skipped: 0 };
  readonly results: DiscoveryResult[] = [];
  current: DiscoveryRef | null = null;
  private queue: DiscoveryRef[] = [];
  private cursor: string | null = null;
  private selectionDone = false;
  private pending: { item: DiscoveryRef; key: string; revision?: string } | null = null;
  private stopped = false;
  private running = false;

  constructor(
    private readonly target: DiscoveryTarget,
    private readonly io: Transport,
  ) {
    if ('key_id' in target) {
      this.queue = [target];
      this.counts.selected = 1;
      this.selectionDone = true;
    }
  }
  stop() {
    if (this.phase !== 'running' || this.stopped) return;
    this.stopped = true;
    this.io.progress();
  }
  get stopping() {
    return this.phase === 'running' && this.stopped;
  }
  get needsRequestKey() {
    return this.current !== null && this.pending === null;
  }
  get awaitingResult() {
    return this.pending?.revision !== undefined;
  }
  async skipResult() {
    if (this.phase !== 'paused' || !this.error || !this.awaitingResult) return;
    if (isAccountChanged(this.error) || isStewardPermissionDenied(this.error)) return;
    this.finish('unconfirmed');
    await this.resume();
  }
  private finish(status: DiscoveryStatus, evidence?: DiscoveryEvidence) {
    if (!this.pending) return;
    const result = {
      ...this.pending.item,
      status,
      count: evidence?.count ?? undefined,
      reason: evidence?.safe_class,
      observedAt: evidence?.observed_at ?? undefined,
    };
    if (this.results.length === 100) this.results.shift();
    this.results.push(result);
    this.counts.processed++;
    if (status === 'succeeded') this.counts.succeeded++;
    else if (status === 'failed') this.counts.failed++;
    else this.counts.skipped++;
    this.pending = null;
    this.current = null;
    this.io.progress();
  }
  async resume() {
    if (
      this.running ||
      this.phase === 'done' ||
      isAccountChanged(this.error) ||
      isStewardPermissionDenied(this.error)
    )
      return;
    this.running = true;
    this.stopped = false;
    this.error = null;
    this.phase = 'running';
    this.io.progress();
    let polls = 0;
    try {
      while (!this.stopped) {
        this.io.guard();
        if (!this.pending) {
          if (this.queue.length === 0) {
            if (this.selectionDone) break;
            const page = await this.io.select(this.target.donation_id, this.cursor);
            this.io.guard();
            if (page.next_cursor !== null && page.next_cursor === this.cursor)
              throw new ApiError('invalid_response', 'Model selection did not advance.', 200);
            this.queue = page.items;
            this.counts.selected += page.items.length;
            this.cursor = page.next_cursor;
            this.selectionDone = this.cursor === null;
            this.io.progress();
            continue;
          }
          // Keep the selection intact if the browser cannot create a request ID.
          this.current = this.queue[0]!;
          this.pending = { item: this.current, key: operationKey() };
          this.queue.shift();
          polls = 0;
        }
        this.io.progress();
        try {
          if (!this.pending.revision) {
            const accepted = await this.io.start(this.pending.item, this.pending.key);
            this.io.guard();
            this.pending.revision = accepted.revision;
          }
          if (this.stopped) break;
          const evidence = await this.io.read(this.pending.item);
          this.io.guard();
          if (evidence.revision !== this.pending.revision) this.finish('superseded');
          else if (evidence.state === 'succeeded') this.finish('succeeded', evidence);
          else if (evidence.state === 'failed') this.finish('failed', evidence);
          else if (!this.stopped) {
            if (++polls >= 60)
              throw new ApiError(
                'discovery_pending',
                'This model check is still pending. Resume to check its result.',
                0,
              );
            await this.io.wait();
          }
        } catch (error) {
          // The read rechecks eligibility. Its rejection cannot tell us whether
          // the accepted operation reached the provider. Preserve the revision.
          // A stale account rejects the whole selection. The session notice
          // may not have unmounted this control before the next iteration.
          if (this.awaitingResult || isAccountChanged(error)) throw error;
          if (error instanceof ApiError && error.code === 'resource_locked')
            this.finish('ineligible');
          else if (error instanceof ApiError && error.status === 409) this.finish('conflict');
          else if (error instanceof ApiError && error.status === 400) this.finish('failed');
          else throw error;
        }
      }
      // A stop prevents further work, but the in-flight read may have settled
      // the last key. An unread selection page still needs a resume.
      if (this.selectionDone && !this.pending && this.queue.length === 0) this.phase = 'done';
    } catch (error) {
      this.error = error;
    } finally {
      if (this.phase !== 'done') this.phase = 'paused';
      this.running = false;
      this.io.progress();
    }
  }
}
