import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import golden from './engine/golden.json';
import motionV2Golden from './engine/motion_v2_golden.json';
import motionV4Golden from './engine/motion_v4_golden.json';
import motionV3Golden from './engine/motion_v3_golden.json';
import { seedCommit, seedCommitForVersion } from './engine/canonical';
import { decodeHex } from './engine/sha256';
import type { Level } from './engine/types';
import type { FatFishChallenge, FatFishChallengeTransport } from './api';
import { createFatFishSessionController, targetTick, targetTickWithWall } from './session';

const saved = new Map<string, unknown>();
const capabilities = new Map<string, string>();
const readOnly = new Set<string>();
let keyCount = 0;
let blockedWrite: Promise<void> | null = null;
let blockedOpen: Promise<void> | null = null;
let failWrite = false;
let closedDatabases = 0;
let writesWithoutLock = 0;
vi.mock('./storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./storage')>()),
  requireLocalPlaySupport: () => undefined,
  openFishDatabase: async () => {
    if (blockedOpen) await blockedOpen;
    return {
      close: () => {
        closedDatabases++;
      },
    };
  },
  pruneExpiredFishSessions: async () => undefined,
  freshKey: () => `key_${String(++keyCount).padStart(25, '0')}`,
  pendingCapability: () => ({
    capability: 'ab'.repeat(32),
    key: 'pending_key_12345678901234567890',
  }),
  clearPendingCapability: () => undefined,
  isReadOnlyChallenge: (id: string) => readOnly.has(id),
  markReadOnlyChallenge: (id: string) => {
    readOnly.add(id);
  },
  clearReadOnlyChallenge: (id: string) => {
    readOnly.delete(id);
  },
  capabilityHash: () => 'cd'.repeat(32),
  bindCapability: (id: string, capability: string) => {
    capabilities.set(id, capability);
  },
  readCapability: (id: string) => {
    const value = capabilities.get(id);
    if (!value) throw new Error('missing capability');
    return value;
  },
  clearLocalCapability: (id: string) => {
    capabilities.delete(id);
  },
  writeFishSession: async (_db: unknown, record: { id: string }) => {
    if (blockedWrite) await blockedWrite;
    if (failWrite) throw new Error('IDB write failed');
    if (!locks.has(`nonbiri-fatfish:${record.id}`)) writesWithoutLock++;
    saved.set(record.id, structuredClone(record));
  },
  readFishSession: async (_db: unknown, id: string) => {
    const value = saved.get(id);
    if (!value) throw new Error('missing input log');
    return structuredClone(value);
  },
  deleteFishSession: async (_db: unknown, id: string) => {
    saved.delete(id);
  },
}));

