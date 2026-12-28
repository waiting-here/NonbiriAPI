import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { addBindings, createEndpointKey, patchEndpointKey } from '../api';
import {
  connectionAPI,
  normalizeConnection,
  normalizeDiscoveryModel,
  normalizeDiscoverySource,
} from './api';
import { executeConnection, readConnectionResult } from './resourceOperation';
import { normalizeRerankFormat } from '@shared/connections';
const identity = { idempotencyKey: 'ABCDEFGHIJKLMNOPQRSTUV', actionId: 'connection-test' };
const credential = {
  id: '41',
  connection_id: '2',
  note: 'shared',
  enabled: true,
  revision: '3',
  credential_version: '2',
  display_head: 'sk-a',
  display_tail: 'last',
  created_at: 1700000000,
  updated_at: 1700000001,
};
const source = {
  id: '51',
  connection_id: '2',
  name: 'Catalog',
  base_url: 'https://catalog.example/root/model-list',
  models_url: 'https://catalog.example/root/model-list',
  list_format: 'openai',
  credential_id: '41',
  credential_version: '2',
  revision: '3',
  discovery_source_revision: '2',
  enabled: true,
  state: 'failed',
  checked_at: 1700000000,
  safe_class: 'timeout',
  safe_diag: 'Timed out',
  created_at: 1700000000,
  updated_at: 1700000001,
};
const response = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
function keyFixture() {
  return JSON.parse(
    readFileSync(
      resolve(process.cwd(), '../internal/resources/testdata/endpoint_key.json'),
      'utf8',
    ),
  ) as Record<string, unknown>;
}
describe('connection API boundaries', () => {
  const connection = {
    id: '2',
    name: 'Connection 2',
    note: 'Account note',
    revision: '1',
    entry_count: '2',
    credential_count: '1',
    created_at: 1700000000,
    updated_at: 1700000001,
  };
  const primary = { id: '11', base_url: 'https://api.example/v1', note: 'Service note' };

  it('rejects well-formed service, credential and catalog details for a different object', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response(connection))
      .mockResolvedValueOnce(response(credential))
      .mockResolvedValueOnce(response(source));
    vi.stubGlobal('fetch', fetch);
    try {
      await expect(connectionAPI.get('3')).rejects.toMatchObject({ code: 'invalid_response' });
      await expect(connectionAPI.credential('42')).rejects.toMatchObject({
        code: 'invalid_response',
      });
      await expect(connectionAPI.source('52')).rejects.toMatchObject({ code: 'invalid_response' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps readable identification separate from the stored edit name', () => {
    expect(
      normalizeConnection({ ...connection, display_name: 'Service note', primary_entry: primary }),
    ).toMatchObject({
      name: 'Connection 2',
      display_name: 'Service note',
      primary_entry: primary,
    });
    expect(normalizeConnection(connection)).toMatchObject({
      display_name: 'Connection 2',
      primary_entry: null,
    });
    expect(normalizeConnection({ ...connection, primary_entry: null }).primary_entry).toBeNull();
  });

  it.each([
    { display_name: null },
    { display_name: 2 },
    { display_name: undefined },
    { primary_entry: [] },
    { primary_entry: undefined },
    { primary_entry: { ...primary, id: 11 } },
    { primary_entry: { ...primary, base_url: null } },
    { primary_entry: { id: '11', base_url: primary.base_url } },
  ])('rejects invalid provided identification fields: %o', (projection) => {
    expect(() => normalizeConnection({ ...connection, ...projection })).toThrow();
  });

  it('wraps an explicit one-target service choice and reads the full projection after a compact receipt', async () => {
    const bindings = JSON.parse(
      readFileSync(resolve(process.cwd(), '../internal/resources/testdata/bindings.json'), 'utf8'),
    );
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response(
          { model_id: '31', binding_revision: '6', added_count: '1', binding_count: '1' },
          201,
        ),
      )
      .mockResolvedValue(response(bindings));
    vi.stubGlobal('fetch', fetchMock);
    await addBindings(
      '31',
      '5',
      [
        {
          endpoint_key_id: '21',
          upstream_model_id: 'Vendor/Exact',
          native_services: ['responses'],
        },
      ],
      identity,
    );
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/models/31/bindings/batch-receipt');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      expected_binding_revision: '5',
      selections: [
        {
          targets: [
            {
              endpoint_key_id: '21',
              upstream_model_id: 'Vendor/Exact',
              native_services: ['responses'],
            },
          ],
        },
      ],
    });
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/api/models/31/bindings');
  });

  it('keeps backend catalog URL and unknown service evidence without inferring capabilities', () => {
    expect(normalizeDiscoverySource(source).models_url).toBe(source.models_url);
    expect(normalizeDiscoverySource({ ...source, endpoint_key_id: '21' }).endpoint_key_id).toBe(
      '21',
    );
    expect(
      normalizeDiscoverySource({ ...source, endpoint_key_id: null }).endpoint_key_id,
    ).toBeNull();
    expect(
      normalizeDiscoveryModel({
        id: '1',
        upstream_model_id: 'gpt-possible-name',
        provider: '',
        native_services: [],
        service_evidence: 'unknown',
        needs_service_selection: true,
      }),
    ).toMatchObject({ native_services: [], needs_service_selection: true });
    expect(normalizeRerankFormat('')).toBe('');
    expect(() => normalizeRerankFormat(null)).toThrow();
  });
  it('grants an existing credential without a secret and explicitly detaches discovery when changing credentials', async () => {
    const key = {
      ...keyFixture(),
      credential_id: '41',
      credential_version: '2',
      grant_revision: '4',
      native_services: ['chat_completions', 'responses'],
      discovery_source_id: null,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(key, 201))
      .mockImplementation(async () => response(key));
    vi.stubGlobal('fetch', fetchMock);
    await createEndpointKey(
      '11',
      {
        credential_id: '41',
        native_services: ['chat_completions', 'responses'],
        discovery_source_id: null,
        note: 'shared',
        enabled: true,
        force_store_false: false,
        ownership_confirmed: true,
      },
      identity,
    );
    await patchEndpointKey(
      '11',
      '21',
      {
        credential_id: '41',
        native_services: ['responses'],
        discovery_source_id: null,
        expected_revision: '1',
      },
      identity,
    );
    const bodies = fetchMock.mock.calls.map(
      ([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>,
    );
    expect(bodies[0]).toMatchObject({
      credential_id: '41',
      native_services: ['chat_completions', 'responses'],
      discovery_source_id: null,
    });
    expect(bodies[0]).not.toHaveProperty('secret');
    expect(bodies[1]).toMatchObject({
      credential_id: '41',
      native_services: ['responses'],
      discovery_source_id: null,
    });
  });
  it('recovers an entire new service from its receipt without resending the secret', async () => {
    const endpoint = JSON.parse(
      readFileSync(resolve(process.cwd(), '../internal/resources/testdata/endpoint.json'), 'utf8'),
    );
    const key = keyFixture();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({ endpoint, key }, 201))
      .mockResolvedValueOnce(response(endpoint))
      .mockResolvedValueOnce(response(key));
    vi.stubGlobal('fetch', fetchMock);
    const intent = {
      kind: 'setup',
      input: {
        name: 'Example',
        endpoint: {
          source: 'custom',
          connector_type: 'openai-compatible',
          base_url: 'https://example.com/v1',
          note: 'endpoint note',
          enabled: true,
        },
        key: { ownership_confirmed: true, max_rpm: 12 },
      },
    } as const;
    const signal = new AbortController().signal;
    const result = await executeConnection(
      intent,
      'synthetic-secret-value',
      identity.idempotencyKey,
      signal,
    );
    expect(result).toMatchObject({ kind: 'setup', endpoint: { id: '11' }, key: { id: '21' } });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/connections/setup');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      ...intent.input,
      key: { ...intent.input.key, secret: 'synthetic-secret-value' },
    });
    await expect(
      readConnectionResult(
        intent,
        {
          status: 'recorded',
          stage: 'connection',
          result: {
            connection_id: '9',
            endpoint_id: '11',
            endpoint_key_id: '21',
            credential_id: '7',
            credential_version: '2',
            discovery_source_id: '17',
          },
        },
        signal,
      ),
    ).resolves.toEqual(result);
    expect(fetchMock.mock.calls.map(([, options]) => options?.method ?? 'GET')).toEqual([
      'POST',
      'GET',
      'GET',
    ]);
    expect(JSON.stringify(intent)).not.toContain('synthetic-secret-value');
  });
  it('rereads safe current metadata after rotation and receipt recovery', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({ credential_id: '41', credential_version: '2' }, 201))
      .mockImplementation(async () => response(credential));
    vi.stubGlobal('fetch', fetchMock);
    const intent = {
      kind: 'credential_version' as const,
      credentialId: '41',
      expectedRevision: '2',
    };
    await expect(
      executeConnection(
        intent,
        'synthetic-secret-value',
        identity.idempotencyKey,
        new AbortController().signal,
      ),
    ).resolves.toEqual({ kind: 'credential_version', credential });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      secret: 'synthetic-secret-value',
      ownership_confirmed: true,
      expected_revision: '2',
    });
    await expect(
      readConnectionResult(
        intent,
        {
          status: 'recorded',
          stage: 'credential_version',
          result: { credential_id: '41', credential_version: '1' },
        },
        new AbortController().signal,
      ),
    ).resolves.toEqual({ kind: 'credential_version', credential });
    await expect(
      readConnectionResult(
        intent,
        { status: 'recorded', stage: 'credential_version', result: { credential_id: '42' } },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });
});
