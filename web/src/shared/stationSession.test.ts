import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { ApiError } from './query/http';
import { defaultStewardPermissions, type DonationScope } from './operations/stewardPermissions';
import {
  beginManagementSessionRequest,
  captureStationSession,
  clearManagementSession,
  failManagementSessionRequest,
  noteManagementSessionSuccess,
  stationSessionMatches,
  stationSessionWrite,
} from './charityManagement';

function login(client: QueryClient, id = '7', level = 3, username = 'sample') {
  const value = { user: { id, effective_level: level, username } };
  const serial = beginManagementSessionRequest(client, 'steward');
  expect(noteManagementSessionSuccess(client, 'steward', value, serial)).toBe(true);
  client.setQueryData(['user', 'session'], value);
}

describe('station session identity', () => {
  it('keeps in-flight business responses through same-account reads and profile edits', async () => {
    const client = new QueryClient();
    login(client);
    let finish!: (value: string) => void;
    const pending = stationSessionWrite(
      client,
      'steward',
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const snapshot = captureStationSession(client, 'steward');
    beginManagementSessionRequest(client, 'steward');
    expect(stationSessionMatches(client, 'steward', snapshot)).toBe(true);
    login(client, '7', 3, 'renamed');
    finish('confirmed');
    await expect(pending).resolves.toBe('confirmed');
    client.clear();
  });

  it.each([
    ['8', 3],
    ['7', 4],
    ['7', 5],
    ['7', 6],
  ] as const)('invalidates account or exact permission changes: %s/%s', (id, level) => {
    const client = new QueryClient();
    login(client);
    const snapshot = captureStationSession(client, 'steward');
    client.setQueryData(['user', 'private'], 'old');
    login(client, id, level);
    expect(stationSessionMatches(client, 'steward', snapshot)).toBe(false);
    expect(client.getQueryData(['user', 'private'])).toBeUndefined();
    client.clear();
  });

  it('keeps public branding but drops level drafts and outstanding reads when an admin signs out', async () => {
    const client = new QueryClient();
    const serial = beginManagementSessionRequest(client, 'admin');
    expect(
      noteManagementSessionSuccess(client, 'admin', { admin: { username: 'sample' } }, serial),
    ).toBe(true);
    const level = ['fatfish', 'level', '1'];
    const pending = ['risk', 'admin', 'sample', 'tasks'];
    const branding = ['admin-public-branding'];
    const separate = [
      ['user', 'session'],
      ['risk', 'steward', '7:5:0', 'tasks'],
    ];
    for (const key of separate) client.setQueryData(key, { active: true });
    client.setQueryData(level, { name: 'draft' });
    client.setQueryData(branding, { title: 'Test' });
    let finish!: () => void;
    let cancelled = false;
    const response = client
      .fetchQuery({
        queryKey: pending,
        queryFn: ({ signal }) =>
          new Promise<string>((resolve) => {
            signal.addEventListener('abort', () => {
              cancelled = true;
            });
            finish = () => resolve('old');
          }),
      })
      .catch(() => undefined);
    clearManagementSession(client, 'admin');
    finish();
    await response;
    expect(client.getQueryData(level)).toBeUndefined();
    expect(client.getQueryData(pending)).toBeUndefined();
    expect(cancelled).toBe(true);
    expect(client.getQueryData(branding)).toEqual({ title: 'Test' });
    for (const key of separate) expect(client.getQueryData(key)).toEqual({ active: true });
    client.clear();
  });

  it('orders session reads and prevents a late completion after logout', () => {
    const client = new QueryClient();
    login(client);
    const old = beginManagementSessionRequest(client, 'steward');
    login(client, '8');
    expect(
      failManagementSessionRequest(client, 'steward', old, new ApiError('unauthorized', '', 401)),
    ).toBe(false);
    const pending = beginManagementSessionRequest(client, 'steward');
    clearManagementSession(client, 'steward');
    expect(
      noteManagementSessionSuccess(
        client,
        'steward',
        { user: { id: '8', username: 'sample', effective_level: 3 } },
        pending,
      ),
    ).toBe(false);
    client.clear();
  });

  it('invalidates sensitive state when the same steward receives a new permission revision', () => {
    const client = new QueryClient();
    const update = (revision: string, scope: DonationScope) => {
      const value = {
        user: {
          id: '7',
          username: 'sample',
          effective_level: 5,
          steward_permissions: { ...defaultStewardPermissions(5), revision, donation_scope: scope },
        },
      };
      const serial = beginManagementSessionRequest(client, 'steward');
      expect(noteManagementSessionSuccess(client, 'steward', value, serial)).toBe(true);
      client.setQueryData(['user', 'session'], value);
    };
    update('0', 'enhanced');
    const snapshot = captureStationSession(client, 'steward');
    client.setQueryData(['user', 'operations', 'user', '7', '8'], 'previous access');
    client.setQueryData(['user', 'operations', 'endpoints', '7'], 'previous endpoint access');
    const audit = ['risk', 'steward', '7:5:0', 'config'];
    client.setQueryData(audit, { data: 'saved' });
    const pressure = ['steward', 'global-pressure', '7'];
    client.setQueryData(pressure, { data: 'saved' });
    update('0', 'enhanced');
    expect(client.getQueryData(pressure)).toBeDefined();
    update('1', 'none');
    expect(client.getQueryData(audit)).toBeUndefined();
    expect(client.getQueryData(pressure)).toBeUndefined();
    expect(stationSessionMatches(client, 'steward', snapshot)).toBe(false);
    expect(client.getQueryData(['user', 'operations', 'user', '7', '8'])).toBeUndefined();
    expect(client.getQueryData(['user', 'operations', 'endpoints', '7'])).toBeUndefined();
    expect(client.getQueryData(['user', 'session'])).toBeTruthy();
    client.clear();
  });

  it('retains the station on transport failures and domain rejection, but clears authoritative authentication failures', async () => {
    const client = new QueryClient();
    login(client);
    for (const error of [new TypeError('offline'), new ApiError('unavailable', '', 503)]) {
      const serial = beginManagementSessionRequest(client, 'steward');
      expect(failManagementSessionRequest(client, 'steward', serial, error)).toBe(false);
    }
    const denied = new ApiError('forbidden', '', 403);
    await expect(
      stationSessionWrite(client, 'steward', async () => {
        throw denied;
      }),
    ).rejects.toBe(denied);
    expect(client.getQueryData(['user', 'session'])).not.toBeNull();
    const serial = beginManagementSessionRequest(client, 'steward');
    expect(failManagementSessionRequest(client, 'steward', serial, denied)).toBe(true);
    expect(client.getQueryData(['user', 'session'])).toBeNull();
    client.clear();
  });
});