const case0 = golden.cases[0];
const id = 'ffc_test';
const seed = case0.seed;
const hash = case0.result.content_hash;
const base: FatFishChallenge = {
  id,
  state: 'prepared',
  period_id: 'ffp_test',
  node_id: 'ffn_test',
  version_id: 'ffv_test',
  node_revision: '1',
  content_hash: hash,
  engine_version: 1,
  scoring_version: 1,
  seed_commit: seedCommit(id, 'ffp_test', 'ffn_test', hash, decodeHex(seed)),
  prepared_at_ms: 1000,
  prepare_until_ms: 61000,
  start_at_ms: null,
  end_at_ms: null,
  submit_until_ms: null,
  server_now_ms: 1000,
  ticket_price: '2',
};
const active: FatFishChallenge = {
  ...base,
  state: 'active',
  seed,
  level: case0.level as unknown as Level,
  start_at_ms: 1000,
  end_at_ms: 11000,
  submit_until_ms: 1811000,
};
const v2Case = motionV2Golden.cases.find((fixture) => fixture.name === 'minimum-and-capacity-v2')!;
const v2Base: FatFishChallenge = {
  ...base,
  engine_version: 2,
  content_hash: v2Case.result.content_hash,
  seed_commit: seedCommitForVersion(
    id,
    'ffp_test',
    'ffn_test',
    v2Case.result.content_hash,
    2,
    1,
    decodeHex(v2Case.seed),
  ),
};
const v2Active: FatFishChallenge = {
  ...active,
  ...v2Base,
  state: 'active',
  seed: v2Case.seed,
  level: v2Case.level as unknown as Level,
  start_at_ms: 1000,
  end_at_ms: 11000,
  submit_until_ms: 1811000,
};
const v3Case = motionV3Golden.find((fixture) => fixture.name === 'minimum-and-capacity-v3')!;
const v3Base: FatFishChallenge = {
  ...base,
  engine_version: 3,
  content_hash: v3Case.result.content_hash,
  seed_commit: seedCommitForVersion(
    id,
    'ffp_test',
    'ffn_test',
    v3Case.result.content_hash,
    3,
    1,
    decodeHex(v3Case.seed),
  ),
};
const v3Active: FatFishChallenge = {
  ...active,
  ...v3Base,
  state: 'active',
  seed: v3Case.seed,
  level: v3Case.level as unknown as Level,
  start_at_ms: 1000,
  end_at_ms: 11000,
  submit_until_ms: 1811000,
};
const v4Case = motionV4Golden.find((fixture) => fixture.name === 'minimum-and-capacity')!;
const v4Base: FatFishChallenge = {
  ...base,
  engine_version: 4,
  content_hash: v4Case.result.content_hash,
  seed_commit: seedCommitForVersion(
    id,
    'ffp_test',
    'ffn_test',
    v4Case.result.content_hash,
    4,
    1,
    decodeHex(v4Case.seed),
  ),
};
const v4Active: FatFishChallenge = {
  ...active,
  ...v4Base,
  state: 'active',
  seed: v4Case.seed,
  level: v4Case.level as unknown as Level,
  start_at_ms: 1000,
  end_at_ms: 11000,
  submit_until_ms: 1811000,
};
const locks = new Set<string>();
class Channel {
  onmessage: ((event: MessageEvent) => void) | null = null;
  postMessage(): void {
    /* The lock is the same-tab authority in these tests. */
  }
  close(): void {
    /* noop */
  }
}
beforeEach(() => {
  saved.clear();
  capabilities.clear();
  readOnly.clear();
  locks.clear();
  keyCount = 0;
  blockedWrite = null;
  failWrite = false;
  blockedOpen = null;
  closedDatabases = 0;
  writesWithoutLock = 0;
  vi.stubGlobal('BroadcastChannel', Channel);
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (
        name: string,
        _options: unknown,
        callback: (lock: { name: string } | null) => Promise<void>,
      ) => {
        if (locks.has(name)) return Promise.resolve(callback(null));
        locks.add(name);
        return Promise.resolve(callback({ name })).finally(() => locks.delete(name));
      },
    },
  });
  vi.spyOn(performance, 'now').mockReturnValue(0);
});
afterEach(() => vi.restoreAllMocks());

