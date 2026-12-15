import type { TFunction } from 'i18next';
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

type Batch = {
  entries: { upstream_model_id: string; provider: string }[];
  error?: string;
  help?: string;
};

export function manualBatch(t: TFunction, text: string, provider: string): Batch {
  const names = new Set<string>();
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
    names.add(name);
    if (names.size > 100)
      return { entries: [], error: t('user.services.manualBulkLimit', { line }) };
  }
  const total = names.size;
  if (!total || exactTextIssue(provider, 128)) return { entries: [] };
  const entries = Array.from(names, (upstream_model_id) => ({ upstream_model_id, provider }));
  if (canonicalJSONBytes(JSON.stringify({ entries })) > 256 * 1024) {
    return { entries: [], error: t('user.services.manualBulkBytes') };
  }
  const help =
    duplicates === 1
      ? t('user.services.manualBulkDuplicate', { total })
      : duplicates
        ? t('user.services.manualBulkDuplicates', { total, duplicates })
        : t('user.services.manualBulkReady', { total });
  return { entries, help };
}
