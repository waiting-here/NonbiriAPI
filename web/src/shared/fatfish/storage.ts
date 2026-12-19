import { hex, sha256 } from './engine/sha256';
import { MAX_INPUT_BYTES, MAX_INPUTS, type InputTuple } from './engine/types';

const databaseName = 'nonbiri-fatfish-inputs-v1';
const storeName = 'sessions';
const capabilityPrefix = 'nonbiri-fatfish-tab-v1:';
const pendingPrefix = `${capabilityPrefix}pending:`;
const readOnlyPrefix = `${capabilityPrefix}read-only:`;
const maximumLocalSessions = 32;

export interface StoredFishSession {
  id: string;
  capability_hash: string;
  content_hash: string;
  inputs: InputTuple[];
  anchor_wall_ms: number;
  anchor_elapsed_ms: number;
  start_key: string;
  submit_key: string;
  abandon_key: string;
  abandon_revision?: string;
  terminal_tick: number | null;
  accepted: boolean;
  accepted_at_ms: number | null;
  expires_at_ms: number;
}
interface PendingCapability {
  capability: string;
  key: string;
  expires_at_ms: number;
}

export function requireLocalPlaySupport(): void {
  if (
    typeof window === 'undefined' ||
    !window.sessionStorage ||
    !window.indexedDB ||
    !navigator.locks?.request ||
    typeof BroadcastChannel === 'undefined' ||
    typeof crypto === 'undefined' ||
    typeof crypto.getRandomValues !== 'function'
  ) {
    throw new Error('This browser cannot safely retain and exclusively resume a challenge.');
  }
}

export function localPlaySupportError(): string | null {
  try {
    requireLocalPlaySupport();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'Local challenge storage is unavailable.';
  }
}
export function freshKey(): string {
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function')
    throw new Error('Secure random values are unavailable in this browser.');
  return hex(crypto.getRandomValues(new Uint8Array(24)));
}
export function newCapability(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}
export function capabilityHash(capability: string): string {
  if (!/^[0-9a-f]{64}$/.test(capability)) throw new Error('Invalid tab capability.');
  const bytes = Uint8Array.from(capability.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
  return hex(sha256(bytes));
}
function validPending(value: unknown): value is PendingCapability {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<PendingCapability>;
  return (
    typeof candidate.capability === 'string' &&
    /^[0-9a-f]{64}$/.test(candidate.capability) &&
    typeof candidate.key === 'string' &&
    /^[A-Za-z0-9_-]{22,128}$/.test(candidate.key) &&
    Number.isSafeInteger(candidate.expires_at_ms) &&
    (candidate.expires_at_ms ?? 0) > 0
  );
}
function pendingStorageKey(scope: string): string {
  if (!scope || scope.length > 256 || !/^[A-Za-z0-9:_-]+$/.test(scope))
    throw new Error('Invalid challenge prepare scope.');
  return `${pendingPrefix}${scope}`;
}
export function pendingCapability(scope: string): PendingCapability {
  requireLocalPlaySupport();
  const pendingKey = pendingStorageKey(scope);
  const existing = sessionStorage.getItem(pendingKey);
  if (existing) {
    try {
      const parsed: unknown = JSON.parse(existing);
      if (validPending(parsed)) {
        if (parsed.expires_at_ms > Date.now()) return parsed;
        sessionStorage.removeItem(pendingKey);
      }
    } catch {
      /* A damaged pending record cannot be reused. */
    }
    if (sessionStorage.getItem(pendingKey))
      throw new Error('The pending challenge record is damaged.');
  }
  const value = { capability: newCapability(), key: freshKey(), expires_at_ms: Date.now() + 60000 };
  sessionStorage.setItem(pendingKey, JSON.stringify(value));
  return value;
}
export function bindCapability(id: string, capability: string, scope: string): void {
  if (!/^[0-9a-f]{64}$/.test(capability)) throw new Error('Invalid tab capability.');
  sessionStorage.setItem(`${capabilityPrefix}${id}`, capability);
  sessionStorage.removeItem(pendingStorageKey(scope));
}
export function clearPendingCapability(scope: string): void {
  sessionStorage.removeItem(pendingStorageKey(scope));
}
export function isReadOnlyChallenge(id: string): boolean {
  return sessionStorage.getItem(`${readOnlyPrefix}${id}`) === '1';
}
export function markReadOnlyChallenge(id: string): void {
  sessionStorage.setItem(`${readOnlyPrefix}${id}`, '1');
}
export function clearReadOnlyChallenge(id: string): void {
  sessionStorage.removeItem(`${readOnlyPrefix}${id}`);
}
export function readCapability(id: string): string {
  const value = sessionStorage.getItem(`${capabilityPrefix}${id}`);
  if (!value || !/^[0-9a-f]{64}$/.test(value))
    throw new Error('This tab has no valid challenge capability.');
  return value;
}
export function clearLocalCapability(id: string): void {
  sessionStorage.removeItem(`${capabilityPrefix}${id}`);
}

const batchStore = 'input-batches';
const sessionStores = [storeName, batchStore];
const batchSize = 128;
const sessionRange = (id: string) => IDBKeyRange.bound([id, 0], [id, MAX_INPUTS]);

// The newest tick can be replaced until the simulation consumes it. Keep
// that tail in the session row and store older inputs in immutable batches.
interface SessionHeader extends StoredFishSession {
  archived?: number;
}
interface InputBatch {
  offset: number;
  inputs: InputTuple[];
}
function storedOffset(header: SessionHeader): number {
  const offset = header.archived ?? 0;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > MAX_INPUTS ||
    offset % batchSize !== 0
  )
    throw new Error('The local challenge record is damaged.');
  return offset;
}

