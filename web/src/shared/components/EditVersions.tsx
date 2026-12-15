import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from './ui/Button';

type Versions = [string, string, string];

function excerpts(values: Versions) {
  const length = 32;
  const original = Array.from(values[0]);
  const saved = Array.from(values[1]);
  const mine = Array.from(values[2]);
  if (Math.max(original.length, saved.length, mine.length) <= length) return null;
  // The two choices may share a long prefix even if the original did not.
  let first = 0;
  while (first < saved.length && saved[first] === mine[first]) first++;
  const preview = [original, saved, mine].map((text) => {
    if (text.length <= length) return text.join('');
    const start = Math.min(text.length - length, Math.max(0, first - 10));
    const end = start + length;
    return (start ? '…' : '') + text.slice(start, end).join('') + (end < text.length ? '…' : '');
  });
  if (preview[1] === preview[2] && values[1] !== values[2]) return null;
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
  ];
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
