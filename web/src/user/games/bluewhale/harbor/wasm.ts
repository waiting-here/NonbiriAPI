import { blueWhaleRules } from '@shared/games/bluewhale';

export interface HarborWasm {
  rules(): number;
  memory: WebAssembly.Memory;
  _initialize(): void;
  start(mode: number, seed: number, w: number, h: number, challenge: number): number;
  build(index: number): number;
  intermission(index: number): number;
  dive(): number;
  restoreBuffer(size: number): number;
  restore(): number;
  move(x: number, y: number): number;
  dash(x: number, y: number): number;
  pick(index: number): number;
  resize(w: number, h: number): void;
  render(): number;
  frameSize(): number;
}
let ready: Promise<HarborWasm> | undefined;
// The Go reactor uses WASI clocks and entropy for runtime bookkeeping. Game
// randomness is initialized exclusively from the server's session seed.
async function instantiate(): Promise<HarborWasm> {
  const memory = () => new DataView(api.memory.buffer);
  const ok = () => 0;
  const unavailable = () => 8;
  const empty = (count: number, bytes: number) => {
    const m = memory();
    m.setUint32(count, 0, true);
    m.setUint32(bytes, 0, true);
    return 0;
  };
  const wasi = {
    args_get: ok,
    args_sizes_get: empty,
    environ_get: ok,
    environ_sizes_get: empty,
    sched_yield: ok,
    clock_time_get: (id: number, _precision: bigint, out: number) => {
      const ns =
        id === 0 ? BigInt(Date.now()) * 1000000n : BigInt(Math.floor(performance.now() * 1e6));
      memory().setBigUint64(out, ns, true);
      return 0;
    },
    random_get: (ptr: number, size: number) => {
      const data = new Uint8Array(api.memory.buffer, ptr, size);
      for (let i = 0; i < size; i += 65536) crypto.getRandomValues(data.subarray(i, i + 65536));
      return 0;
    },
    fd_write: (fd: number, vectors: number, count: number, written: number) => {
      if (fd !== 1 && fd !== 2) return 8;
      const m = memory();
      let bytes = 0;
      for (let i = 0; i < count; i++) bytes += m.getUint32(vectors + i * 8 + 4, true);
      m.setUint32(written, bytes, true);
      return 0;
    },
    fd_fdstat_get: (fd: number, out: number) => {
      if (fd > 2) return 8;
      new Uint8Array(api.memory.buffer, out, 24).fill(0);
      memory().setUint8(out, 2);
      return 0;
    },
    fd_fdstat_set_flags: unavailable,
    fd_close: unavailable,
    fd_read: unavailable,
    fd_prestat_get: unavailable,
    fd_prestat_dir_name: unavailable,
    poll_oneoff: () => 52,
    proc_exit: (status: number) => {
      throw new Error('游戏引擎已退出（' + status + '）');
    },
  };
  const response = await fetch('/assets/bluewhale/rules.wasm?rules=' + blueWhaleRules, {
    cache: 'no-cache',
  });
  if (!response.ok) throw new Error('游戏引擎加载失败');
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {
    wasi_snapshot_preview1: wasi,
  });
  const api = instance.exports as unknown as HarborWasm;
  api._initialize();
  // A tab can survive a deployment. Check the actual module before charging
  // for a voyage or reading a single frame using a different layout.
  if (api.rules?.() !== blueWhaleRules) {
    const error = new Error('航行规则已更新，请刷新页面后再试。');
    error.name = 'GameRulesChanged';
    throw error;
  }
  return api;
}
let current: HarborWasm | undefined;
export async function loadReplay(): Promise<void> {
  ready ??= instantiate().catch((error) => {
    ready = undefined;
    throw error;
  });
  current = await ready;
}
export function gameWasm(): HarborWasm {
  if (!current) throw new Error('游戏引擎尚未就绪');
  return current;
}