describe('fat fish tab session', () => {
  it.each(['response', 'error'])(
    'starts during a slow poll and ignores its stale %s',
    async (outcome) => {
      let finishRead!: () => void;
      const read = vi.fn(
        () =>
          new Promise<FatFishChallenge>((resolve, reject) => {
            finishRead = () =>
              outcome === 'response' ? resolve(base) : reject(new Error('connection lost'));
          }),
      );
      const start = vi.fn(async () => active);
      const session = createFatFishSessionController({
        prepareScope: 'user:ffp_test:ffn_test:1',
        prepare: async () => base,
        start,
        read,
        submit: async () => active,
      });
      await session.prepare();
      const polling = session.poll();
      await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
      const starting = session.start();
      try {
        await vi.waitFor(() => expect(start).toHaveBeenCalledOnce(), { timeout: 300 });
        await starting;
        finishRead();
        expect((await polling)?.state).toBe('active');
        expect(session.snapshot().challenge?.state).toBe('active');
      } finally {
        finishRead();
        await Promise.allSettled([starting, polling]);
        session.dispose();
      }
    },
  );

  it('anchors ticks to server time and monotonic elapsed, including the exact start boundary', () => {
    expect(targetTick(4000, 1000, 10, 3009, 10)).toBe(0);
    expect(targetTick(4000, 1000, 10, 3010, 10)).toBe(0);
    expect(targetTick(4000, 1000, 10, 3027, 10)).toBe(1);
    expect(targetTick(4000, 1000, 10, 300000, 10)).toBe(600);
    expect(targetTickWithWall(4000, 1000, 10, 10, 10000, 14000, 0, 10000, 10)).toBe(60);
    expect(targetTickWithWall(4000, 1000, 10, 10, 10000, 9000, 2000, 10000, 10)).toBe(120);
  });
  it('catches up a sleeping tab by wall time and never rewinds after a backward wall change', async () => {
    const fixture = golden.cases[11];
    const date = vi.spyOn(Date, 'now').mockReturnValue(10000);
    const prepared: FatFishChallenge = {
      ...base,
      content_hash: fixture.result.content_hash,
      seed_commit: seedCommit(
        id,
        'ffp_test',
        'ffn_test',
        fixture.result.content_hash,
        decodeHex(fixture.seed),
      ),
    };
    const playing: FatFishChallenge = {
      ...prepared,
      state: 'active',
      seed: fixture.seed,
      level: fixture.level as unknown as Level,
      start_at_ms: 1000,
      end_at_ms: 11000,
      submit_until_ms: 1811000,
    };
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => prepared,
      start: async () => playing,
      read: async () => playing,
      submit: async () => ({ ...playing, state: 'verifying' }),
    };
    const session = createFatFishSessionController(transport);
    try {
      await session.prepare();
      await session.start();
      date.mockReturnValue(12000);
      session.advance(128);
      expect(session.snapshot().state?.tick).toBe(120);
      date.mockReturnValue(9000);
      session.advance(128);
      expect(session.snapshot().state?.tick).toBe(120);
      await session.flush();
      expect((saved.get(id) as { anchor_elapsed_ms: number }).anchor_elapsed_ms).toBe(2000);
    } finally {
      session.dispose();
      date.mockRestore();
    }
  });
  it('keeps a copied live tab read-only and does not hand it control after the owner leaves', async () => {
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => base,
      start: async () => active,
      read: async () => active,
      submit: async () => ({ ...active, state: 'verifying' }),
    };
    const original = createFatFishSessionController(transport);
    await original.prepare();
    const copy = createFatFishSessionController(transport);
    await expect(copy.recover(id)).rejects.toThrow(/another tab/i);
    original.dispose();
    await Promise.resolve();
    expect(copy.snapshot().canPlay).toBe(false);
    await expect(copy.start()).rejects.toThrow(/cannot control/i);
    copy.dispose();
    const reloadedCopy = createFatFishSessionController(transport);
    await expect(reloadedCopy.recover(id)).rejects.toThrow(/another tab/i);
    expect(reloadedCopy.snapshot().canPlay).toBe(false);
    reloadedCopy.dispose();
  });
  it('releases a Web Lock granted only after the waiting controller was disposed', async () => {
    let grant: (() => void) | null = null;
    let released = false;
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: (
          name: string,
          _options: unknown,
          callback: (lock: { name: string }) => Promise<void>,
        ) =>
          new Promise<void>((resolve, reject) => {
            grant = () => {
              void callback({ name }).then(() => {
                released = true;
                resolve();
              }, reject);
            };
          }),
      },
    });
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => base,
      start: async () => active,
      read: async () => active,
      submit: async () => ({ ...active, state: 'verifying' }),
    };
    const session = createFatFishSessionController(transport);
    const preparing = session.prepare();
    await vi.waitFor(() => expect(grant).not.toBeNull());
    session.dispose();
    (grant as (() => void) | null)?.();
    await expect(preparing).rejects.toThrow(/another tab/i);
    await vi.waitFor(() => expect(released).toBe(true));
    expect(saved.has(id)).toBe(false);
  });
  it('closes a database opened after unmount before retaining its handle', async () => {
    let releaseOpen: () => void = () => undefined;
    blockedOpen = new Promise<void>((resolve) => {
      releaseOpen = resolve;
    });
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => base,
      start: async () => active,
      read: async () => active,
      submit: async () => ({ ...active, state: 'verifying' }),
    };
    const session = createFatFishSessionController(transport);
    const preparing = session.prepare();
    await Promise.resolve();
    session.dispose();
    releaseOpen();
    await expect(preparing).rejects.toThrow(/closed/i);
    expect(closedDatabases).toBe(1);
    expect(saved.has(id)).toBe(false);
  });
  it('holds the Web Lock through an initial prepared record write interrupted by disposal', async () => {
    let releaseWrite: () => void = () => undefined;
    blockedWrite = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => base,
      start: async () => active,
      read: async () => active,
      submit: async () => ({ ...active, state: 'verifying' }),
    };
    const session = createFatFishSessionController(transport);
    const preparing = session.prepare();
    await vi.waitFor(() => expect(locks.size).toBe(1));
    session.dispose();
    expect(locks.size).toBe(1);
    releaseWrite();
    await expect(preparing).rejects.toThrow(/closed/i);
    await vi.waitFor(() => expect(locks.size).toBe(0));
    expect(writesWithoutLock).toBe(0);
  });
  it('stops multi-chunk catch-up when disposed between batches', async () => {
    const fixture = golden.cases[11];
    const prepared: FatFishChallenge = {
      ...base,
      content_hash: fixture.result.content_hash,
      seed_commit: seedCommit(
        id,
        'ffp_test',
        'ffn_test',
        fixture.result.content_hash,
        decodeHex(fixture.seed),
      ),
    };
    const playing: FatFishChallenge = {
      ...prepared,
      state: 'active',
      seed: fixture.seed,
      level: fixture.level as unknown as Level,
      start_at_ms: 1000,
      end_at_ms: 11000,
      submit_until_ms: 1811000,
      server_now_ms: 4000,
    };
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => prepared,
      start: async () => playing,
      read: async () => playing,
      submit: async () => ({ ...playing, state: 'verifying' }),
    };
    const session = createFatFishSessionController(transport);
    await session.prepare();
    let disposedAtBatch = false;
    session.subscribe(() => {
      if (session.snapshot().state?.tick === 128 && !disposedAtBatch) {
        disposedAtBatch = true;
        session.dispose();
      }
    });
    await expect(session.start()).rejects.toThrow(/closed/i);
    expect(disposedAtBatch).toBe(true);
  });
  it.each([
    [1, base, active, case0],
    [2, v2Base, v2Active, v2Case],
    [3, v3Base, v3Active, v3Case],
    [4, v4Base, v4Active, v4Case],
  ] as const)(
    'recovers v%i and retains one submit key and payload after a lost response',
    async (version, prepared, playing, fixture) => {
      const attempts: { key: string; payload: unknown }[] = [];
      let read = playing;
      const transport: FatFishChallengeTransport = {
        prepareScope: 'user:ffp_test:ffn_test:1',
        prepare: async () => prepared,
        start: async () => playing,
        read: async () => read,
        submit: async (_id, payload, key) => {
          attempts.push({ key, payload: structuredClone(payload) });
          if (attempts.length === 1) throw new Error('network failed');
          read = { ...playing, state: 'verifying' };
          return read;
        },
      };
      const first = createFatFishSessionController(transport);
      await first.prepare();
      await first.start();
      first.dispose();
      await vi.waitFor(() => expect(locks.size).toBe(0));
      const restored = createFatFishSessionController(transport);
      await restored.recover(id);
      expect(restored.snapshot().state?.tick).toBe(0);
      vi.spyOn(performance, 'now').mockReturnValue(200);
      restored.advance(64);
      expect(restored.snapshot().provisional).toMatchObject({
        engine_version: version,
        scoring_version: 1,
        content_hash: fixture.result.content_hash,
        final_state_hash: fixture.result.final_state_hash,
      });
      expect(restored.snapshot().challenge?.level?.engine_version).toBe(version);
      await expect(restored.submit()).rejects.toThrow(/network failed/);
      expect(saved.has(id)).toBe(true);
      await restored.submit();
      expect(attempts).toHaveLength(2);
      expect(attempts[0]).toEqual(attempts[1]);
      expect(restored.snapshot().phase).toBe('verifying');
      read = { ...playing, state: 'settled_pass' };
      await restored.poll();
      expect(saved.has(id)).toBe(false);
      expect(capabilities.has(id)).toBe(false);
      restored.dispose();
    },
  );
  it.each([
    [5, 1],
    [1, 2],
  ])(
    'rejects an unsupported prepared engine/scoring version %i/%i before storing a challenge',
    async (engineVersion, scoringVersion) => {
      const transport: FatFishChallengeTransport = {
        prepareScope: 'user:ffp_test:ffn_test:1',
        prepare: async () => ({
          ...base,
          engine_version: engineVersion,
          scoring_version: scoringVersion,
        }),
        start: async () => active,
        read: async () => active,
        submit: async () => active,
      };
      const session = createFatFishSessionController(transport);
      try {
        await expect(session.prepare()).rejects.toThrow(/unsupported rules version/);
        expect(saved.size).toBe(0);
        expect(locks.size).toBe(0);
      } finally {
        session.dispose();
      }
    },
  );
  for (const action of ['start', 'recover'] as const) {
    it.each([
      {
        name: 'v2 metadata with a v1 level',
        prepared: base,
        playing: active,
        invalid: { ...active, engine_version: 2 },
      },
      {
        name: 'v1 metadata with a v2 level',
        prepared: base,
        playing: active,
        invalid: { ...active, level: v2Active.level },
      },
      {
        name: 'a version change after preparation',
        prepared: base,
        playing: active,
        invalid: { ...active, engine_version: 2, level: v2Active.level },
      },
      {
        name: 'scoring metadata with a mismatched level',
        prepared: base,
        playing: active,
        invalid: { ...active, level: { ...active.level!, scoring_version: 2 } as unknown as Level },
      },
      {
        name: 'unknown engine version',
        prepared: base,
        playing: active,
        invalid: { ...active, engine_version: 5 },
      },
      {
        name: 'unknown scoring version',
        prepared: base,
        playing: active,
        invalid: { ...active, scoring_version: 2 },
      },
      {
        name: 'v2 using a v1 seed commitment',
        prepared: v2Base,
        playing: v2Active,
        invalid: {
          ...v2Active,
          seed_commit: seedCommit(
            id,
            'ffp_test',
            'ffn_test',
            v2Base.content_hash,
            decodeHex(v2Case.seed),
          ),
        },
      },
    ])(
      `rejects $name on ${action} and keeps the persisted input log`,
      async ({ prepared, playing, invalid }) => {
        let current: FatFishChallenge = playing;
        const transport: FatFishChallengeTransport = {
          prepareScope: 'user:ffp_test:ffn_test:1',
          prepare: async () => prepared,
          start: async () => current,
          read: async () => current,
          submit: async () => current,
        };
        const first = createFatFishSessionController(transport);
        let restored: ReturnType<typeof createFatFishSessionController> | null = null;
        try {
          await first.prepare();
          if (action === 'recover') {
            await first.start();
            first.dispose();
            await vi.waitFor(() => expect(locks.size).toBe(0));
            restored = createFatFishSessionController(transport);
          }
          const inputLog = structuredClone((saved.get(id) as { inputs: unknown[] }).inputs);
          current = invalid;
          const session = restored ?? first;
          await expect(
            action === 'recover' ? session.recover(id) : session.start(),
          ).rejects.toThrow(/version|commitment/);
          expect(session.snapshot().state).toBeNull();
          expect((saved.get(id) as { inputs: unknown[] }).inputs).toEqual(inputLog);
          expect(playing.level?.engine_version).toBe(prepared.engine_version);
        } finally {
          first.dispose();
          restored?.dispose();
        }
      },
    );
  }
  it('reposts only the persisted accepted digest while verifying and clears on the terminal receipt', async () => {
    const attempts: { key: string; payload: unknown }[] = [];
    let status: FatFishChallenge = { ...active, state: 'verifying' };
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => base,
      start: async () => active,
      read: async () => status,
      submit: async (_id, payload, key) => {
        attempts.push({ key, payload: structuredClone(payload) });
        return status;
      },
    };
    const session = createFatFishSessionController(transport);
    await session.prepare();
    await session.start();
    vi.spyOn(performance, 'now').mockReturnValue(200);
    session.advance(64);
    await session.submit();
    await session.poll();
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toEqual(attempts[1]);
    await session.poll();
    expect(attempts).toHaveLength(2);
    vi.spyOn(performance, 'now').mockReturnValue(10201);
    status = { ...active, state: 'settled_pass' };
    await session.poll();
    expect(attempts).toHaveLength(2);
    expect(saved.has(id)).toBe(false);
    session.dispose();
  });
  it('does not consume a placed input until its tick batch is durable, then resumes the real engine', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(10000);
    const fixture = golden.cases[5];
    const toolHash = fixture.result.content_hash;
    const prepared: FatFishChallenge = {
      ...base,
      content_hash: toolHash,
      seed_commit: seedCommit(id, 'ffp_test', 'ffn_test', toolHash, decodeHex(fixture.seed)),
    };
    const playing: FatFishChallenge = {
      ...prepared,
      state: 'active',
      seed: fixture.seed,
      level: fixture.level as unknown as Level,
      start_at_ms: 1000,
      end_at_ms: 11000,
      submit_until_ms: 1811000,
    };
    let authoritative = playing;
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => prepared,
      start: async () => playing,
      read: async () => authoritative,
      submit: async () => ({ ...playing, state: 'verifying' }),
    };
    const session = createFatFishSessionController(transport);
    await session.prepare();
    await session.start();
    const tool = fixture.level.tools?.[0];
    if (!tool) throw new Error('The committed fixture must include a movable tool.');
    let releaseWrite: () => void = () => undefined;
    blockedWrite = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    await session.place(tool.id, 64, 64);
    vi.spyOn(performance, 'now').mockReturnValue(200);
    session.advance(64);
    expect(session.snapshot().state?.tick).toBe(0);
    expect((saved.get(id) as { inputs: unknown[] }).inputs).toHaveLength(0);
    releaseWrite();
    await session.flush();
    session.advance(64);
    expect(session.snapshot().state?.tick).toBeGreaterThan(0);
    expect((saved.get(id) as { inputs: unknown[] }).inputs).toHaveLength(1);
    const applied = session.snapshot().state;
    session.dispose();
    await vi.waitFor(() => expect(locks.size).toBe(0));
    authoritative = { ...playing, server_now_ms: 1200 };
    const reloaded = createFatFishSessionController(transport);
    await reloaded.recover(id);
    expect(reloaded.snapshot().state).toEqual(applied);
    reloaded.dispose();
  });
  it('holds the challenge lock until an asynchronous dispose has drained the input write', async () => {
    const fixture = golden.cases[5];
    const prepared: FatFishChallenge = {
      ...base,
      content_hash: fixture.result.content_hash,
      seed_commit: seedCommit(
        id,
        'ffp_test',
        'ffn_test',
        fixture.result.content_hash,
        decodeHex(fixture.seed),
      ),
    };
    const playing: FatFishChallenge = {
      ...prepared,
      state: 'active',
      seed: fixture.seed,
      level: fixture.level as unknown as Level,
      start_at_ms: 1000,
      end_at_ms: 11000,
      submit_until_ms: 1811000,
    };
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => prepared,
      start: async () => playing,
      read: async () => playing,
      submit: async () => ({ ...playing, state: 'verifying' }),
    };
    const tool = fixture.level.tools?.[0];
    if (!tool) throw new Error('The committed fixture must include a movable tool.');
    const session = createFatFishSessionController(transport);
    await session.prepare();
    await session.start();
    let releaseWrite: () => void = () => undefined;
    blockedWrite = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    await session.place(tool.id, 64, 64);
    vi.spyOn(performance, 'now').mockReturnValue(200);
    session.advance(64);
    session.dispose();
    expect(locks.size).toBe(1);
    expect((saved.get(id) as { inputs: unknown[] }).inputs).toHaveLength(0);
    releaseWrite();
    await vi.waitFor(() => expect(locks.size).toBe(0));
    expect((saved.get(id) as { inputs: unknown[] }).inputs).toHaveLength(1);
  });
  it('does not release the lock before a second queued flush writes', async () => {
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => base,
      start: async () => active,
      read: async () => active,
      submit: async () => ({ ...active, state: 'verifying' }),
    };
    const session = createFatFishSessionController(transport);
    await session.prepare();
    await session.start();
    let releaseWrite: () => void = () => undefined;
    blockedWrite = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const first = session.flush();
    const second = session.flush();
    session.dispose();
    expect(locks.size).toBe(1);
    releaseWrite();
    await Promise.all([first, second]);
    await vi.waitFor(() => expect(locks.size).toBe(0));
    expect(writesWithoutLock).toBe(0);
  });
  it('expires a suspended playtest before automatic submission and relinquishes local actions', async () => {
    const submit = vi.fn(async () => ({ ...active, state: 'verifying' as const }));
    const session = createFatFishSessionController({
      prepareScope: 'playtest:ffv_test',
      autoSubmit: true,
      prepare: async () => base,
      start: async () => active,
      read: async () => active,
      submit,
    });
    await session.prepare();
    await session.start();
    vi.spyOn(performance, 'now').mockReturnValue(1820000);
    session.advance();
    expect(session.recoveryClosed).toBe(true);
    expect(session.canRetrySave).toBe(false);
    expect(session.canPlay).toBe(false);
    await vi.waitFor(() => expect(saved.has(id)).toBe(false));
    expect(session.recoveryClosed).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    session.dispose();
  });
  it('clears retained input and capability after terminal receipt even when the prior write failed', async () => {
    let status: FatFishChallenge = active;
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => base,
      start: async () => active,
      read: async () => status,
      submit: async () => ({ ...active, state: 'verifying' }),
    };
    const session = createFatFishSessionController(transport);
    await session.prepare();
    await session.start();
    failWrite = true;
    await expect(session.flush()).rejects.toThrow(/IDB write failed/);
    expect(session.snapshot().phase).toBe('error');
    status = { ...active, state: 'expired' };
    await session.poll();
    expect(saved.has(id)).toBe(false);
    expect(capabilities.has(id)).toBe(false);
    session.dispose();
  });
  it('retries a failed local write without leaving the write chain poisoned', async () => {
    let status: FatFishChallenge = active;
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => base,
      start: async () => active,
      read: async () => status,
      submit: async () => ({ ...active, state: 'verifying' }),
    };
    const session = createFatFishSessionController(transport);
    await session.prepare();
    await session.start();
    failWrite = true;
    await expect(session.flush()).rejects.toThrow(/IDB write failed/);
    expect(session.canRetrySave).toBe(true);
    expect(session.canPlay).toBe(false);
    await expect(session.retrySave()).rejects.toThrow(/IDB write failed/);
    failWrite = false;
    await session.retrySave();
    expect(session.canRetrySave).toBe(false);
    expect(session.snapshot().error).toBeNull();
    expect(session.canPlay).toBe(true);
    expect(saved.has(id)).toBe(true);
    status = { ...active, state: 'expired' };
    await session.poll();
    expect(saved.has(id)).toBe(false);
    expect(capabilities.has(id)).toBe(false);
    session.dispose();
  });
  it('serializes polls with abandonment and never lets a late active read replace a terminal receipt', async () => {
    let resolveRead: (value: FatFishChallenge) => void = () => undefined;
    let abandonCalls = 0;
    let reads = 0;
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => base,
      start: async () => active,
      read: () => {
        reads++;
        return new Promise<FatFishChallenge>((resolve) => {
          resolveRead = resolve;
        });
      },
      submit: async () => ({ ...active, state: 'verifying' }),
      abandon: async () => {
        abandonCalls++;
        return { ...active, state: 'abandoned' };
      },
    };
    const session = createFatFishSessionController(transport);
    await session.prepare();
    await session.start();
    const polling = session.poll();
    const abandoning = session.abandon();
    await vi.waitFor(() => expect(reads).toBe(1));
    expect(abandonCalls).toBe(0);
    resolveRead(active);
    await polling;
    await abandoning;
    expect(abandonCalls).toBe(1);
    expect(session.snapshot().challenge?.state).toBe('abandoned');
    expect(saved.has(id)).toBe(false);
    session.dispose();
  });
  it('does not apply a read completed after disposal or re-read after terminal cleanup', async () => {
    let resolveRead: (value: FatFishChallenge) => void = () => undefined;
    let reads = 0;
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => base,
      start: async () => active,
      read: () => {
        reads++;
        return new Promise<FatFishChallenge>((resolve) => {
          resolveRead = resolve;
        });
      },
      submit: async () => ({ ...active, state: 'verifying' }),
    };
    const session = createFatFishSessionController(transport);
    await session.prepare();
    await session.start();
    const first = session.poll();
    const second = session.poll();
    await vi.waitFor(() => expect(reads).toBe(1));
    resolveRead({ ...active, state: 'settled_pass' });
    await Promise.all([first, second]);
    expect(reads).toBe(1);
    expect(session.snapshot().challenge?.state).toBe('settled_pass');
    expect(saved.has(id)).toBe(false);
    session.dispose();
    await vi.waitFor(() => expect(locks.size).toBe(0));

    const another = createFatFishSessionController(transport);
    await another.prepare();
    await another.start();
    const pending = another.poll();
    await vi.waitFor(() => expect(reads).toBe(2));
    another.dispose();
    resolveRead({ ...active, state: 'settled_pass' });
    await pending;
    expect(another.snapshot().challenge?.state).toBe('active');
    expect(saved.has(id)).toBe(true);
  });
  it('blocks a new flush while terminal cleanup waits for the previous write', async () => {
    let status: FatFishChallenge = active;
    const transport: FatFishChallengeTransport = {
      prepareScope: 'user:ffp_test:ffn_test:1',
      prepare: async () => base,
      start: async () => active,
      read: async () => status,
      submit: async () => ({ ...active, state: 'verifying' }),
    };
    const session = createFatFishSessionController(transport);
    await session.prepare();
    await session.start();
    let releaseWrite: () => void = () => undefined;
    blockedWrite = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const writing = session.flush();
    status = { ...active, state: 'expired' };
    const clearing = session.poll();
    await vi.waitFor(() => expect(session.snapshot().phase).toBe('terminal'));
    await expect(session.flush()).rejects.toThrow(/cannot control/i);
    releaseWrite();
    await Promise.all([writing, clearing]);
    expect(saved.has(id)).toBe(false);
    expect(capabilities.has(id)).toBe(false);
    expect(writesWithoutLock).toBe(0);
    session.dispose();
  });
});

