import { useCallback, useEffect, useState } from 'react';
import { array, decimal, invalidResponse, record, string } from '@shared/operations/wire';
import { exactTextIssue } from '@shared/utils/textLimits';
import { normalizeKeyBindingView } from '../normalizers';
import { coreRequest } from '../request';
import type { Model } from '../types';

export type RouteModel = Pick<Model, 'id' | 'full_name' | 'binding_revision' | 'browse'>;
export type NameDraft = { provider: string; model: string };
export type NameCheck = {
  existing?: RouteModel;
  invalid?: boolean;
  suggested_model?: string;
};

export function proposedName(provider: string, model: string): NameDraft {
  // Keep the distinguishing suffix of long upstream IDs. The original upstream
  // ID is still used for discovery and binding, including all slashes.
  const chars = Array.from(model.trim());
  const prefix = provider.trim();
  return {
    provider:
      prefix && !prefix.startsWith('[公益]') && Array.from(prefix).length <= 64 ? prefix : 'my',
    model:
      chars.length <= 64
        ? chars.join('')
        : chars.slice(0, 31).join('') + '…' + chars.slice(-32).join(''),
  };
}

export function splitCallName(value: string, prefix: string): NameDraft {
  const separator = value.startsWith(prefix + '/') ? prefix.length : value.indexOf('/');
  return separator < 0
    ? { provider: '', model: value }
    : { provider: value.slice(0, separator), model: value.slice(separator + 1) };
}

export async function checkModelNames(
  names: NameDraft[],
  signal: AbortSignal,
): Promise<NameCheck[]> {
  // A single invalid paste must not prevent previews for other rows.
  const checks: NameCheck[] = names.map(() => ({ invalid: true }));
  const valid = names.flatMap((name, index) =>
    !name.provider ||
    !name.model ||
    name.provider.startsWith('[公益]') ||
    exactTextIssue(name.provider, 64) ||
    exactTextIssue(name.model, 64)
      ? []
      : [{ name, index }],
  );
  const label = 'calling name preview';
  // A cross-page selection can exceed a single catalog selection window.
  for (let start = 0; start < valid.length; start += 256) {
    const part = valid.slice(start, start + 256);
    const batch = part.map(({ name }) => name);
    const { payload } = await coreRequest('/api/models/name-check', {
      method: 'POST',
      json: { names: batch },
      signal,
    });
    const rows = array(record(payload, ['data'], label).data, label, 256);
    if (rows.length !== batch.length) invalidResponse(label);
    for (const [i, row] of rows.entries()) {
      const item = record(row, ['invalid', 'suggested_model', 'existing'], label, []);
      if (item.invalid === true) continue;
      const result: NameCheck = {
        suggested_model: string(item.suggested_model, label, { min: 1 }),
      };
      if (item.existing) {
        const model = record(
          item.existing,
          ['id', 'full_name', 'binding_revision', 'browse'],
          label,
        );
        const expected = batch[i]!;
        const fullName = expected.provider + '/' + expected.model;
        if (model.full_name !== fullName) invalidResponse(label);
        const browse = record(model.browse, ['preview', 'available_binding_count'], label);
        result.existing = {
          id: decimal(model.id, label, { positive: true }),
          full_name: fullName,
          binding_revision: decimal(model.binding_revision, label),
          browse: {
            available_binding_count: decimal(browse.available_binding_count, label),
            preview: array(browse.preview, label).map(normalizeKeyBindingView),
          },
        };
      }
      checks[part[i]!.index] = result;
    }
  }
  return checks;
}

interface CheckResult {
  key: string;
  accountId: string;
  names: NameDraft[];
  data?: NameCheck[];
  error?: Error;
}

// Coalesce edits and check the whole selection, independent of the broad
// query invalidations that follow each model or binding write.
export function useModelNameChecks(accountId: string, drafts: NameDraft[]) {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<CheckResult>();
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const key = JSON.stringify([accountId, version, drafts]);
  useEffect(() => {
    const [accountId, , names] = JSON.parse(key) as [string, number, NameDraft[]];
    if (!names.length) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void checkModelNames(names, controller.signal).then(
        (data) => {
          if (!controller.signal.aborted) setResult({ key, accountId, names, data });
        },
        (error: Error) => {
          if (!controller.signal.aborted) setResult({ key, accountId, names, error });
        },
      );
    }, 160);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key]);
  const current = result?.key === key ? result : undefined;
  return {
    // Keep unchanged previews in place while another row is being edited.
    data:
      current?.data ??
      (!current && result?.accountId === accountId && result.data
        ? drafts.map((draft, i) =>
            result.names[i]?.provider === draft.provider && result.names[i]?.model === draft.model
              ? result.data?.[i]
              : undefined,
          )
        : undefined),
    pending: Boolean(drafts.length && !current),
    error: current?.error,
    refresh,
  };
}
