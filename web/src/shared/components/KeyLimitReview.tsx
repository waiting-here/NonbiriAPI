import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { parseKeyLimit } from '@shared/operations/keyQueue';
import {
  hasLimitEdits,
  reviewGroups,
  savedFields,
  type LimitFields,
  type LimitsEdit,
  type ReviewChoice,
  type ReviewGroup,
} from '@shared/operations/keyLimitReview';
import { Button } from './ui/Button';

export function KeyLimitReview({
  edit,
  compared,
  reloadFailed = false,
  conflict,
  onChoose,
  disabled,
}: {
  edit: LimitsEdit;
  compared: boolean;
  reloadFailed?: boolean;
  conflict: boolean;
  onChoose: (group: ReviewGroup, choice: ReviewChoice) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const status = useRef<HTMLParagraphElement>(null);
  const remaining = Object.keys(edit.conflicts).length;
  function statusKey() {
    if (reloadFailed) return 'common.keyLimits.reloadFailed';
    if (conflict) return 'common.keyLimits.conflict';
    if (remaining > 0) return 'common.keyLimits.chooseHelp';
    if (!compared) return null;
    return hasLimitEdits(edit) ? 'common.keyLimits.compared' : 'common.keyLimits.matched';
  }
  const message = statusKey();
  // Reading and choosing can remove the focused button. Keep the next
  // decision reachable without moving focus on each keystroke.
  useLayoutEffect(() => {
    const target = status.current;
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: remaining ? 'start' : 'center', behavior: 'instant' });
  }, [edit.baseline, remaining, message]);
  const latest = savedFields(edit.baseline);
  const titles = {
    concurrency: t('common.keyLimits.chooseConcurrency'),
    rpm: t('common.keyLimits.chooseRPM'),
    note: t('common.keyLimits.chooseNote'),
  };
  function count(raw: string, queue = false) {
    const value = parseKeyLimit(raw, queue);
    if (value === null) return raw || t('common.keyLimits.blank');
    return value === 0 ? t('common.keyLimits.unlimited') : String(value);
  }
  function summary(fields: LimitFields, group: ReviewGroup) {
    if (group === 'note') return fields.note || t('common.keyLimits.blank');
    const action =
      fields.queue[`${group}_overflow`] === 'reject'
        ? t('common.keyLimits.reject')
        : t('common.keyLimits.queueSummary', {
            limit: count(fields.queue[`${group}_queue_limit`], true),
          });
    return `${count(fields[group])} · ${action}`;
  }
  return (
    <>
      {message && (
        <p className="nb-key-limits__status" ref={status} role="status" tabIndex={-1}>
          {t(message)}
        </p>
      )}
      {reviewGroups.map((group) => {
        const original = edit.conflicts[group];
        if (!original) return null;
        return (
          <fieldset className="nb-key-limits nb-stack" key={group} disabled={disabled}>
            <legend>{titles[group]}</legend>
            <LimitVersions
              notes={group === 'note'}
              values={[summary(original, group), summary(latest, group), summary(edit, group)]}
            />
            <div className="nb-actions">
              <Button type="button" onClick={() => onChoose(group, 'latest')}>
                {t('common.keyLimits.useSaved')}
              </Button>
              <Button type="button" onClick={() => onChoose(group, 'mine')}>
                {t('common.keyLimits.keepMine')}
              </Button>
            </div>
          </fieldset>
        );
      })}
    </>
  );
}

type Versions = [string, string, string];

function noteExcerpts(values: Versions) {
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

function LimitVersions({ values, notes }: { values: Versions; notes: boolean }) {
  const { t } = useTranslation();
  const [full, setFull] = useState(false);
  const preview = notes ? noteExcerpts(values) : null;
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
            {t(full ? 'common.keyLimits.showDifference' : 'common.keyLimits.showNotes')}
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
