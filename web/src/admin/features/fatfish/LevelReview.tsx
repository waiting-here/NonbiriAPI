import { useState } from 'react';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { Field, Fold } from '@shared/components/ui';
import { FatFishCanvas } from '@shared/fatfish/FatFishCanvas';
import { useFatFishText } from './copy';
import { utf8Bytes } from './draft';
import { levelCopyTitle, reviewLevel, type LevelTextAndBoard } from './levelRevisions';

export function CopyLevelDialog({
  title,
  onSave,
  onCancel,
}: {
  title: string;
  onSave: (title: string) => void;
  onCancel: () => void;
}) {
  const text = useFatFishText();
  const [name, setName] = useState(() => levelCopyTitle(title, text('copy_suffix')));
  const tooLong = utf8Bytes(name) > 128;
  return (
    <ConfirmDialog
      open
      title={text('copy_level')}
      description={text('copy_explain')}
      confirmLabel={text('copy_level')}
      confirmDisabled={!name.trim() || tooLong}
      onConfirm={() => onSave(name)}
      onCancel={onCancel}
    >
      <Field label={text('copy_title')}>
        {(props) => (
          <input
            {...props}
            value={name}
            maxLength={128}
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
      {tooLong && (
        <p role="alert">{text('title_is_limited_to_128_utf_8_bytes_description_to_4096_bytes')}</p>
      )}
    </ConfirmDialog>
  );
}

export function LevelReview({
  base,
  mine,
  latest,
  dirty,
  locked,
  canCopy,
  onCopy,
  onUse,
}: {
  base: LevelTextAndBoard;
  mine: LevelTextAndBoard;
  latest: LevelTextAndBoard;
  dirty: boolean;
  locked: boolean;
  canCopy: boolean;
  onCopy: () => void;
  onUse: (draft: LevelTextAndBoard, merged: boolean) => void;
}) {
  const text = useFatFishText();
  const { changed, conflicts, combined } = reviewLevel(base, mine, latest);
  const labels = (keys: (keyof LevelTextAndBoard)[]) =>
    keys.map((key) => text(key === 'level' ? 'level_board' : key)).join(' · ');
  return (
    <div className="ff-level-review">
      <div role="alert">
        <strong>{text('level_changed', { name: latest.title })}</strong>{' '}
        {changed.length > conflicts.length &&
          text('level_diff', {
            fields: labels(changed.filter((key) => !conflicts.includes(key))),
          })}{' '}
        {conflicts.length > 0 && text('level_both', { fields: labels(conflicts) })}
      </div>
      <Fold plain title={text('latest_layout')}>
        {latest.description && <p>{latest.description}</p>}
        <p>
          {text('sample_figures', {
            count: latest.level.fish.length,
            seconds: latest.level.duration_seconds,
          })}
        </p>
        <div className="ff-review-preview">
          <FatFishCanvas decorative level={latest.level} />
        </div>
      </Fold>
      <div className="fatfish-actions">
        {dirty && combined && (
          <button type="button" disabled={locked} onClick={() => onUse(combined, true)}>
            {text('level_merge')}
          </button>
        )}
        {dirty && (
          <button type="button" disabled={!canCopy} onClick={onCopy}>
            {text('copy_level')}
          </button>
        )}
        <button type="button" disabled={locked} onClick={() => onUse(latest, false)}>
          {text('level_load')}
        </button>
      </div>
    </div>
  );
}
