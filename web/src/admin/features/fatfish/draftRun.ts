import { Engine } from '@shared/fatfish/engine/engine';
import type { EngineState, InputTuple, Level, Point } from '@shared/fatfish/engine/types';
import { validateInputs } from '@shared/fatfish/engine/protocol';

type Action =
  | Extract<InputTuple, [number, number, 'place', number, number, number]>
  | [number, number, 'return', number];

// Only the draft editor imports this class. There is no session, transport,
// stored log or verification receipt. Each step uses the normal level rules.
export class DraftRun {
  private readonly seed: Uint8Array;
  private readonly engine: Engine;
  private readonly queue = new Map<number, Action>();
  readonly trails = new Map<number, Point[]>();

  constructor(level: Level, seed: Uint8Array = crypto.getRandomValues(new Uint8Array(32))) {
    this.seed = seed.slice();
    this.engine = new Engine(level, this.seed);
    this.recordTrail(this.engine.state());
  }

  get level() {
    return this.engine.level;
  }
  get tick() {
    return this.engine.tick;
  }
  get canPlay() {
    return !this.engine.terminal;
  }
  result() {
    return this.engine.terminal ? this.engine.result() : null;
  }
  restart(changePattern = false) {
    return new DraftRun(this.level, changePattern ? undefined : this.seed);
  }

  place(id: number, x: number, y: number) {
    this.enqueue([this.tick, 0, 'place', id, x || 0, y || 0]);
  }
  returnTool(id: number) {
    this.enqueue([this.tick, 0, 'return', id]);
  }

  private enqueue(move: Action) {
    if (!this.canPlay) return;
    validateInputs([move], this.level);
    this.queue.set(move[3], move);
  }

  private recordTrail(state: EngineState) {
    for (const fish of state.fish) {
      const line = this.trails.get(fish.id) ?? [];
      const last = line.at(-1);
      if (!last || last.x !== fish.x || last.y !== fish.y) {
        line.push({ x: fish.x, y: fish.y });
        if (line.length > 61) line.shift();
      }
      this.trails.set(fish.id, line);
    }
  }

  // Paused edits show immediately. The engine consumes up to two tool
  // operations per tick, including when stepping one frame at a time.
  state() {
    const frame = this.engine.state();
    for (const tool of frame.tools) {
      const input = this.queue.get(tool.id);
      if (!input) continue;
      tool.placed = input[2] === 'place';
      if (input[2] === 'place') {
        tool.x = input[4];
        tool.y = input[5];
      }
    }
    return frame;
  }

  advance(steps: number) {
    for (let i = 0; i < steps && this.canPlay; i++) {
      const inputs: InputTuple[] = [];
      for (const [id, action] of this.queue) {
        action[0] = this.tick;
        action[1] = inputs.length;
        inputs.push(action);
        this.queue.delete(id);
        if (inputs.length === 2) break;
      }
      this.engine.step(inputs);
      if (!this.canPlay) this.queue.clear();
      if (this.tick % 3 === 0 || !this.canPlay) this.recordTrail(this.engine.state());
    }
    return this.state();
  }
}
