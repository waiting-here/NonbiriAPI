import { operationKey, responseOutcomeUnknown } from '@shared/operations/api';
import { ApiError } from '@shared/query/http';
import { step, terminal, type Cast, type Profile } from './rules';
import {
  controlInput,
  terminalPhase,
  type CastResult,
  type CheckpointInput,
  type ControlInput,
  type ProfileView,
} from './api';

export interface CastTransport {
  checkpoint(id: string, input: CheckpointInput, key: string): Promise<CastResult>;
  pause(id: string, input: ControlInput, key: string): Promise<CastResult>;
  read(id: string): Promise<CastResult>;
}
export type ControllerStatus =
  | 'readonly'
  | 'running'
  | 'saving'
  | 'paused'
  | 'partial'
  | 'unknown'
  | 'conflict'
  | 'terminal'
  | 'checking'
  | 'readFailed'
  | 'saveFailed';
export interface ControllerSnapshot {
  result: CastResult | null;
  status: ControllerStatus;
  error: unknown;
}
type Attempt =
  | { kind: 'checkpoint'; id: string; input: CheckpointInput; key: string }
  | { kind: 'pause'; id: string; input: ControlInput; key: string };

/** One controller retains at most 480 unconfirmed ticks and one exact request intent. */
export class LakeController {
  private confirmed: CastResult | null = null;
  private predicted: { profile: Profile; cast: Cast } | null = null;
  private inputs: boolean[] = [];
  private held = false;
  private running = false;
  private controlling = false;
  private pausing = false;
  private incomplete = false;
  private stopped = false;
  private attempt: Attempt | null = null;
  private inFlight: Promise<void> | null = null;
  private listeners = new Set<() => void>();
  private value: ControllerSnapshot = { result: null, status: 'readonly', error: null };
  constructor(
    private transport: CastTransport,
    private saved: (result: CastResult) => void = () => undefined,
  ) {}
  snapshot = () => this.value;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  projection = () => this.predicted;
  queuedTicks = () => this.inputs.length;
  private publish(status: ControllerStatus, error: unknown = null) {
    this.value = { result: this.confirmed, status, error };
    if (!this.stopped) this.listeners.forEach((fn) => fn());
  }
  activate() {
    this.stopped = false;
  }
  observe(profile: ProfileView) {
    if (
      this.stopped ||
      this.inFlight ||
      this.controlling ||
      this.attempt ||
      this.value.status === 'checking'
    )
      return;
    if (profile.cast) this.adopt({ profile, cast: profile.cast });
    else if (this.confirmed && this.value.status !== 'terminal') {
      // A conflicting resume can refresh the profile after another tab finished.
      this.confirmed = null;
      this.predicted = null;
      this.publish('readonly');
    }
  }
  adopt(result: CastResult, control = false) {
    if (this.stopped || this.inFlight) return;
    // A recovered receipt may still refer to an earlier, completed cast.
    const current = result.profile.cast;
    if (current && current.id !== result.cast.id) {
      result = { profile: result.profile, cast: current };
      control = false;
    }
    // A profile refresh for the same paused point must not turn a
    // discarded tail into a successful save.
    const previous = this.confirmed?.cast;
    this.incomplete =
      this.incomplete &&
      result.cast.paused &&
      previous?.id === result.cast.id &&
      previous.generation === result.cast.generation &&
      previous.ack_tick === result.cast.ack_tick;
    this.confirmed = structuredClone(result);
    this.inputs = [];
    this.attempt = null;
    this.held = false;
    this.pausing = false;
    this.controlling =
      control && !result.cast.readonly && !result.cast.paused && !terminalPhase(result.cast.phase);
    this.running = this.controlling;
    this.rebase();
    this.publish(
      terminalPhase(result.cast.phase)
        ? 'terminal'
        : this.running
          ? 'running'
          : result.cast.paused
            ? this.incomplete
              ? 'partial'
              : 'paused'
            : 'readonly',
    );
  }
  private rebase() {
    if (!this.confirmed) return;
    this.predicted = {
      profile: structuredClone(this.confirmed.profile.profile),
      cast: structuredClone(this.confirmed.cast.state),
    };
    if (!this.predicted.cast.paused)
      for (const held of this.inputs) {
        if (terminal(this.predicted.cast)) break;
        step(this.predicted.profile, this.predicted.cast, held);
      }
  }
  setHeld(held: boolean) {
    this.held = held && this.running && !this.pausing;
  }
  tick() {
    if (
      !this.running ||
      this.pausing ||
      !this.predicted ||
      terminal(this.predicted.cast) ||
      this.inputs.length >= 480
    )
      return;
    this.inputs.push(this.held);
    step(this.predicted.profile, this.predicted.cast, this.held);
    if (this.inputs.length >= 120 || terminal(this.predicted.cast))
      void this.flush().catch(() => undefined);
  }
  private nextAttempt(): Attempt | null {
    if (!this.confirmed || !this.inputs.length) return null;
    const cast = this.confirmed.cast,
      held = this.inputs.slice(0, 120);
    let previous = cast.state.held;
    const edges: CheckpointInput['edges'] = [];
    held.forEach((value, index) => {
      if (value !== previous) edges.push({ tick: cast.ack_tick + index + 1, held: value });
      previous = value;
    });
    return {
      kind: 'checkpoint',
      id: cast.id,
      key: operationKey(),
      input: {
        ...controlInput(cast),
        from_tick: cast.ack_tick + 1,
        to_tick: cast.ack_tick + held.length,
        initial_held: cast.state.held,
        edges,
      },
    };
  }
  private send(attempt: Attempt): Promise<void> {
    if (this.inFlight) return this.inFlight;
    this.attempt = attempt;
    this.publish('saving');
    const request = (async () => {
      try {
        const result =
          attempt.kind === 'checkpoint'
            ? await this.transport.checkpoint(attempt.id, attempt.input, attempt.key)
            : await this.transport.pause(attempt.id, attempt.input, attempt.key);
        if (result.cast.id !== attempt.id || result.cast.generation !== attempt.input.generation)
          throw new ApiError('conflict', 'Cast control changed.', 409);
        const oldTick = this.confirmed?.cast.ack_tick ?? 0;
        if (
          attempt.kind === 'checkpoint' &&
          (result.cast.ack_tick <
            (result.cast.paused || result.cast.readonly ? oldTick : attempt.input.from_tick) ||
            result.cast.ack_tick > attempt.input.to_tick)
        )
          throw new ApiError('invalid_response', 'Invalid confirmed segment.', 200);
        this.inputs.splice(0, result.cast.ack_tick - oldTick);
        // The server may stop at the last accepted tick, even on a
        // successful response. Include ticks queued during this request.
        this.incomplete = result.cast.paused && this.inputs.length > 0;
        this.confirmed = structuredClone(result);
        this.attempt = null;
        if (terminalPhase(result.cast.phase) || result.cast.paused || result.cast.readonly) {
          this.inputs = [];
          this.running = false;
          this.controlling = false;
          this.held = false;
        }
        this.rebase();
        if (!this.stopped) this.saved(result);
        this.publish(
          terminalPhase(result.cast.phase)
            ? 'terminal'
            : result.cast.paused
              ? this.incomplete
                ? 'partial'
                : 'paused'
              : this.running
                ? 'running'
                : 'readonly',
        );
      } catch (error) {
        this.running = false;
        this.held = false;
        if (responseOutcomeUnknown(error)) this.publish('unknown', error);
        else {
          this.attempt = null;
          this.inputs = [];
          this.rebase();
          this.controlling = false;
          this.publish(
            error instanceof ApiError && error.status === 409 ? 'conflict' : 'saveFailed',
            error,
          );
        }
        throw error;
      } finally {
        this.inFlight = null;
        // A terminal tick may have queued behind this request. Continue saving
        // without requiring another simulation tick after the local terminal.
        if (
          this.running &&
          !this.pausing &&
          !this.stopped &&
          this.predicted &&
          (this.inputs.length >= 120 || (this.inputs.length > 0 && terminal(this.predicted.cast)))
        )
          void this.flush().catch(() => undefined);
      }
    })();
    this.inFlight = request;
    return request;
  }
  async flush() {
    if (this.inFlight) return this.inFlight;
    if (this.attempt || (!this.running && !this.pausing)) return;
    const next = this.nextAttempt();
    if (next) await this.send(next);
  }
  async pause() {
    if (!this.controlling || this.pausing) return;
    this.held = false;
    this.pausing = true;
    try {
      if (this.inFlight) await this.inFlight;
      if (this.attempt) return;
      while (this.inputs.length && this.controlling) await this.flush();
      this.running = false;
      if (!this.confirmed || !this.controlling) return;
      await this.send({
        kind: 'pause',
        id: this.confirmed.cast.id,
        input: controlInput(this.confirmed.cast),
        key: operationKey(),
      });
    } finally {
      this.pausing = false;
    }
  }
  async retry() {
    if (!this.attempt || this.inFlight) return;
    const previous = this.attempt;
    await this.send(previous);
    // A recovered connection never silently restarts input from an old device.
    this.running = false;
    this.held = false;
    await this.pause();
  }
  async readCurrent() {
    // A read must never discard local input or an unconfirmed mutation.
    const previous = this.confirmed;
    if (
      !previous ||
      this.stopped ||
      this.controlling ||
      this.attempt ||
      this.inFlight ||
      this.value.status === 'checking'
    )
      return;
    this.publish('checking');
    let result: CastResult;
    try {
      result = await this.transport.read(previous.cast.id);
    } catch (error) {
      if (this.stopped || this.confirmed !== previous) return;
      this.publish('readFailed', error);
      throw error;
    }
    if (this.stopped || this.confirmed !== previous) return;
    this.adopt(result, false);
    this.saved(result);
  }
  dispose() {
    this.stopped = true;
    void this.pause().catch(() => undefined);
    this.listeners.clear();
  }
}
