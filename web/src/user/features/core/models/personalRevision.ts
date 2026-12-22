import { sameModelTypes, type ModelType } from '@shared/modelTypes';
import {
  isUnavailableSessionHeader,
  sameSessionHeaders,
  type SessionHeaderDraft,
  type StoredSessionHeader,
} from '@shared/sessionHeaders';
import type { RolePolicy } from '@shared/rolePolicy';
import { sameRolePolicy } from './policy';
import type { Model } from '../types';

export interface RevisionFields {
  name: string;
  strategy: string;
  types: ModelType[];
  headers: readonly (StoredSessionHeader | SessionHeaderDraft)[];
  transport: string;
  roles: RolePolicy | null;
}
export type RevisionField = keyof RevisionFields;
export function savedFields(model: Model): RevisionFields {
  return {
    name: model.full_name,
    strategy: model.route_strategy,
    types: model.model_types,
    headers: model.session_headers ?? [],
    transport: model.transport_rule,
    roles: model.role_policy ?? { default_action: 'native', rules: {} },
  };
}

function sameField(field: RevisionField, a: RevisionFields, b: RevisionFields) {
  switch (field) {
    case 'types':
      return sameModelTypes(a.types, b.types);
    case 'headers':
      return sameSessionHeaders(a.headers, b.headers) || a.headers === b.headers;
    case 'roles':
      return !!a.roles && !!b.roles && sameRolePolicy(a.roles, b.roles);
    default:
      return a[field] === b[field];
  }
}

// Provider and model identify a single call name. Combining two independent
// renames silently could leave every existing client pointing at the wrong name.
export function compareModelEdits(before: Model, draft: RevisionFields, latest: Model) {
  const base = savedFields(before),
    current = savedFields(latest);
  const incoming: RevisionField[] = [],
    conflicts: RevisionField[] = [];
  for (const field of Object.keys(base) as RevisionField[]) {
    if (sameField(field, base, current)) continue;
    if (
      sameField(field, draft, base) ||
      sameField(field, draft, current) ||
      (field === 'headers' && before.session_headers?.some(isUnavailableSessionHeader))
    )
      incoming.push(field);
    else conflicts.push(field);
  }
  return { incoming, conflicts };
}
