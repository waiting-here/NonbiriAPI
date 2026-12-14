import { ArtworkBadge, ArtworkImage } from '@shared/artwork/ArtworkImage';
import { cardsList } from './review';
import type { Pool } from '../../../user/activities/gacha/types';
import { poolArtwork, statusOf, statusText, type Copy } from './configuration';

import { usePoolDate } from './usePoolClock';

export function Preview({
  pool,
  preset,
  scheduled,
  now,
  t,
}: {
  pool: Pool;
  preset: boolean;
  scheduled: boolean;
  now: number;
  t: Copy;
}) {
  const date = usePoolDate();
  return (
    <div className="gacha-admin-preview">
      <ArtworkImage
        artworkKey={'cover:' + pool.cover}
        src={'/assets/gacha/covers/' + pool.cover + '.webp'}
        alt=""
        loading="lazy"
      />
      <div className="nb-stack nb-stack--sm">
        <strong>
          {pool.name || t('待填写奖池名称', 'Untitled pool')}{' '}
          <ArtworkBadge artworkKey={poolArtwork(pool)} />
        </strong>
        {preset ? (
          <p>
            {t('模板不保存日期和发布状态。', 'Templates exclude schedule and publication status.')}
          </p>
        ) : (
          <p>
            {scheduled ? (
              <>
                <strong>{statusText(statusOf(pool, now), t)}</strong>{' '}
                {pool.starts_at === null && pool.ends_at === null ? (
                  t('未排期', 'Not scheduled')
                ) : (
                  <>
                    <span className="gacha-admin-endpoints">
                      <span>
                        {t('开放', 'From')} · {date(pool.starts_at)}
                      </span>
                      <span>
                        {t('结束', 'Until')} · {date(pool.ends_at)}
                      </span>
                    </span>
                  </>
                )}
              </>
            ) : (
              t('请检查排期。', 'Check the schedule.')
            )}
          </p>
        )}
        <p className="gacha-admin-pity-summary">
          <span>
            {pool.featured.length}
            {t(' 张限定卡', pool.featured.length === 1 ? ' featured card' : ' featured cards')}
          </span>
          <span>
            SR {pool.rules.sr_pity || '—'}
            {t(' 抽保底', ' pulls to pity')}
          </span>
          <span>
            SSR {pool.rules.ssr_pity || '—'}
            {t(' 抽保底', ' pulls to pity')}
          </span>
        </p>
        <p className="nb-small nb-muted">{cardsList(pool.featured, t)}</p>
      </div>
    </div>
  );
}
