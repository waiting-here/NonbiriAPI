import { cardIds, cargoIds, enemies, type EnemyId, type Mode } from './content';
import type { Point } from './camera';
import { Run, type Choice, type Foe, type Shot, type Cargo, type Drop } from './run';
import { gameWasm, type HarborWasm } from './wasm';
export { loadReplay } from './wasm';

const decoder = new TextDecoder();
const enemyKinds = (Object.keys(enemies) as EnemyId[]).sort();
const zeroRanks = Object.fromEntries(cardIds.map((k) => [k, 0]));
const dimension = (n: number) => Math.max(1, Math.min(8192, Math.round(n)));
const axis = (n: number) => Math.round(Math.max(-1, Math.min(1, n)) * 127);
function encode(bytes: number[]) {
  let blob = '';
  for (let i = 0; i < bytes.length; i += 8192)
    blob += String.fromCharCode(...bytes.slice(i, i + 8192));
  return btoa(blob);
}
export interface ReplayBody {
  width: number;
  height: number;
  commands: string;
  retired: boolean;
}
let generation = 0;
export class RecordedRun {
  readonly run = new Run();
  private readonly generation = ++generation;
  private readonly api: HarborWasm;
  private readonly width: number;
  private readonly height: number;
  private viewWidth: number;
  private viewHeight: number;
  private bytes: number[] = [];
  private ticks = 0;
  private lastResizeTick = -6;
  private pendingView?: { w: number; h: number };
  private span = 0;
  private x = 0;
  private y = 0;
  constructor(mode: Mode, seed: number, width: number, height: number) {
    this.api = gameWasm();
    this.width = this.viewWidth = dimension(width);
    this.height = this.viewHeight = dimension(height);
    this.api.start(mode === 'express' ? 1 : 0, seed, this.width, this.height);
    this.present();
  }
  static async restore(
    mode: Mode,
    seed: number,
    body: ReplayBody,
    signal?: AbortSignal,
  ): Promise<RecordedRun> {
    const invalid = () => new Error('航程记录无法恢复');
    if (
      body.retired ||
      !Number.isInteger(body.width) ||
      !Number.isInteger(body.height) ||
      dimension(body.width) !== body.width ||
      dimension(body.height) !== body.height ||
      typeof body.commands !== 'string' ||
      body.commands.length > 2 * 1024 * 1024
    )
      throw invalid();
    signal?.throwIfAborted();
    const raw = atob(body.commands),
      bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    const saved = new RecordedRun(mode, seed, body.width, body.height);
    const api = saved.api;
    let offset = 0,
      ticks = 0,
      deadline = performance.now() + 8;
    const next = () => {
      if (offset >= bytes.length) throw invalid();
      return bytes[offset++];
    };
    const word = () => next() + (next() << 8);
    const signed = () => {
      const b = next();
      if (b === 128) throw invalid();
      return b > 127 ? b - 256 : b;
    };
    const yieldFrame = async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      if (generation !== saved.generation) throw new DOMException('航程已切换', 'AbortError');
      deadline = performance.now() + 8;
    };
    while (offset < bytes.length) {
      const op = next();
      if (op === 0) {
        const span = word(),
          x = signed(),
          y = signed();
        if (!span || ticks + span > 216000) throw invalid();
        ticks += span;
        for (let i = 0; i < span; i++) {
          if (!api.move(x, y)) throw invalid();
          if ((i & 63) === 0 && performance.now() >= deadline) await yieldFrame();
        }
      } else if (op === 1) {
        if (!api.dash(signed(), signed())) throw invalid();
      } else if (op === 2) {
        const choice = next();
        if (choice >= 3 || !api.pick(choice)) throw invalid();
      } else if (op === 3) {
        const w = word(),
          h = word();
        if (dimension(w) !== w || dimension(h) !== h || ticks - saved.lastResizeTick < 6)
          throw invalid();
        api.resize(w, h);
        saved.viewWidth = w;
        saved.viewHeight = h;
        saved.lastResizeTick = ticks;
      } else throw invalid();
      if (performance.now() >= deadline) await yieldFrame();
    }
    saved.bytes = Array.from(bytes);
    saved.ticks = ticks;
    saved.present();
    return saved;
  }
  private flush() {
    if (this.span > 0) {
      this.bytes.push(0, this.span & 255, this.span >>> 8, this.x & 255, this.y & 255);
      this.span = 0;
    }
  }
  step(input: Point) {
    if (this.run.phase !== 'play') return;
    if (this.pendingView && this.ticks - this.lastResizeTick >= 6) {
      const { w, h } = this.pendingView;
      this.flush();
      this.bytes.push(3, w & 255, w >>> 8, h & 255, h >>> 8);
      this.api.resize(w, h);
      this.viewWidth = w;
      this.viewHeight = h;
      this.lastResizeTick = this.ticks;
      this.pendingView = undefined;
    }
    this.ticks++;
    const x = axis(input.x),
      y = axis(input.y);
    if (x !== this.x || y !== this.y || this.span === 65535) this.flush();
    this.x = x;
    this.y = y;
    this.span++;
    this.api.move(x, y);
    this.present();
  }
  resize(width: number, height: number) {
    const w = dimension(width),
      h = dimension(height); // Only the latest size matters to the next physics step. Ten updates per
    // active second retain window dragging and bound a full hour of input.
    this.pendingView = w === this.viewWidth && h === this.viewHeight ? undefined : { w, h };
  }
  dash(input: Point) {
    const x = axis(input.x),
      y = axis(input.y);
    if (!this.api.dash(x, y)) return false;
    this.flush();
    this.bytes.push(1, x & 255, y & 255);
    this.present();
    return true;
  }
  pick(id: Choice) {
    const i = this.run.choices.indexOf(id);
    if (i < 0 || !this.api.pick(i)) return;
    this.flush();
    this.bytes.push(2, i);
    this.present();
  }
  body(retired = false): ReplayBody {
    const bytes =
      this.span > 0
        ? [...this.bytes, 0, this.span & 255, this.span >>> 8, this.x & 255, this.y & 255]
        : this.bytes;
    return { width: this.width, height: this.height, commands: encode(bytes), retired };
  }
  private present() {
    const api = this.api;
    const ptr = api.render();
    const view = new DataView(api.memory.buffer, ptr, api.frameSize());
    const size = view.getUint32(0, true);
    const header = JSON.parse(decoder.decode(new Uint8Array(view.buffer, ptr + 4, size))) as Omit<
      Run,
      'sounds'
    > & { sounds: Parameters<Run['sounds']['add']>[0][] | null };
    const { player, ranks, sounds, choices, effects, hazards, ...hud } = header;
    const r = this.run;
    Object.assign(r, hud);
    Object.assign(r.player, player);
    Object.assign(r.ranks, zeroRanks, ranks);
    for (const sound of sounds ?? []) r.sounds.add(sound);
    r.choices = choices ?? [];
    r.effects = effects ?? [];
    r.hazards = hazards ?? [];
    r.showLocalMessage();
    let offset = 4 + size;
    function value() {
      const n = view.getFloat32(offset, true);
      offset += 4;
      return n;
    }
    // Reuse entity objects so the renderer can sample the previous fixed step.
    function group<T extends { id: number }>(
      old: T[],
      make: (id: number) => T,
      update: (v: T) => void,
    ) {
      const count = view.getUint32(offset, true);
      offset += 4;
      const byId = new Map(old.map((v) => [v.id, v]));
      const next: T[] = [];
      for (let i = 0; i < count; i++) {
        const id = value();
        const item = byId.get(id) ?? make(id);
        update(item);
        next.push(item);
      }
      return next;
    }
    r.foes = group(
      r.foes,
      (id) => ({ id, tuning: { tier: 1 } }) as Foe,
      (f) => {
        f.kind = enemyKinds[value()];
        f.x = value();
        f.y = value();
        f.hp = value();
        f.maxHp = value();
        f.age = value();
        f.seed = value();
        f.flash = value();
        f.next = value();
        f.tuning.tier = value();
      },
    );
    r.shots = group(
      r.shots,
      (id) => ({ id }) as Shot,
      (s) => {
        s.x = value();
        s.y = value();
        s.vx = value();
        s.vy = value();
        s.whale = !!value();
      },
    );
    r.drops = group(
      r.drops,
      (id) => ({ id }) as Drop,
      (d) => {
        d.x = value();
        d.y = value();
        d.value = value();
      },
    );
    r.cargo = group(
      r.cargo,
      (id) => ({ id }) as Cargo,
      (c) => {
        c.x = value();
        c.y = value();
        c.kind = cargoIds[value()];
      },
    );
  }
}
