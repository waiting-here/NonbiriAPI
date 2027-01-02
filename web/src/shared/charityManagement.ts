import { useStationSessionSnapshot } from '@shared/query/useStationSessionSnapshot';
import { clearResourceNavigation } from '@shared/operations/resourceNavigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiError,
  isManagementForbidden,
  isNotFoundError,
  isUnauthorized,
} from '@shared/query/http';
import {
  asRecord,
  hasControlCharacters,
  opaqueID,
  type UnknownRecord,
} from '@shared/query/normalize';

export type CharityManagementFrame = 'admin' | 'steward';

export const charityManagementKeys = {
  // Independent of removable account data so logout can close mounted readers.
  capability: (frame: CharityManagementFrame) => ['charity-capability', frame] as const,
};

interface ManagementSessionAuthority {
  /** Changes only when the account or its authorization changes. */
  generation: number;
  /** Orders session reads without invalidating concurrent business requests. */
  requestSerial: number;
  subject?: string;
  elevated: boolean;
}

const managementSessionAuthorities = new WeakMap<
  object,
  Map<CharityManagementFrame, ManagementSessionAuthority>
>();

// Each station has its own client. Clear independent keys (e.g. the pressure
// monitor and level editor) as well as the main account tree. Only public
// data and explicitly separate station scopes may survive an identity change.
function outsideStation([root, scope]: readonly unknown[], frame: CharityManagementFrame): boolean {
  if (root === 'public-config' || root === 'admin-public-branding' || root === 'feature-copy')
    return true;
  if (root === 'risk') return scope === (frame === 'admin' ? 'steward' : 'admin');
  return frame === 'admin'
    ? root === 'user' || root === 'steward'
    : root === 'admin' || root === 'fatfish';
}

function evictStationQueries(
  client: ReturnType<typeof useQueryClient>,
  frame: CharityManagementFrame,
  preserveSession = false,
): void {
  const predicate = (query: { queryKey: readonly unknown[] }): boolean => {
    const [root, key] = query.queryKey;
    if (outsideStation(query.queryKey, frame) || root === 'charity-capability') return false;
    const station = frame === 'admin' ? 'admin' : 'user';
    if (preserveSession && query.queryKey.length === 2 && root === station && key === 'session')
      return false;
    return true;
  };
  void client.cancelQueries({ predicate }).catch(() => undefined);
  client.removeQueries({ predicate });
  // Each station owns its QueryClient. Completed mutations may otherwise keep
  // account-scoped response data while the same SPA authenticates a different
  // subject, and clearing only queries does not affect a mounted mutation.
  client.getMutationCache().clear();
}

function sessionAuthority(
  client: ReturnType<typeof useQueryClient>,
  frame: CharityManagementFrame,
): ManagementSessionAuthority {
  let frames = managementSessionAuthorities.get(client);
  if (!frames) {
    frames = new Map();
    managementSessionAuthorities.set(client, frames);
  }
  let authority = frames.get(frame);
  if (!authority) {
    authority = { generation: 0, requestSerial: 0, elevated: false };
    frames.set(frame, authority);
  }
  return authority;
}

export interface StationSessionSnapshot {
  readonly generation: number;
  readonly subject: string;
}

export class StationSessionChangedError extends Error {
  readonly stationSessionChanged = true;

  constructor() {
    super('The station session changed while the request was in flight.');
    this.name = 'StationSessionChangedError';
  }
}

export function isStationSessionChanged(error: unknown): error is StationSessionChangedError {
  return error instanceof StationSessionChangedError;
}

function seedStationAuthorityFromCache(
  client: ReturnType<typeof useQueryClient>,
  frame: CharityManagementFrame,
): ManagementSessionAuthority {
  const authority = sessionAuthority(client, frame);
  if (authority.subject) return authority;
  const sessionKey =
    frame === 'admin' ? (['admin', 'session'] as const) : (['user', 'session'] as const);
  const identity = managementSessionIdentity(frame, client.getQueryData(sessionKey));
  if (!identity) return authority;
  authority.generation += 1;
  authority.subject = identity.subject;
  authority.elevated = identity.elevated;
  return authority;
}