it('serializes overlapping prepare and start requests without allocating two sessions', async () => {
  let releasePrepare: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    releasePrepare = resolve;
  });
  const prepare = vi.fn(async () => {
    await pending;
    return base;
  });
  const start = vi.fn(async () => active);
  const session = createFatFishSessionController({
    prepareScope: 'playtest:version',
    prepare,
    start,
    read: async () => active,
    submit: async () => ({ ...active, state: 'verifying' }),
  });
  try {
    const first = session.prepare(),
      duplicate = session.prepare(),
      opening = session.start();
    await Promise.resolve();
    releasePrepare();
    await Promise.all([first, duplicate, opening, session.start()]);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(saved.size).toBe(1);
  } finally {
    session.dispose();
  }
});
it('durably saves the automatic terminal submission before sending and retains its key on an uncertain reply', async () => {
  const submitted = vi.fn(async (_id: string, _payload: unknown, key: string) => {
    const record = saved.get(id) as { submit_key: string; terminal_tick: number };
    expect(record.submit_key).toBe(key);
    expect(record.terminal_tick).toBe(case0.result.terminal_tick);
    throw new Error('reply lost');
  });
  const session = createFatFishSessionController({
    prepareScope: 'playtest:version',
    autoSubmit: true,
    prepare: async () => ({ ...base, ticket_price: '0' }),
    start: async () => ({ ...active, ticket_price: '0' }),
    read: async () => ({ ...active, ticket_price: '0' }),
    submit: submitted,
  });
  try {
    await session.prepare();
    await session.start();
    vi.spyOn(performance, 'now').mockReturnValue(3200);
    session.advance(128);
    await vi.waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
    const originalKey = submitted.mock.calls[0][2];
    session.advance(128);
    expect(submitted).toHaveBeenCalledTimes(1);
    await expect(session.submit()).rejects.toThrow('reply lost');
    expect(submitted.mock.calls[1][2]).toBe(originalKey);
  } finally {
    session.dispose();
  }
});

