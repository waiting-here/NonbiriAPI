import { afterEach, describe, expect, it, vi } from 'vitest';
import { HarborAudio, defaultVolume } from './audio';
import { HarborMusic } from './music';

function createMockContext() {
  const makeGain = () => ({
    context: null as unknown as AudioContext,
    gain: {
      value: 1,
      cancelScheduledValues: vi.fn(),
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
  });
  const ctx = {
    currentTime: 5,
    state: 'running' as AudioContextState,
    destination: {},
    onstatechange: null as (() => void) | null,
    createGain: vi.fn(() => {
      const node = makeGain();
      node.context = ctx as unknown as AudioContext;
      return node;
    }),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createBufferSource: vi.fn(() => ({
      buffer: null,
      loop: false,
      loopEnd: 0,
      onended: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    })),
    decodeAudioData: vi.fn(async () => ({ duration: 96 }) as AudioBuffer),
    resume: vi.fn(async () => {
      ctx.state = 'running';
    }),
    suspend: vi.fn(async () => {
      ctx.state = 'suspended';
    }),
    close: vi.fn(async () => {
      ctx.state = 'closed';
    }),
  };
  return ctx;
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Bluewhale soundtrack', () => {
  it('loads only the requested finale and keeps it on the voyage beat across a loop', async () => {
    const ctx = createMockContext();
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      requests.push(new URL(url).pathname.split('/').pop()!);
      return new Response(new ArrayBuffer(16));
    });
    const music = new HarborMusic(
      ctx as unknown as AudioContext,
      ctx.createGain() as unknown as GainNode,
    );
    music.select('lobby', true);
    await flush();
    ctx.currentTime = 8;
    music.select('battle', true);
    await flush();
    ctx.currentTime = 90;
    music.select('accelerated', true);
    await flush();
    expect(requests).toEqual(['harbor-lobby.mp3', 'harbor-battle.mp3', 'harbor-accelerated.mp3']);

    // The mock loop starts at 5.025 s and lasts 96 s.
    ctx.currentTime = 100.9;
    music.select('win', true);
    await flush();
    const win = ctx.createBufferSource.mock.results[3].value;
    expect(win.loop).toBe(true);
    expect(win.start).toHaveBeenCalledWith(101.025, 0);
    ctx.currentTime = 102.2;
    music.select('battle', true);
    await flush();
    expect(win.stop).toHaveBeenCalledWith(103.025);
    ctx.currentTime = 110.3;
    music.select('draw', true);
    await flush();
    expect(ctx.createBufferSource.mock.results[5].value.start).toHaveBeenCalledWith(110.525, 9.5);
    expect(requests.slice(3)).toEqual(['harbor-win.mp3', 'harbor-draw.mp3']);
    music.dispose();
  });

  it.each([
    ['win', 'battle'],
    ['draw', 'lobby'],
  ] as const)('ignores a late %s download after returning to %s', async (ending, next) => {
    const ctx = createMockContext();
    let finish!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const fetchMock = vi.fn(async (url: string) =>
      url.includes(ending) ? delayed : new Response(new ArrayBuffer(16)),
    );
    vi.stubGlobal('fetch', fetchMock);
    const music = new HarborMusic(
      ctx as unknown as AudioContext,
      ctx.createGain() as unknown as GainNode,
    );
    music.select(ending, false);
    expect(fetchMock).not.toHaveBeenCalled();
    music.select(ending, true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    music.select(next, true);
    await flush();
    expect(ctx.createBufferSource).toHaveBeenCalledTimes(1);
    finish(new Response(new ArrayBuffer(16)));
    await flush();
    expect(ctx.createBufferSource).toHaveBeenCalledTimes(1);
    music.dispose();
  });
});

describe('Bluewhale music negative cache and weak-network prefetch', () => {
  it('caches failed track fetches across gestures and retries only on online or sound re-enable', async () => {
    const ctx = createMockContext();
    let shouldFail = true;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      if (shouldFail) return new Response('missing', { status: 503 });
      return new Response(new ArrayBuffer(16), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal(
      'AudioContext',
      vi.fn(function () {
        return ctx;
      }),
    );

    const audio = new HarborAudio();
    audio.present('lobby', false, true, {
      musicVolume: defaultVolume,
      effectsVolume: defaultVolume,
    });
    audio.unlock(true);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Repeated input gestures must not re-download a negatively cached track.
    audio.unlock(true);
    audio.unlock(true);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Reconnecting clears the negative cache and retries once.
    shouldFail = false;
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Test manual re-enable clearing negative cache on another track.
    shouldFail = true;
    audio.present('battle', false, true, {
      musicVolume: defaultVolume,
      effectsVolume: defaultVolume,
    });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    audio.unlock(true);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    shouldFail = false;
    audio.present('battle', false, false, {
      musicVolume: defaultVolume,
      effectsVolume: defaultVolume,
    });
    audio.present('battle', false, true, {
      musicVolume: defaultVolume,
      effectsVolume: defaultVolume,
    });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(String(fetchMock.mock.calls[3][0])).toContain('battle');
    expect(String(fetchMock.mock.calls[4][0])).toContain('accelerated');
    audio.dispose();
  });

  it('skips prefetching accelerated boss music under saveData or 2g', async () => {
    const ctx = createMockContext();
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(new ArrayBuffer(16), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { saveData: true, effectiveType: '2g' },
    });

    const music = new HarborMusic(
      ctx as unknown as AudioContext,
      ctx.createGain() as unknown as GainNode,
    );
    music.select('battle', true);
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('battle');
    music.dispose();
    delete (navigator as { connection?: unknown }).connection;
  });
});
