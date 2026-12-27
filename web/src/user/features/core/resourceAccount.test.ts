import { afterEach, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { apiFetch, registerResourceAccount } from '@shared/query/http';
import { coreRequest } from './request';

const expected = 'X-Expected-User-ID';
const changed = { status: 409, code: 'account_changed' };
const session = ['user', 'session'];
let detach: (() => void) | undefined;

afterEach(() => {
  detach?.();
  detach = undefined;
  vi.unstubAllGlobals();
});

function setup() {
  const client = new QueryClient();
  detach = registerResourceAccount(client);
  function login(id: string) {
    client.setQueryData(session, { user: { id } });
  }
  const sent: Headers[] = [];
  const send = vi.fn(async (_path: string, init: RequestInit) => {
    sent.push(new Headers(init.headers));
    return Response.json({ ok: true });
  });
  vi.stubGlobal('fetch', send);
  return { login, send, sent };
}

it('checks the page account on limited activities, including reads and queued actions', async () => {
  const { login, sent, send } = setup();
  login('artist');
  const prefix = '/api/limited-activities';
  for (const path of [
    '',
    '/picture-book/wallet',
    '/picture-book/exchange',
    '/picture-book/quote',
    '/picture-book/tasks',
    '/picture-book/tasks/one/cancel',
    '/fat-fish/challenges/current',
    '/fat-fish/challenges/one/submit',
  ]) {
    await apiFetch(prefix + path);
    expect(sent.at(-1)?.get(expected)).toBe('artist');
  }
  for (const path of ['/admin' + prefix + '/picture-book', prefix + '-other']) {
    await apiFetch(path);
    expect(sent.at(-1)?.has(expected)).toBe(false);
  }
  const signal = new AbortController().signal;
  await apiFetch(prefix + '/picture-book/quote', { signal, method: 'POST' });
  login('next');
  send.mockClear();
  await expect(
    apiFetch(prefix + '/picture-book/tasks', { signal, method: 'POST' }),
  ).rejects.toMatchObject(changed);
  expect(send).not.toHaveBeenCalled();
});

it('keeps personal summaries and history filters with the displayed account', async () => {
  const { login, sent } = setup();
  login('first');
  for (const path of [
    '/api/credits/history?asset_type=all&direction=expense',
    '/api/issues?state=current',
    '/api/charity/models?view=donation_intake',
    '/api/charity/leaderboard?page=1',
    '/api/inactivity-policy/status',
  ]) {
    await apiFetch(path);
    expect(sent.at(-1)?.get(expected)).toBe('first');
  }
  for (const path of ['/api/me', '/api/me/usage', '/api/home/game-summary']) {
    await coreRequest(path);
    expect(sent.at(-1)?.get(expected)).toBe('first');
  }
  for (const path of [
    '/api/session',
    '/api/me/foreground-language',
    '/api/announcements',
    '/api/charity/models-extra',
    '/admin/api/credits/history',
  ]) {
    await apiFetch(path);
    expect(sent.at(-1)?.has(expected)).toBe(false);
  }
});

it('binds log searches, details, diagnostics and downloads only on the user site', async () => {
  const { login, sent } = setup();
  login('reader');
  for (const root of ['/api', '/api/steward', '/admin/api']) {
    for (const path of [
      '/logs',
      '/logs?status=200',
      '/logs/one',
      '/logs/one/headers',
      '/logs/export.csv',
      '/logs/export.json',
      '/log-searches/work',
    ]) {
      await apiFetch(root + path);
      expect(sent.at(-1)?.get(expected)).toBe(root === '/admin/api' ? null : 'reader');
    }
    await apiFetch(root + '/log-searches/work', { method: 'DELETE' });
    expect(sent.at(-1)?.get(expected)).toBe(root === '/admin/api' ? null : 'reader');
  }
});

it('binds resource reads and writes in both transports without changing the original headers', async () => {
  const { login, sent } = setup();
  login('first');
  const headers = new Headers({ 'Idempotency-Key': 'same-operation' });
  await coreRequest('/api/models', { headers, json: {}, method: 'POST' });
  expect(headers.has(expected)).toBe(false);
  expect(sent[0]?.get('Idempotency-Key')).toBe('same-operation');
  for (const path of [
    '/api/endpoints',
    '/api/credentials/one',
    '/api/connections?limit=2',
    '/api/discovery-sources',
    '/api/endpoint-create-options',
    '/api/resource-operation-status?key=k',
    '/api/model-preflight',
  ]) {
    await apiFetch(path);
  }
  expect(sent).toHaveLength(8);
  for (const header of sent) expect(header.get(expected)).toBe('first');
});

it('binds donation actions to the acting account and leaves the admin station independent', async () => {
  const { login, sent } = setup();
  login('owner');
  await apiFetch('/api/donations?view=hidden');
  await apiFetch('/api/donations/1/keys/2/model-limits');
  for (const cursor of [null, 'next']) {
    await apiFetch('/api/donations/history/batch', {
      method: 'POST',
      json: { action: 'restore', q: '', status: null, cursor },
    });
  }
  login('reviewer');
  await apiFetch('/api/steward/donations');
  await apiFetch('/admin/api/donations');
  expect(sent.map((h) => h.get(expected))).toEqual([
    'owner',
    'owner',
    'owner',
    'owner',
    'reviewer',
    null,
  ]);
});

it('keeps the acting steward on reads, writes and subsequent steps', async () => {
  const { login, sent } = setup();
  login('reviewer');
  const { signal } = new AbortController();
  for (const path of [
    '/api/steward/donations/1/keys/2/model-limits',
    '/api/steward/users/3/resources',
    '/api/steward/abuse-audit/shared-browsers',
    '/api/steward/ai/chat',
  ])
    await apiFetch(path, { signal });
  const step = { method: 'POST', headers: { 'Idempotency-Key': 'binding-step' }, signal, json: {} };
  const path = '/api/steward/charity-models/1/bindings/batch';
  await apiFetch(path, step);
  expect(sent).toHaveLength(5);
  expect(sent.every((h) => h.get(expected) === 'reviewer')).toBe(true);
  expect(sent.at(-1)?.get('Idempotency-Key')).toBe('binding-step');
  login('next');
  await expect(apiFetch(path, step)).rejects.toMatchObject(changed);
  expect(sent).toHaveLength(5);
});

it('does not bind other paths or cache-independent clients', async () => {
  const { login, sent } = setup();
  login('first');
  for (const path of [
    '/api/models-vendor',
    '/api/model-preflight-extra',
    '/api/session',
    '/admin/api/models',
    '/api/automation/endpoints',
    '/api/steward/automation/donations',
    '/api/steward-archive',
  ]) {
    await coreRequest(path);
  }
  detach?.();
  await apiFetch('/api/endpoints');
  expect(sent).toHaveLength(8);
  for (const header of sent) expect(header.has(expected)).toBe(false);
});

it('blocks missing sessions, conflicting headers and later steps under another user', async () => {
  const { login, sent } = setup();
  await expect(apiFetch('/api/endpoints')).rejects.toMatchObject(changed);
  login('first');
  await expect(
    coreRequest('/api/endpoints', { headers: { [expected]: 'other' } }),
  ).rejects.toMatchObject(changed);
  const { signal } = new AbortController();
  await coreRequest('/api/endpoints', { signal });
  login('second');
  await expect(apiFetch('/api/models', { signal, method: 'POST', json: {} })).rejects.toMatchObject(
    changed,
  );
  await apiFetch('/api/models');
  expect(sent.map((h) => h.get(expected))).toEqual(['first', 'second']);
});

for (const get of [apiFetch, coreRequest]) {
  it.each([200, 401])(
    'rejects a late %i resource response after the tab changes accounts',
    async (status) => {
      const { login, send } = setup();
      login('first');
      send.mockImplementationOnce(async () => {
        login('second');
        return Response.json({ ok: true }, { status });
      });
      await expect(get('/api/credentials')).rejects.toMatchObject(changed);
      expect(send).toHaveBeenCalledOnce();
    },
  );
}