function playable(index: number) {
  const sample = golden.cases[index];
  const content = sample.result.content_hash;
  const prepared: FatFishChallenge = {
    ...base,
    content_hash: content,
    seed_commit: seedCommit(id, 'ffp_test', 'ffn_test', content, decodeHex(sample.seed)),
  };
  const playing: FatFishChallenge = {
    ...active,
    ...prepared,
    state: 'active',
    level: sample.level as unknown as Level,
    start_at_ms: 1000,
    end_at_ms: 11000,
    submit_until_ms: 1811000,
    seed: sample.seed,
  };
  const transport: FatFishChallengeTransport = {
    prepareScope: 'user:ffp_test:ffn_test:1',
    prepare: async () => prepared,
    start: async () => playing,
    read: async () => playing,
    submit: async () => ({ ...playing, state: 'verifying' }),
  };
  return { sample, transport, playing };
}

it('recovers the running clock when the first two start responses were lost', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(10_000);
  const { transport, playing } = playable(11);
  const start = vi.fn(async () => {
    throw new Error('missing response');
  });
  const read = vi.fn(async () => ({ ...playing, server_now_ms: 1400 }));
  read.mockRejectedValueOnce(new Error('still offline'));
  const session = createFatFishSessionController({ ...transport, start, read });
  try {
    await session.prepare();
    await expect(session.start()).rejects.toThrow('missing response');
    expect(session.snapshot().phase).toBe('prepared');
    await session.poll();
    expect(session.snapshot()).toMatchObject({
      phase: 'running',
      canPlay: true,
      state: { tick: 24 },
    });
    expect(saved.get(id)).toMatchObject({ expires_at_ms: 10_000 + 1811000 - 1400 });
    await session.start();
    expect(start).toHaveBeenCalledTimes(1);
  } finally {
    session.dispose();
  }
});

