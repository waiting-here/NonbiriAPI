import { FatFishCanvas } from '@shared/fatfish/FatFishCanvas';
import { contentHash } from '@shared/fatfish/engine/canonical';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, FormActions } from '@shared/components/ui';
import { useQueries, useQuery } from '@tanstack/react-query';
import { ErrorState } from '@shared/components/States';
import { useFatFishText } from './copy';
import type { Level } from '@shared/fatfish/engine/types';
import { localValidation, type ImportedDraft } from './draft';

interface Example {
  id: string;
  title: string;
  title_en?: string;
  hint?: { zh: string; en: string };
  url: string;
  content_hash: string;
}
const load = async (example: Example, signal: AbortSignal): Promise<Level> => {
  const response = await fetch(example.url, { credentials: 'same-origin', signal });
  if (!response.ok) throw new Error('Example could not be loaded');
  const text = await response.text();
  if (new TextEncoder().encode(text).byteLength > 256 * 1024)
    throw new Error('Example exceeds 256 KiB');
  const level = JSON.parse(text) as Level;
  const invalid = localValidation(level);
  if (invalid) throw new Error(invalid);
  if (contentHash(level) !== example.content_hash)
    throw new Error('The example changed. Reload the list and try again.');
  return level;
};

export function ExamplePicker({ onImport }: { onImport(value: ImportedDraft): void }) {
  const text = useFatFishText();
  const language = useTranslation().i18n.language.startsWith('en') ? 'en' : 'zh';
  const exampleName = (item: Example) =>
    language === 'en' && item.title_en ? item.title_en : item.title;
  const [error, setError] = useState<unknown>(null);
  const [selectedID, setSelectedID] = useState('');
  const manifest = useQuery({
    queryKey: ['fatfish', 'examples'],
    queryFn: async () => {
      const response = await fetch('/examples/fatfish/manifest.json', {
        credentials: 'same-origin',
      });
      if (!response.ok) throw new Error('Example manifest could not be loaded');
      return ((await response.json()) as { examples: Example[] }).examples;
    },
  });
  const levels = useQueries({
    queries: (manifest.data ?? []).map((example) => ({
      queryKey: ['fatfish', 'example', example.id, example.url, example.content_hash],
      queryFn: ({ signal }: { signal: AbortSignal }) => load(example, signal),
      staleTime: Infinity,
      retry: false,
    })),
  });
  const download = (example: Example, level: Level) => {
    setError(null);
    try {
      const blob = new Blob([JSON.stringify(level, null, 2) + '\n'], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${example.id}.fatfish.json`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (cause) {
      setError(cause);
    }
  };
  const selected = manifest.data?.find((item) => item.id === selectedID) ?? manifest.data?.[0];
  const active = selected && levels[manifest.data?.indexOf(selected) ?? 0];
  const level = active?.data;
  return (
    <div className="fatfish-examples">
      {manifest.isPending ? (
        <p>{text('loading_examples')}</p>
      ) : manifest.error ? (
        <ErrorState error={manifest.error} onRetry={() => void manifest.refetch()} />
      ) : (
        <>
          <div className="ff-example-gallery" role="group" aria-label={text('studios_examples')}>
            {manifest.data?.map((item, index) => {
              const sample = levels[index]?.data;
              return (
                <button
                  type="button"
                  key={item.id}
                  aria-pressed={selected === item}
                  onClick={() => {
                    setSelectedID(item.id);
                    setError(null);
                  }}
                >
                  <span className="ff-example-mini">
                    {sample ? (
                      <FatFishCanvas decorative level={sample} />
                    ) : (
                      <span>{index + 1}</span>
                    )}
                  </span>
                  <strong>{exampleName(item)}</strong>
                  {sample ? (
                    <small>
                      {text('sample_figures', {
                        count: sample.fish.length,
                        seconds: sample.duration_seconds,
                      })}
                    </small>
                  ) : null}
                </button>
              );
            })}
          </div>
          <div className="fatfish-actions">
            <Field label={text('example_level')}>
              {(props) => (
                <select
                  {...props}
                  aria-label={text('example_level')}
                  value={selected?.id ?? ''}
                  onChange={(event) => {
                    setSelectedID(event.target.value);
                    setError(null);
                  }}
                >
                  {manifest.data?.map((example) => (
                    <option key={example.id} value={example.id}>
                      {exampleName(example)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            {selected?.hint && <p>{selected.hint[language]}</p>}
            {active?.error ? (
              <ErrorState error={active.error} onRetry={() => void active.refetch()} />
            ) : null}
            {selected && level ? (
              <FormActions>
                <Button
                  variant="primary"
                  onClick={() =>
                    onImport({
                      title: exampleName(selected),
                      description: selected.hint?.[language] ?? '',
                      level,
                      pendingFishCount: 0,
                    })
                  }
                >
                  {text('load_example')}
                </Button>
                <button type="button" onClick={() => download(selected, level)}>
                  {text('download_json')}
                </button>
              </FormActions>
            ) : null}
          </div>
        </>
      )}
      {error ? <ErrorState error={error} /> : null}
    </div>
  );
}
