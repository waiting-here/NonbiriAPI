import { afterEach, describe, expect, it, vi } from 'vitest';
import { HarborAudio, defaultVolume } from './audio';
import { LikesMusic } from './music';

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

    const music = new LikesMusic(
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
