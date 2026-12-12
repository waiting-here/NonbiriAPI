import { usePictureBookText } from '@shared/picturebook/copy';
export function ImagePolicyNotice() {
  const t = usePictureBookText();
  return (
    <aside
      className="picturebook-notice"
      aria-label={t('生成与收费说明', 'Generation and billing')}
    >
      <p>
        {t(
          '提交时按张数预扣草稿纸和画笔。哪怕只成功 1 张，也按整单收费。全部失败或开始前撤回，画材全退。',
          'Submitting reserves paper and brushes for every image requested. Even one valid image costs the full order price. If all fail or you cancel before work starts, you get all supplies back.',
        )}
      </p>
      <p>
        {t(
          '关页不会取消任务。完成后 10 分钟内领取图片，拿到原图就请下载。站点不长期存图，超时或服务重启可能丢图，已成功的订单不退款。',
          'Closing the page won’t cancel an order. Collect within 10 minutes of completion and download the originals right away. Images may be lost after that window or a restart. Successful orders are non-refundable.',
        )}
      </p>
      <p>
        {t(
          '按提交顺序排队。队伍位置只能看前后，算不出还要等多久。只有尚未开始的任务可以撤回。',
          'Tasks run in order of submission. Queue position won’t tell you how long it will take. You can only cancel before work starts.',
        )}
      </p>
    </aside>
  );
}