it('makes the exact start boundary playable even on a frame with no physics steps', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(10_000);
  const { transport, playing } = playable(11);
  const session = createFatFishSessionController({
    ...transport,
    start: async () => ({ ...playing, start_at_ms: 4000, end_at_ms: 14000 }),
  });
  try {
    await session.prepare();
    await session.start();
    expect(session.snapshot().phase).toBe('waiting');
    const changed = vi.fn();
    session.subscribe(changed);
    vi.spyOn(performance, 'now').mockReturnValue(3000);
    session.advance();
    expect(changed).toHaveBeenCalledOnce();
    expect(session.snapshot()).toMatchObject({
      phase: 'running',
      canPlay: true,
      state: { tick: 0 },
    });
    expect(session.serverTimeMS()).toBe(4000);
  } finally {
    session.dispose();
  }
});

it('starts saving from the pointer event and consumes the final move on the next frame', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(10_000);
  const { transport } = playable(5);
  const session = createFatFishSessionController(transport);
  try {
    await session.prepare();
    await session.start();
    await session.place(2, 64, 64);
    await session.place(2, -0, 18);
    await vi.waitFor(() =>
      expect(saved.get(id)).toMatchObject({ inputs: [[0, 0, 'place', 2, 0, 18]] }),
    );
    expect(session.snapshot().state?.tick).toBe(0);
    vi.spyOn(performance, 'now').mockReturnValue(17);
    session.advance();
    expect(session.snapshot().state?.tick).toBe(1);
    expect(session.snapshot().state?.tools[0]).toMatchObject({ x: 0, y: 18, placed: true });
  } finally {
    session.dispose();
  }
});

it('finishes on the confirmed tick without an extra animation frame, then submits that result', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(10_000);
  const { transport, sample } = playable(4);
  const submit = vi.fn(transport.submit);
  const session = createFatFishSessionController({ ...transport, submit });
  try {
    await session.prepare();
    await session.start();
    vi.spyOn(performance, 'now').mockReturnValue(500);
    await session.finish();
    expect(session.snapshot().provisional).toEqual(sample.result);
    expect(saved.get(id)).toMatchObject({ terminal_tick: 30, inputs: [[30, 0, 'finish', 0]] });
    await session.submit();
    expect(submit.mock.calls[0][1]).toMatchObject({
      terminal_tick: 30,
      inputs: [[30, 0, 'finish', 0]],
    });
  } finally {
    session.dispose();
  }
});
