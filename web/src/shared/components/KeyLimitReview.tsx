import { useLayoutEffect, useRef } from 'react';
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
            <dl className="nb-key-limits__versions">
              <div>
                <dt>{t('common.keyLimits.beforeEdit')}</dt>
                <dd>{summary(original, group)}</dd>
              </div>
              <div>
                <dt>{t('common.keyLimits.latest')}</dt>
                <dd>{summary(latest, group)}</dd>
              </div>
              <div>
                <dt>{t('common.keyLimits.mine')}</dt>
                <dd>{summary(edit, group)}</dd>
              </div>
            </dl>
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
