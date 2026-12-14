import { timeDraftValue, type TimeDraft } from '@shared/time';
import type { Pool } from '../../../user/activities/gacha/types';
import type { Copy } from './configuration';
export function scheduleValue(draft: TimeDraft) {
  // Clearing a draft schedule writes no clock values. It needs no time zone.
  if (
    draft.mode === 'site' &&
    draft.siteOffsetMinutes === null &&
    draft.originalEpoch === null &&
    !draft.invalidInput &&
    !draft.text
  )
    return null;
  return timeDraftValue(draft);
}

export function scheduleIssues(
  base: Pool,
  published: boolean,
  locked: boolean,
  start: TimeDraft,
  end: TimeDraft,
  t: Copy,
) {
  const from = scheduleValue(start);
  const until = scheduleValue(end);
  const missingStart = published && from === null;
  const missingEnd = published && until === null;
  const reversed = from != null && until != null && until <= from;
  const shortened = locked && base.ends_at != null && until != null && until < base.ends_at;
  return {
    valid:
      from !== undefined &&
      until !== undefined &&
      !missingStart &&
      !missingEnd &&
      !reversed &&
      !shortened,
    start: missingStart
      ? t('发布时需要开放时间。', 'Set a start time before publishing.')
      : undefined,
    end: missingEnd
      ? t('发布时需要结束时间。', 'Set an end time before publishing.')
      : shortened
        ? t('已开放的奖池只能延后结束。', 'An opened pool can only be extended.')
        : reversed
          ? t('结束时间要晚于开放时间。', 'End time must be later than start time.')
          : undefined,
  };
}
