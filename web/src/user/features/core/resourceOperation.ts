import { ApiError } from '@shared/query/http';
import { coreRequest } from './request';
import { matchesBindingReceipt } from './models/bindingIdentity';
import { createOrReuseManualEntries } from './manualCatalogReuse';
import { validateIdempotencyKey } from './normalizers';
import {
  addBindings,
  createEndpoint,
  createEndpointKey,
  createManualEntries,
  createModel,
  getBindings,
  getCatalog,
  getEndpoint,
  getModel,
  getEndpointKey,
  refreshDiscovery,
} from './api';
import type {
  BindingReplacement,
  BindingSelection,
  BindingsResponse,
  CatalogView,
  DiscoveryAccepted,
  Endpoint,
  EndpointCreateInput,
  EndpointKey,
  EndpointKeyCreateInput,
  Model,
  ModelCreateInput,
} from './types';

export type ResourceIntent =
  | { kind: 'endpoint'; input: EndpointCreateInput }
  | { kind: 'key'; endpointId: string; input: Omit<EndpointKeyCreateInput, 'secret'> }
  | { kind: 'refresh'; endpointId: string; keyId: string }
  | {
      kind: 'manual';
      reuseExisting?: true;
      endpointId: string;
      keyId: string;
      entries: { upstream_model_id: string; provider: string }[];
    }
  | { kind: 'model'; row: string; input: ModelCreateInput }
  | {
      kind: 'binding';
      row: string;
      modelId: string;
      revision: string;
      selection: BindingSelection;
    };

export type ResourceResult =
  | { kind: 'endpoint'; endpoint: Endpoint }
  | { kind: 'key'; endpointId: string; keyId: string; key: EndpointKey }
  | { kind: 'refresh'; accepted?: DiscoveryAccepted; catalog: CatalogView }
  | { kind: 'manual'; catalog: CatalogView }
  | { kind: 'model'; row: string; model: Model }
  | { kind: 'binding'; row: string; model: Model; bindings: BindingsResponse };

type Stage =
  | 'connection'
  | 'credential'
  | 'credential_version'
  | 'discovery_source'
  | 'source_refresh'
  | 'endpoint'
  | 'key'
  | 'catalog_refresh'
  | 'catalog_manual'
  | 'model'
  | 'binding_batch';
export type ResourceStatus =
  | { status: 'not_recorded' | 'expired' }
  | { status: 'recorded' | 'in_progress'; stage: Stage; result: Record<string, string | string[]> };

function invalid(): never {
  throw new ApiError('invalid_response', 'The operation status does not match this action.', 200);
}

export async function resourceStatus(key: string, signal?: AbortSignal): Promise<ResourceStatus> {
  const response = await coreRequest('/api/resource-operation-status', {
    method: 'POST',
    json: { operation_key: validateIdempotencyKey(key) },
    signal,
  });
  if (response.status !== 200) invalid();
  return response.payload as ResourceStatus;
}

// Two tabs can save the same name with different routing choices. Only the
// original operation and the full set of checked binding IDs identify this edit.
export function matchesManualChange(
  status: ResourceStatus,
  endpointId: string,
  keyId: string,
  entryId: string,
  replacements: readonly BindingReplacement[],
): boolean {
  if (status.status !== 'recorded' || status.stage !== 'catalog_manual') return false;
  const result = status.result;
  if (result?.endpoint_id !== endpointId || result.endpoint_key_id !== keyId) return false;
  const entries = result.catalog_entry_ids;
  if (!Array.isArray(entries) || entries.length !== 1 || entries[0] !== entryId) return false;
  const bindings = result.binding_ids;
  if (bindings === undefined) return replacements.length === 0;
  return (
    Array.isArray(bindings) &&
    bindings.length === replacements.length &&
    replacements.every(({ binding_id }, i) => bindings[i] === binding_id)
  );
}

export { getEndpointKey as readEndpointKey };

export async function executeResource(
  intent: ResourceIntent,
  secret: string | undefined,
  key: string,
  signal: AbortSignal,
): Promise<ResourceResult> {
  const identity = { idempotencyKey: key, actionId: key };
  switch (intent.kind) {
    case 'endpoint':
      return { kind: 'endpoint', endpoint: await createEndpoint(intent.input, identity, signal) };
    case 'key': {
      if (!secret && !intent.input.credential_id)
        throw new ApiError('secret_required', 'Enter the service key again.', 400);
      const saved = await createEndpointKey(
        intent.endpointId,
        { ...intent.input, ...(intent.input.credential_id ? {} : { secret }) },
        identity,
        signal,
      );
      return { kind: 'key', endpointId: saved.endpoint_id, keyId: saved.id, key: saved };
    }
    case 'refresh': {
      const accepted = await refreshDiscovery(intent.endpointId, intent.keyId, identity, signal);
      return {
        kind: 'refresh',
        accepted,
        catalog: await getCatalog(intent.endpointId, intent.keyId, undefined, signal),
      };
    }
    case 'manual': {
      const create = intent.reuseExisting ? createOrReuseManualEntries : createManualEntries;
      await create(intent.endpointId, intent.keyId, intent.entries, identity, signal);
      return {
        kind: 'manual',
        catalog: await getCatalog(intent.endpointId, intent.keyId, undefined, signal),
      };
    }
    case 'model':
      return {
        kind: 'model',
        row: intent.row,
        model: await createModel(intent.input, identity, signal),
      };
    case 'binding': {
      const bindings = await addBindings(
        intent.modelId,
        intent.revision,
        [intent.selection],
        identity,
        signal,
      );
      return {
        kind: 'binding',
        row: intent.row,
        model: await getModel(intent.modelId, signal),
        bindings,
      };
    }
  }
}

export async function readResourceResult(
  intent: ResourceIntent,
  status: ResourceStatus,
  signal: AbortSignal,
): Promise<ResourceResult | null> {
  if (!('stage' in status)) return null;
  const expected: Stage =
    intent.kind === 'refresh'
      ? 'catalog_refresh'
      : intent.kind === 'manual'
        ? 'catalog_manual'
        : intent.kind === 'binding'
          ? 'binding_batch'
          : intent.kind;
  if (status.stage !== expected) invalid();
  const id = (field: string) => {
    const value = status.result[field];
    return value as string;
  };
  if ('endpointId' in intent && id('endpoint_id') !== intent.endpointId) invalid();
  if ('keyId' in intent && id('endpoint_key_id') !== intent.keyId) invalid();
  switch (intent.kind) {
    case 'endpoint':
      return { kind: 'endpoint', endpoint: await getEndpoint(id('endpoint_id'), signal) };
    case 'key': {
      const keyId = id('endpoint_key_id');
      const key = await getEndpointKey(intent.endpointId, keyId, signal);
      return { kind: 'key', endpointId: intent.endpointId, keyId, key };
    }
    case 'refresh':
    case 'manual':
      return {
        kind: intent.kind,
        catalog: await getCatalog(intent.endpointId, intent.keyId, undefined, signal),
      };
    case 'model':
      return { kind: 'model', row: intent.row, model: await getModel(id('model_id'), signal) };
    case 'binding': {
      if (id('model_id') !== intent.modelId) invalid();
      const [model, bindings] = await Promise.all([
        getModel(intent.modelId, signal),
        getBindings(intent.modelId, signal),
      ]);
      if (!matchesBindingReceipt(status, intent.modelId, [intent.selection], bindings.bindings))
        throw new ApiError('conflict', 'The connection is no longer present.', 409);
      return { kind: 'binding', row: intent.row, model, bindings };
    }
  }
}
