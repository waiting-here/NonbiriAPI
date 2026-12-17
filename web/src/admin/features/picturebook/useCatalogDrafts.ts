import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { stationSessionWrite } from '@shared/charityManagement';
import { mapConcurrent } from '@shared/query/mapConcurrent';
import { useImageOperation } from '@shared/picturebook/useImageOperation';
import { getAdminModel, saveModelsBatch, type AdminModel, type ModelInput } from './adminApi';
import { modelDraft } from './prices';
import { invalidResponse } from '@shared/operations/wire';

export type BatchReport = Awaited<ReturnType<typeof saveModelsBatch>>;

export interface ModelChoice {
  model: AdminModel;
  selected: boolean;
  dirty: boolean;
  draft: ModelInput | null;
}

type Entry = ModelChoice & { locked: boolean; epoch: number };
type Entries = Record<string, Entry>;
type Receipt = Pick<AdminModel, 'id' | 'revision'>;
type Reading =
  { ids: string[]; reason: 'discard' | 'discovery' } | { receipts: Receipt[]; reason: 'applied' };
function pristine(model: AdminModel, selected = false, epoch = 0): Entry {
  return { model, draft: modelDraft(model), selected, dirty: false, locked: false, epoch };
}

// Keep the revision and values together even while a newer catalog page is on screen.
// Only mount an editor for the current model or an unsaved form with raw field values.
export function useCatalogDrafts(account: string, onRefreshed: () => Promise<void>) {
  const client = useQueryClient();
  const [entries, setEntries] = useState<Entries>({});
  const [activeId, setActiveId] = useState('');
  const [result, setResult] = useState<BatchReport | null>(null);
  const [showError, setShowError] = useState(false);
  const [readFailure, setReadFailure] = useState<(Reading & { error: unknown }) | null>(null);
  const [reloading, setReloading] = useState(false);
  const reader = useRef<AbortController | null>(null);
  const batch = useImageOperation('admin', saveModelsBatch);
  const all = Object.values(entries);
  const choices = all.filter((row) => row.selected || row.dirty);
  const checked = choices.filter((row) => row.selected);
  const changed = choices.filter((row) => row.dirty);
  const editors = all.filter((row) => row.model.id === activeId || row.dirty);
  const editorLocked = editors.some((row) => row.locked);
  const locked = editorLocked || batch.locked || reloading;
  const selected = entries[activeId]?.model ?? null;
  useEffect(
    () => () => {
      reader.current?.abort();
    },
    [],
  );
  function update<K extends 'draft' | 'dirty' | 'locked'>(id: string, key: K, value: Entry[K]) {
    setEntries((current) => {
      const row = current[id];
      if (!row || row[key] === value) return current;
      return { ...current, [id]: { ...row, [key]: value } };
    });
  }
  function open(model: AdminModel | null, discard = false) {
    const id = model?.id ?? '';
    setEntries((current) => {
      const next = { ...current },
        old = current[activeId];
      if (old && activeId !== id) {
        if (discard && old.selected) next[activeId] = pristine(old.model, true, old.epoch + 1);
        else if (!old.selected && (discard || !old.dirty)) delete next[activeId];
      }
      if (model && (!next[id] || (!next[id].dirty && !next[id].selected && id !== activeId)))
        next[id] = pristine(model);
      return next;
    });
    setActiveId(id);
  }
  function clearIssues(ids: string[]) {
    setResult((prev) => {
      if (!prev || prev.applied) return prev;
      const issues = prev.issues.filter((issue) => !ids.includes(issue.model_id));
      return issues.length ? { ...prev, issues } : null;
    });
  }
  function toggle(model: AdminModel, select: boolean) {
    if (locked || readFailure || (select && checked.length >= 50)) return;
    const id = model.id;
    setShowError(false);
    setResult((prev) => (prev?.applied ? null : prev));
    if (!select && !entries[id]?.dirty) clearIssues([id]);
    setEntries((current) => {
      const next = { ...current };
      if (!select && id !== activeId && !current[id]?.dirty) delete next[id];
      else next[id] = { ...(current[id] ?? pristine(model)), selected: select };
      return next;
    });
  }
  function discardDrafts() {
    setEntries((current) => {
      const next = { ...current };
      for (const [id, row] of Object.entries(current)) {
        if (!row.dirty) continue;
        if (row.selected || id === activeId)
          next[id] = pristine(row.model, row.selected, row.epoch + 1);
        else delete next[id];
      }
      return next;
    });
  }
  const reload = useCallback(
    async (read: Reading) => {
      const savedRevisions =
        read.reason === 'applied'
          ? new Map(read.receipts.map((row) => [row.id, row.revision]))
          : null;
      const ids = read.reason === 'applied' ? read.receipts.map((row) => row.id) : read.ids;
      if (reader.current) return;
      const request = new AbortController();
      reader.current = request;
      setReloading(true);
      try {
        const [fresh] = await Promise.all([
          mapConcurrent(ids, request.signal, async (id) => {
            const model = await stationSessionWrite(client, 'admin', () =>
              getAdminModel(id, request.signal),
            );
            const minimum = savedRevisions?.get(id);
            if (minimum && BigInt(model.revision) < BigInt(minimum))
              invalidResponse('model older than the save receipt');
            return model;
          }),
          onRefreshed(),
        ]);
        if (request.signal.aborted) return;
        setEntries((current) => {
          const next = { ...current };
          for (const model of fresh) {
            const row = current[model.id];
            if (row) next[model.id] = pristine(model, row.selected, row.epoch + 1);
          }
          return next;
        });
        if (read.reason !== 'applied') clearIssues(ids);
        setReadFailure(null);
        await client.invalidateQueries({ queryKey: ['admin', 'picture-book', account, 'models'] });
      } catch (error) {
        if (!request.signal.aborted) setReadFailure({ ...read, error });
        request.abort();
      } finally {
        reader.current = null;
        setReloading(false);
      }
    },
    [client, account, onRefreshed],
  );
  function saved(receipts: Receipt[]) {
    setEntries((current) => {
      const next = { ...current };
      for (const { id } of receipts) {
        const row = current[id];
        if (!row) continue;
        if (id === activeId) next[id] = { ...row, dirty: false, selected: false, locked: false };
        else delete next[id];
      }
      return next;
    });
    void reload({ receipts, reason: 'applied' });
  }
  async function saveBatch(allChanges = false) {
    if (editorLocked || batch.pending || reloading || readFailure) return false;
    const rows = allChanges ? changed : checked;
    let input = batch.input;
    if (!input) {
      if (!rows.length || rows.length > 50) return false;
      const models: { id: string; input: ModelInput }[] = [];
      for (const row of rows) {
        if (!row.draft) return false;
        models.push({ id: row.model.id, input: row.draft });
      }
      input = { models };
      if (allChanges)
        setEntries((current) =>
          Object.fromEntries(
            Object.entries(current).map(([id, row]) => [id, { ...row, selected: row.dirty }]),
          ),
        );
    }
    let applied = false;
    setShowError(true);
    setResult(null);
    await batch.run(input, (report) => {
      setResult(report);
      if (!report.applied) return;
      applied = true;
      saved(report.receipts);
    });
    return applied;
  }
  return {
    entries,
    editors,
    selected,
    choices,
    checked,
    changed,
    locked,
    editorLocked,
    update,
    open,
    toggle,
    discardDrafts,
    saveBatch,
    batch,
    result,
    error: showError ? batch.error : null,
    saved,
    clearIssues,
    reload,
    reloading,
    readFailure,
    cancelDiscard: () => setReadFailure(null),
  };
}