export function captureStationSession(
  client: ReturnType<typeof useQueryClient>,
  frame: CharityManagementFrame,
): StationSessionSnapshot {
  const authority = seedStationAuthorityFromCache(client, frame);
  if (!authority.subject) throw new StationSessionChangedError();
  return { generation: authority.generation, subject: authority.subject };
}

export function stationSessionMatches(
  client: ReturnType<typeof useQueryClient>,
  frame: CharityManagementFrame,
  snapshot: StationSessionSnapshot,
): boolean {
  const authority = sessionAuthority(client, frame);
  const sessionKey = frame === 'admin' ? ['admin', 'session'] : ['user', 'session'];
  const cachedIdentity = managementSessionIdentity(frame, client.getQueryData(sessionKey));
  return (
    authority.generation === snapshot.generation &&
    authority.subject === snapshot.subject &&
    cachedIdentity?.subject === snapshot.subject
  );
}

/** Bind one account-scoped request to the exact station subject and generation. */
export async function stationSessionWrite<T>(
  client: ReturnType<typeof useQueryClient>,
  frame: CharityManagementFrame,
  request: () => Promise<T>,
): Promise<T> {
  const snapshot = captureStationSession(client, frame);
  try {
    const value = await request();
    if (!stationSessionMatches(client, frame, snapshot)) throw new StationSessionChangedError();
    return value;
  } catch (error) {
    if (!stationSessionMatches(client, frame, snapshot)) throw new StationSessionChangedError();
    if (isUnauthorized(error)) clearStationSession(client, frame);
    throw error;
  }
}

/** Begin a fresh station-session request before calling the server. */
export function beginManagementSessionRequest(
  client: ReturnType<typeof useQueryClient>,
  frame: CharityManagementFrame,
): number {
  const authority = sessionAuthority(client, frame);
  authority.requestSerial += 1;
  return authority.requestSerial;
}

/** Drop management projections and the old subject at an explicit logout. */
export function clearManagementSession(
  client: ReturnType<typeof useQueryClient>,
  frame: CharityManagementFrame,
): void {
  // Keep the mounted session query object but replace its identity with an
  // explicit closed value. Layouts disable the observer after logout intent,
  // so a failed network logout cannot immediately fetch the old identity
  // back into the shell.
  clearStationSession(client, frame, true);
}

/** Close a station and evict all of its account-owned query projections. */
export function clearStationSession(
  client: ReturnType<typeof useQueryClient>,
  frame: CharityManagementFrame,
  preserveSession = true,
): void {
  clearResourceNavigation(client);
  const authority = sessionAuthority(client, frame);
  authority.generation += 1;
  authority.requestSerial += 1;
  authority.subject = undefined;
  authority.elevated = false;
  evictStationQueries(client, frame, preserveSession);
  // Keep an active session observer from immediately recreating the old
  // account after an auth failure or logout. `null` carries no identity and
  // lets the existing observer publish its error/closed state without a
  // follow-up network read racing the station boundary.
  if (preserveSession) {
    const sessionKey =
      frame === 'admin' ? (['admin', 'session'] as const) : (['user', 'session'] as const);
    client.setQueryData(sessionKey, null);
  }
  // Keep an unmounting reader closed until the next authenticated session.
  client.setQueryData(charityManagementKeys.capability(frame), true);
}

/**
 * Close a station after its current authoritative session request failed.
 * A stale request may fail after a newer login has completed, so
 * the generation check must happen before touching identity or projections.
 */
export function failManagementSessionRequest(
  client: ReturnType<typeof useQueryClient>,
  frame: CharityManagementFrame,
  generation: number,
  error?: unknown,
): boolean {
  const authority = sessionAuthority(client, frame);
  if (authority.requestSerial !== generation) return false;
  if (
    error !== undefined &&
    !isUnauthorized(error) &&
    !isManagementForbidden(error) &&
    !isNotFoundError(error) &&
    !(error instanceof ApiError && error.code === 'invalid_response')
  )
    return false;
  // Keep the authoritative session query object alive so React Query can
  // publish this request's error to its observers, but erase its old identity
  // before the error is delivered.
  clearStationSession(client, frame, true);
  return true;
}

