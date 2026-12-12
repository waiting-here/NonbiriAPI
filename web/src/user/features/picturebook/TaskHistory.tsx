import { TimeContextNotice } from '@shared/components/TimeContext';
import { ResourceCost } from './ResourceCost';
import { ExactCount } from '../core/components';
import { SimplePager } from '@shared/operations/SimplePager';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { limitedActivityKeys } from '../limitedactivities/queries';
import { creditHistoryKeys } from '../credits/queries';
import { Card, ErrorState, LoadingState } from '@shared/components/States';
import { taskErrorLabel, taskStatusLabel, usePictureBookText } from '@shared/picturebook/copy';
import { cancelTask } from '@shared/picturebook/publicApi';
import { useImageOperation } from '@shared/picturebook/useImageOperation';
import { useImageReconcile, useImageTask, useImageTasks } from './queries';
import { ImageResults } from './ImageResults';
import { PictureBookWait } from './PictureBookWait';
import { useDateTimeFormatter } from '@shared/utils/datetime';

export function TaskDetail({ id, account }: { readonly id: string; readonly account: string }) {
  const t = usePictureBookText(),
    query = useImageTask(account, id),
    reconcile = useImageReconcile(account);
  const cancel = useImageOperation('steward', cancelTask, reconcile);
  const task = query.data;
  const client = useQueryClient();
  const taskID = task?.id,
    billing = task?.billing_state;
  useEffect(() => {
    if (taskID && billing && billing !== 'reserved') {
      void client.invalidateQueries({ queryKey: limitedActivityKeys.wallet(account) });
      void client.invalidateQueries({ queryKey: creditHistoryKeys.account(account) });
    }
  }, [account, billing, client, taskID]);
  return (
    <Card>
      <h2>{t('任务详情', 'Task details')}</h2>
      {query.isPending ? (
        <LoadingState />
      ) : query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : null}
      {task ? (
        <>
          <p role="status">{taskStatusLabel(task.status, t)}</p>
          {!query.error ? (
            <PictureBookWait key={account + ':' + task.id} status={task.status} />
          ) : null}
          <dl className="picturebook-facts">
            <dt>{t('请求张数', 'Requested images')}</dt>
            <dd>
              <ExactCount value={String(task.n)} />
            </dd>
            <dt>
              {task.billing_state === 'reserved'
                ? t('已预扣', 'Reserved')
                : t('实际收费', 'Charged')}
            </dt>
            <dd>
              <ResourceCost value={task.charge} />
            </dd>
            <dt>{t('已退款', 'Refunded')}</dt>
            <dd>
              <ResourceCost value={task.refund} />
            </dd>
            {task.queue_position !== null ? (
              <>
                <dt>{t('当前排队位置', 'Queue position')}</dt>
                <dd>
                  <ExactCount value={String(task.queue_position)} />
                </dd>
              </>
            ) : null}
          </dl>
          {task.error_code ? <p>{taskErrorLabel(task.error_code, t)}</p> : null}
          {task.status === 'queued' || cancel.uncertain ? (
            <button
              className="nb-btn nb-btn--secondary"
              disabled={cancel.pending}
              onClick={() => void cancel.run(cancel.input ?? task.id)}
            >
              {cancel.uncertain
                ? t('重试同一次撤回', 'Retry the same cancellation')
                : t('撤回并退还预扣', 'Cancel and refund reservation')}
            </button>
          ) : null}
          {cancel.uncertain ? (
            <p role="status">
              {t(
                '撤回结果尚未确认，请重试同一次撤回。',
                'Cancellation is unconfirmed. Retry the same cancellation.',
              )}
            </p>
          ) : null}
          {cancel.error ? <ErrorState error={cancel.error} /> : null}
          {task.status === 'succeeded' ? (
            <ImageResults key={account + ':' + id} task={task} account={account} />
          ) : null}
        </>
      ) : null}
    </Card>
  );
}
export function TaskHistory({
  account,
  onSelect,
}: {
  readonly account: string;
  readonly onSelect: (id: string) => void;
}) {
  const formatDateTime = useDateTimeFormatter();
  const t = usePictureBookText();
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]),
    [page, setPage] = useState(0);
  const query = useImageTasks(account, cursors[page]);
  return (
    <Card>
      <h2>{t('近30天任务', 'Tasks from the last 30 days')}</h2>
      <TimeContextNotice station="user" />
      <p>
        {t(
          '这里只留任务记录，找不回提示词或原图。查画材兑换和扣费，请导出账号数据。',
          'History won’t recover prompts or originals. Export your account data to review supply exchanges and charges.',
        )}
      </p>
      {query.isPending ? (
        <LoadingState />
      ) : query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : null}
      {query.data?.data.length === 0 ? (
        <p className="nb-small nb-muted">{t('暂无任务。', 'No tasks yet.')}</p>
      ) : null}
      <div className="picturebook-stack">
        {query.data?.data.map((task) => (
          <article className="picturebook-card picturebook-task-item" key={task.id}>
            <p>
              {formatDateTime(task.created_at)} · {taskStatusLabel(task.status, t)} ·{' '}
              <ExactCount value={String(task.n)} /> {t('张', 'images')}
            </p>
            <button
              className="nb-btn nb-btn--secondary nb-btn--sm"
              onClick={() => onSelect(task.id)}
            >
              {t('查看任务', 'View task')}
            </button>
          </article>
        ))}
      </div>
      <SimplePager
        page={page + 1}
        hasMore={Boolean(query.data?.next_cursor)}
        disabled={query.isFetching}
        onPrev={() => setPage((value) => value - 1)}
        onNext={() => {
          if (!query.data?.next_cursor) return;
          setCursors((values) => [
            ...values.slice(0, page + 1),
            query.data.next_cursor ?? undefined,
          ]);
          setPage((value) => value + 1);
        }}
        labels={{ previous: t('上一页', 'Previous'), next: t('下一页', 'Next') }}
      />
    </Card>
  );
}
