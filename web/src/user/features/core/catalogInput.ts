import type { TFunction } from 'i18next';
import { ApiError } from '@shared/query/http';
import { canonicalJSONBytes, exactTextIssue } from '@shared/utils/textLimits';
import type { ManualImpact } from './manualImpacts';
import type { CatalogEntry } from './types';

export interface ManualDraft {
  original: CatalogEntry;
  values: Pick<CatalogEntry, 'upstream_model_id' | 'provider'>;
  replacements: Record<string, string>;
  previousImpacts?: ManualImpact[];
}

export function sameManualImpacts(before: readonly ManualImpact[], after: readonly ManualImpact[]) {
  return (
    before.length === after.length &&
    before.every(
      (item, index) =>
        item.bindingId === after[index]?.bindingId &&
        item.modelId === after[index]?.modelId &&
        item.modelName === after[index]?.modelName,
    )
  );
}

export function manualDraft(entry: CatalogEntry): ManualDraft {
  const { upstream_model_id, provider } = entry;
  return { original: entry, values: { upstream_model_id, provider }, replacements: {} };
}

export function catalogTextError(t: TFunction, value: string, limit = 512) {
  switch (exactTextIssue(value, limit)) {
    case 'length':
      return t('user.services.catalogTextLength', { limit });
    case 'space':
      return t('user.services.catalogTextSpace');
    case 'characters':
      return t('user.services.catalogTextCharacters');
  }
}

export function personalNameError(t: TFunction, value: string, prefix = false) {
  return (
    catalogTextError(t, value, 64) ??
    (prefix && value.startsWith('[公益]') ? t('user.models.reservedPrefix') : undefined)
  );
}

type Batch = {
  lines?: number[];
  entries: { upstream_model_id: string; provider: string }[];
  error?: string;
  help?: string;
};

export function manualBatch(t: TFunction, text: string, provider: string): Batch {
  const names = new Map<string, number>();
  let duplicates = 0;
  let line = 1;
  // Keep the paste intact. Only the multiline importer normalizes each row.
  for (const [part] of text.matchAll(/[^\n]+|\n/g)) {
    if (part === '\n') {
      line++;
      continue;
    }
    const name = part.trim();
    if (!name) continue;
    const reason = catalogTextError(t, name);
    if (reason) return { entries: [], error: t('user.services.manualBulkLine', { line, reason }) };
    if (names.has(name)) duplicates++;
    else names.set(name, line);
    if (names.size > 100)
      return { entries: [], error: t('user.services.manualBulkLimit', { line }) };
  }
  const total = names.size;
  if (!total || exactTextIssue(provider, 128)) return { entries: [] };
  const entries = Array.from(names.keys(), (upstream_model_id) => ({
    upstream_model_id,
    provider,
  }));
  if (canonicalJSONBytes(JSON.stringify({ entries })) > 256 * 1024) {
    return { entries: [], error: t('user.services.manualBulkBytes') };
  }
  const help =
    duplicates === 1
      ? t('user.services.manualBulkDuplicate', { total })
      : duplicates
        ? t('user.services.manualBulkDuplicates', { total, duplicates })
        : t('user.services.manualBulkReady', { total });
  return { entries, lines: [...names.values()], help };
}

// Only positions in the submitted, deduplicated batch cross the wire. Never
// infer them from a human-readable conflict message or unrelated catalog rows.
class ExistingManualEntries extends ApiError {
  constructor(
    error: ApiError,
    readonly positions: number[],
  ) {
    super(error.code, error.message, error.status);
  }
}

export function manualCreateError(error: ApiError, headers: Headers, size: number) {
  if (error.code !== 'conflict' || error.status !== 409) return error;
  const raw = headers.get('X-Nonbiri-Existing-Entries');
  if (!raw || raw.length > 291 || !/^[1-9][0-9]{0,2}(?:,[1-9][0-9]{0,2})*$/.test(raw)) return error;
  const positions = raw.split(',').map(Number);
  if (positions.some((position, i) => position > size || position <= (positions[i - 1] ?? 0)))
    return error;
  return new ExistingManualEntries(error, positions);
}

export function existingManualLines(batch: Batch, error: unknown) {
  if (!(error instanceof ExistingManualEntries) || !batch.lines) return;
  const existing = new Set<string>();
  const lines: number[] = [];
  for (const position of error.positions) {
    const row = batch.entries[position - 1],
      line = batch.lines[position - 1];
    if (!row || !line) return;
    lines.push(line);
    existing.add(row.upstream_model_id);
  }
  return {
    lines,
    remove:
      existing.size < batch.entries.length
        ? (value: string) =>
            value
              .split('\n')
              .filter((part) => !existing.has(part.trim()))
              .join('\n')
        : undefined,
  };
}
