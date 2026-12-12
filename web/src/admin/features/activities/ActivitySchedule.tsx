import type { DirectoryActivity } from '@shared/limitedactivities/api';
import { statusLabel, useActivityText } from '@shared/limitedactivities/copy';
import { StatusBadge } from '@shared/components/ui';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { usePictureBookText } from '@shared/picturebook/copy';

export function AvailabilityBadges({ detail }: { detail: DirectoryActivity }) {
  const text = useActivityText(),
    copy = usePictureBookText();
  return (
    <div className="nb-actions">
      <StatusBadge
        tone={
          detail.status === 'open'
            ? 'ok'
            : detail.status === 'paused'
              ? 'warn'
              : detail.status === 'scheduled'
                ? 'info'
                : 'neutral'
        }
      >
        {statusLabel(detail.status, text)}
      </StatusBadge>
      <span className="nb-small nb-muted">
        {detail.visible ? copy('目录可见', 'Listed') : copy('目录隐藏', 'Unlisted')}
      </span>
    </div>
  );
}
export function ActivitySchedule({ detail }: { detail: DirectoryActivity }) {
  const time = useDateTimeFormatter(),
    copy = usePictureBookText();
  return (
    <span className="activity-schedule">
      {detail.starts_at === null || detail.ends_at === null ? (
        copy('未排期', 'No scheduled dates')
      ) : (
        <>
          <span>{time(detail.starts_at)}</span>
          {' – '}
          <span>{time(detail.ends_at)}</span>
        </>
      )}
    </span>
  );
}