// An input tuple is immutable after insertion. A second placement on the
// same tick replaces the array entry, never the previous tuple itself.
export function snapshotFishSession(record: StoredFishSession): StoredFishSession {
  return { ...record, inputs: record.inputs.slice() };
}

export function openFishDatabase(): Promise<IDBDatabase> {
  requireLocalPlaySupport();
  return new Promise((resolve, reject) => {
    let timedOut = false;
    let blockedTimer: number | undefined;
    const request = indexedDB.open(databaseName, 2);
    request.onupgradeneeded = () => {
      window.clearTimeout(blockedTimer);
      const db = request.result;
      if (!db.objectStoreNames.contains(storeName))
        db.createObjectStore(storeName, { keyPath: 'id' });
      db.createObjectStore(batchStore);
    };
    request.onsuccess = () => {
      const db = request.result;
      window.clearTimeout(blockedTimer);
      if (timedOut) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => {
      window.clearTimeout(blockedTimer);
      reject(request.error ?? new Error('Local challenge storage is unavailable.'));
    };
    request.onblocked = () => {
      // WebKit can report a closing connection as blocked while its last
      // transaction commits. A truly open old tab still needs user action.
      blockedTimer ??= window.setTimeout(() => {
        timedOut = true;
        reject(new Error('Local challenge storage is blocked.'));
      }, 1500);
    };
  });
}
export function pruneExpiredFishSessions(db: IDBDatabase, nowMS = Date.now()): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(sessionStores, 'readwrite');
    const live = new Set<string>();
    let count = 0;
    const cursor = tx.objectStore(storeName).openCursor();
    cursor.onsuccess = () => {
      const current = cursor.result;
      if (!current) return;
      const record = current.value as Partial<StoredFishSession>;
      if (
        typeof current.primaryKey !== 'string' ||
        !Number.isSafeInteger(record.expires_at_ms) ||
        (record.expires_at_ms ?? 0) <= nowMS
      ) {
        if (typeof current.primaryKey === 'string')
          tx.objectStore(batchStore).delete(sessionRange(current.primaryKey));
        current.delete();
      } else {
        count++;
        if (typeof record.id === 'string') live.add(record.id);
      }
      current.continue();
    };
    tx.oncomplete = () => {
      for (let index = sessionStorage.length - 1; index >= 0; index--) {
        const key = sessionStorage.key(index);
        if (!key?.startsWith(capabilityPrefix)) continue;
        if (key.startsWith(pendingPrefix)) {
          try {
            const pending: unknown = JSON.parse(sessionStorage.getItem(key) ?? '');
            if (!validPending(pending) || pending.expires_at_ms <= nowMS)
              sessionStorage.removeItem(key);
          } catch {
            sessionStorage.removeItem(key);
          }
        } else if (key.startsWith(readOnlyPrefix)) {
          if (!live.has(key.slice(readOnlyPrefix.length))) sessionStorage.removeItem(key);
        } else if (!live.has(key.slice(capabilityPrefix.length))) sessionStorage.removeItem(key);
      }
      if (count > maximumLocalSessions)
        reject(new Error('Too many local challenge records are retained.'));
      else resolve();
    };
    tx.onerror = () => reject(tx.error ?? new Error('Local challenge cleanup failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('Local challenge cleanup was interrupted.'));
  });
}
export async function cleanupLocalFishSessions(): Promise<void> {
  requireLocalPlaySupport();
  const db = await openFishDatabase();
  try {
    await pruneExpiredFishSessions(db);
  } finally {
    db.close();
  }
}
export function validateStoredSession(value: unknown, id: string): StoredFishSession {
  if (typeof value !== 'object' || value === null)
    throw new Error('The local challenge record is missing.');
  const record = value as Partial<StoredFishSession>;
  if (
    record.id !== id ||
    !/^[0-9a-f]{64}$/.test(record.capability_hash ?? '') ||
    !/^[0-9a-f]{64}$/.test(record.content_hash ?? '') ||
    !Array.isArray(record.inputs) ||
    record.inputs.length > MAX_INPUTS ||
    !Number.isSafeInteger(record.anchor_wall_ms) ||
    !Number.isSafeInteger(record.anchor_elapsed_ms) ||
    (record.anchor_elapsed_ms ?? -1) < 0 ||
    typeof record.start_key !== 'string' ||
    typeof record.submit_key !== 'string' ||
    typeof record.abandon_key !== 'string' ||
    (record.terminal_tick !== null &&
      (!Number.isSafeInteger(record.terminal_tick) || (record.terminal_tick ?? -1) < 0)) ||
    typeof record.accepted !== 'boolean' ||
    (record.accepted_at_ms !== null && !Number.isSafeInteger(record.accepted_at_ms)) ||
    !Number.isSafeInteger(record.expires_at_ms) ||
    (record.expires_at_ms ?? 0) <= 0 ||
    JSON.stringify(record.inputs).length > MAX_INPUT_BYTES
  ) {
    throw new Error('The local challenge record is damaged.');
  }
  return record as StoredFishSession;
}
export async function readFishSession(db: IDBDatabase, id: string): Promise<StoredFishSession> {
  const tx = db.transaction(sessionStores, 'readonly');
  const header = tx.objectStore(storeName).get(id);
  const batches = tx
    .objectStore(batchStore)
    .getAll(sessionRange(id), Math.ceil(MAX_INPUTS / batchSize) + 1);
  await transactionDone(tx);
  const local = validateStoredSession(header.result, id) as SessionHeader;
  const offset = storedOffset(local);
  const inputs: InputTuple[] = [];
  for (const batch of batches.result as InputBatch[]) {
    if (
      !batch ||
      batch.offset !== inputs.length ||
      !Array.isArray(batch.inputs) ||
      batch.inputs.length !== batchSize ||
      inputs.length >= offset
    )
      throw new Error('The local challenge record is damaged.');
    inputs.push(...batch.inputs);
  }
  if (inputs.length !== offset) throw new Error('The local challenge record is damaged.');
  const result = { ...local, inputs: inputs.concat(local.inputs) };
  delete result.archived;
  return validateStoredSession(result, id);
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    // Some engines emit complete even after a request in an explicitly
    // committed transaction failed. Never acknowledge that input.
    let failed = false;
    tx.onerror = () => {
      failed = true;
    };
    const fail = () =>
      reject(
        tx.error ?? new Error('The local challenge record limit or storage transaction failed.'),
      );
    tx.onabort = fail;
    tx.oncomplete = () => (failed ? fail() : resolve());
  });
}

