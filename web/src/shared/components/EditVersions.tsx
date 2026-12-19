import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from './ui/Button';

type Versions = [string, string] | [string, string, string];

function excerpts(values: Versions) {
  const length = 32;
  const parts = values.map((value) => Array.from(value));
  if (parts.every((text) => text.length <= length)) return null;
  const saved = parts.at(-2)!;
  const mine = parts.at(-1)!;
  // The two choices may share a long prefix even if the original did not.
  let first = 0;
  while (first < saved.length && saved[first] === mine[first]) first++;
  const preview = parts.map((text) => {
    if (text.length <= length) return text.join('');
    const start = Math.min(text.length - length, Math.max(0, first - 10));
    const end = start + length;
    return (start ? '…' : '') + text.slice(start, end).join('') + (end < text.length ? '…' : '');
  });
  if (preview.at(-2) === preview.at(-1) && values.at(-2) !== values.at(-1)) return null;
  return preview;
}

export function EditVersions({ values, expandLabel }: { values: Versions; expandLabel?: string }) {
  const { t } = useTranslation();
  const [full, setFull] = useState(false);
  const preview = expandLabel ? excerpts(values) : null;
  const displayed = !full && preview ? preview : values;
  const labels = [
    t('common.keyLimits.beforeEdit'),
    t('common.keyLimits.latest'),
    t('common.keyLimits.mine'),
  ].slice(-values.length);
  return (
    <>
      {preview && (
        <div>
          <Button
            type="button"
            size="sm"
            variant="link"
            aria-expanded={full}
            onClick={() => setFull(!full)}
          >
            {full ? t('common.keyLimits.showDifference') : expandLabel}
          </Button>
        </div>
      )}
      <dl className="nb-key-limits__versions">
        {labels.map((title, index) => (
          <div key={title}>
            <dt>{title}</dt>
            <dd>{displayed[index]}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
