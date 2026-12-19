import { useLayoutEffect, useRef, useState } from 'react';
import { MAX_LEVEL_BYTES, type Level } from '@shared/fatfish/engine/types';
import { useFatFishText } from './copy';
import { importDraft, utf8Bytes, type ImportedDraft } from './draft';

type FileDraft = { title: string; description: string; draft: Level };

export function levelFileContents(input: FileDraft) {
  const pretty = JSON.stringify(input, null, 2) + '\n';
  if (utf8Bytes(pretty) <= MAX_LEVEL_BYTES) return pretty;
  const compact = JSON.stringify(input);
  return utf8Bytes(compact) <= MAX_LEVEL_BYTES ? compact : null;
}

function download(name: string, contents: string) {
  const blob = new Blob([contents], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function useLevelFiles({
  snapshot,
  revision,
  busy,
  mayReplace,
  onImport,
}: {
  snapshot: object;
  revision: string | undefined;
  busy: boolean;
  mayReplace(message: string): Promise<boolean>;
  onImport(file: ImportedDraft): void;
}) {
  const text = useFatFishText();
  const [message, setMessage] = useState('');
  const draftEpoch = useRef(0),
    readID = useRef(0);
  useLayoutEffect(() => {
    draftEpoch.current++;
  }, [snapshot, revision, busy]);
  useLayoutEffect(
    () => () => {
      readID.current++;
    },
    [],
  );
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    const id = ++readID.current,
      epoch = draftEpoch.current;
    const current = () => {
      if (id !== readID.current) return false;
      if (epoch === draftEpoch.current) return true;
      setMessage(text('file_newer_edits'));
      return false;
    };
    if (file.size > MAX_LEVEL_BYTES) {
      setMessage(text('file_size'));
      return;
    }
    setMessage(text('file_loading'));
    let next: ImportedDraft;
    try {
      const source = await file.text();
      if (!current()) return;
      next = importDraft(source, { current: text('file_name'), legacy: text('file_legacy_name') });
    } catch (cause) {
      if (current()) {
        const duplicate = cause instanceof Error && cause.message.startsWith('duplicate JSON key ');
        setMessage(text(duplicate ? 'file_duplicate' : 'file_format'));
      }
      return;
    }
    // A broken file should never ask the author to discard a usable draft.
    setMessage('');
    if ((await mayReplace(text('discard_unsaved_draft_and_import'))) && current()) onImport(next);
  };
  const exportFile = (draft: FileDraft) => {
    readID.current++;
    const body = levelFileContents(draft);
    if (body === null) {
      setMessage(text('file_size'));
      return;
    }
    setMessage('');
    download((draft.title.trim() || 'fatfish-level') + '.json', body);
  };
  const dismiss = () => {
    readID.current++;
    setMessage('');
  };
  return { message, importFile, exportFile, dismiss };
}