/**
 * Accept a normalized station session from the current request.
 *
 * The request generation is checked before any authority or cache state is
 * changed. This makes an old response harmless after logout/login or a
 * same-level account switch. The subject is deliberately derived from the
 * normalized identity, never from a role alone.
 */
export function noteManagementSessionSuccess(
  client: ReturnType<typeof useQueryClient>,
  frame: CharityManagementFrame,
  value: unknown,
  generation: number,
): boolean {
  const authority = sessionAuthority(client, frame);
  if (authority.requestSerial !== generation) return false;
  const identity = managementSessionIdentity(frame, value);
  if (!identity) return false;
  const previousSubject = authority.subject;
  authority.subject = identity.subject;
  authority.elevated = identity.elevated;

  // Only this station's latest, validated session can authorize a reader.
  client.setQueryData(charityManagementKeys.capability(frame), !identity.elevated);
  if (previousSubject !== identity.subject) {
    authority.generation += 1;
    if (previousSubject !== undefined) clearResourceNavigation(client);
    // The observer that owns the current session query will write the fresh
    // normalized value immediately after this authority transition. Clear the
    // previous identity first so a same-level account switch cannot render the
    // old profile during that hand-off.
    const sessionKey =
      frame === 'admin' ? (['admin', 'session'] as const) : (['user', 'session'] as const);
    client.setQueryData(sessionKey, null);
    // A subject transition is a station boundary, not merely a management
    // capability transition.  Do not leave endpoint/key/model/log/donation
    // projections under the same React Query keys for the next account.
    // Keep the current authoritative session query alive so its observer can
    // receive this new subject. All other station projections are old-account
    // data and must be removed before the value is exposed to the UI.
    evictStationQueries(client, frame, true);
  }
  return true;
}

export function useManagementCapability(frame: CharityManagementFrame) {
  const client = useQueryClient();
  const capability = useQuery({
    queryKey: charityManagementKeys.capability(frame),
    queryFn: () => true,
    enabled: false,
    staleTime: Infinity,
    retry: false,
  });
  // Reuse the normalized session from the station. Reading it again here
  // could replace a newer identity and discard the station's clock sample.
  const session = useStationSessionSnapshot(frame === 'admin' ? 'admin' : 'user', true);
  const identity = managementSessionIdentity(frame, session?.data);
  const authority = sessionAuthority(client, frame);
  return {
    data: capability.data,
    authorityReady: Boolean(
      identity?.elevated && authority.elevated && identity.subject === authority.subject,
    ),
  };
}

function managementSessionIdentity(
  frame: CharityManagementFrame,
  value: unknown,
): { subject: string; elevated: boolean } | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  if (frame === 'admin') {
    const admin = asRecord(record.admin);
    const username = admin?.username;
    if (!sessionUsername(username)) return undefined;
    return { subject: JSON.stringify(['admin', username]), elevated: true };
  }
  const identity = sessionUserIdentity(value);
  if (!identity) return undefined;
  const permissions = asRecord(identity.user.steward_permissions);
  return {
    subject: JSON.stringify([
      'user',
      identity.user.id,
      identity.effective_level,
      ...(permissions ? [permissions.revision] : []),
    ]),
    elevated: identity.effective_level === 5 || identity.effective_level === 6,
  };
}

function sessionUsername(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 128 &&
    !hasControlCharacters(value)
  );
}

function sessionUserIdentity(
  value: unknown,
): { user: UnknownRecord; effective_level: number } | undefined {
  const record = asRecord(value);
  const user = asRecord(record?.user);
  const id = opaqueID(user?.id);
  const effectiveLevel = user?.effective_level;
  if (
    !id ||
    // Session IDs are decimal strings, not JSON numbers. opaqueID already
    // rejects numeric inputs that have lost precision.
    !/^[1-9]\d{0,18}$/.test(id) ||
    BigInt(id) > 9_223_372_036_854_775_807n ||
    !sessionUsername(user?.username) ||
    typeof effectiveLevel !== 'number' ||
    !Number.isSafeInteger(effectiveLevel) ||
    effectiveLevel < 1 ||
    effectiveLevel > 6
  ) {
    return undefined;
  }
  return { user, effective_level: effectiveLevel };
}