export async function writeFishSession(
  db: IDBDatabase,
  record: StoredFishSession,
  inputBytes?: number,
): Promise<void> {
  // During play the controller already counts the validated wire bytes on
  // each insert or replacement. Recount the entire log on reads and imports.
  if (inputBytes === undefined) validateStoredSession(record, record.id);
  else if (
    !Number.isSafeInteger(inputBytes) ||
    inputBytes < 2 ||
    inputBytes > MAX_INPUT_BYTES ||
    record.inputs.length > MAX_INPUTS
  )
    throw new Error('The input log is full.');
  const archived = Math.floor(Math.max(0, record.inputs.length - 1) / batchSize) * batchSize;
  const header: SessionHeader = { ...record, archived, inputs: record.inputs.slice(archived) };
  validateStoredSession(header, record.id);
  const tx = db.transaction(sessionStores, 'readwrite');
  const sessions = tx.objectStore(storeName);
  const batches = tx.objectStore(batchStore);
  const existing = sessions.get(record.id);
  const save = (from: number) => {
    if (from > archived) {
      tx.abort();
      return;
    }
    for (let offset = from; offset < archived; offset += batchSize) {
      const data: InputBatch = { offset, inputs: record.inputs.slice(offset, offset + batchSize) };
      batches.add(data, [record.id, offset]);
    }
    sessions.put(header);
    // Start committing immediately only when this is the sole write.
    // Sealing batches needs automatic rollback if any request fails.
    if (from === archived) tx.commit?.();
  };
  existing.onsuccess = () => {
    const previous = existing.result as SessionHeader | undefined;
    if (previous) {
      if (
        previous.capability_hash !== record.capability_hash ||
        previous.content_hash !== record.content_hash
      ) {
        tx.abort();
        return;
      }
      try {
        save(storedOffset(previous));
      } catch {
        tx.abort();
      }
      return;
    }
    const count = sessions.count();
    count.onsuccess = () => {
      if (count.result >= maximumLocalSessions) {
        tx.abort();
        return;
      }
      save(0);
    };
  };
  await transactionDone(tx);
}
export async function deleteFishSession(db: IDBDatabase, id: string): Promise<void> {
  const tx = db.transaction(sessionStores, 'readwrite');
  tx.objectStore(storeName).delete(id);
  tx.objectStore(batchStore).delete(sessionRange(id));
  await transactionDone(tx);
}
