import { imageUrl } from '../../imageUrl';
import { useTranslation } from 'react-i18next';
import { Fragment, useState } from 'react';
import { ArtworkImage, ArtworkBadge, ArtworkUnavailable } from '@shared/artwork/ArtworkImage';
import { useArtworkPolicy } from '@shared/artwork/context';
import { Link } from 'react-router';
import { BreakableDateText } from '@shared/components/BreakableDateText';
import { Icon } from '@shared/components/Icon';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { CardName } from './CardName';
import { cardById } from './catalog';
import type { GachaPoolEntry } from './entry';
import './gacha-entry.css';

export function GachaEntry() {
  const { i18n } = useTranslation();
  const english = i18n.language.startsWith('en');
  return (
    <section className="gacha-entry" aria-labelledby="gacha-entry-title">
      <ArtworkImage
        artworkKey="cover:permanent"
        src={imageUrl('/assets/gacha/covers/permanent.webp')}
        alt=""
        loading="lazy"
      />
      <div className="gacha-entry__body">
        <span className="gacha-entry__eyebrow">
          {english ? 'COLLECT A LITTLE JOY' : '收藏每一次心动'}
        </span>
        <h2 id="gacha-entry-title">
          {english ? (
            'The Gacha Simulator'
          ) : (
            <>
              真·
              <wbr />
              抽卡模拟器
            </>
          )}
        </h2>
        <p>
          {english
            ? 'Collect cards, revisit your encounters and finish themes for credits, tickets and donation credit. An SP card lets you bring its scene to the whole site.'
            : '和她们初见，也会重逢。集齐主题就能领积分、抽奖券和捐赠回馈。抽到 SP，还能把那一幕设成主题装扮。'}
        </p>
        <Link className="nb-btn nb-btn--primary" to="/activities/gacha">
          <Icon name="spark" />
          <span>
            {english ? (
              'Open the collection'
            ) : (
              <>
                开启
                <wbr />
                星光收藏册
              </>
            )}
          </span>
        </Link>
      </div>
    </section>
  );
}

export function GachaPoolEntries({ pools }: { pools: readonly GachaPoolEntry[] }) {
  const { i18n } = useTranslation();
  const english = i18n.language.startsWith('en');
  return pools.map((pool) => (
    <GachaPoolBanner key={`${pool.id}:${pool.cover}`} pool={pool} english={english} />
  ));
}

function GachaPoolBanner({ pool, english }: { pool: GachaPoolEntry; english: boolean }) {
  const formatDateTime = useDateTimeFormatter();
  const policy = useArtworkPolicy();
  const [revealed, setRevealed] = useState(false);
  const artworkKey = 'cover:' + pool.cover;
  const src = '/assets/gacha/covers/' + pool.cover + '.webp';
  const rated = policy.rating(artworkKey) === 'r18';
  const allowed = policy.allowed(artworkKey) && policy.sourceAllowed(src);
  const visible = allowed && revealed;
  const name = english && pool.name_en ? pool.name_en : pool.name;
  const featured = pool.featured.flatMap((id) => {
    const card = cardById[id];
    return card ? [english ? card.name_en : card.name] : [];
  });
  const href = '/activities/gacha?pool=' + encodeURIComponent(pool.id);
  const cover = (
    <ArtworkImage artworkKey={artworkKey} src={imageUrl(src)} alt={name} loading="lazy" />
  );
  const copy = (
    <>
      <h3>{name}</h3>
      <ArtworkBadge artworkKey={artworkKey} />
      <ArtworkUnavailable artworkKey={artworkKey} />
      <p className="gacha-pool-entry__featured">
        {english ? (
          'Limited cards: '
        ) : (
          <>
            可获取
            <wbr />
            限定卡牌：
          </>
        )}
        {new Intl.ListFormat(english ? 'en' : 'zh', {
          style: 'long',
          type: 'conjunction',
        })
          .formatToParts(featured)
          .map(({ type, value }, index) =>
            type === 'element' ? (
              <Fragment key={index}>
                <wbr />
                <CardName name={value} />
              </Fragment>
            ) : (
              value
            ),
          )}
      </p>
      <p className="gacha-pool-entry__schedule">
        {english ? 'Open: ' : '开放时间：'}
        <span>
          <BreakableDateText value={formatDateTime(pool.starts_at)} />
        </span>{' '}
        —{' '}
        <span>
          <BreakableDateText value={formatDateTime(pool.ends_at)} />
        </span>
      </p>
      <span className="limited-entry__action">
        {english ? 'Visit pool: ' : '进入奖池：'}
        <wbr />
        {name}
      </span>
    </>
  );
  if (!rated) {
    return (
      <Link className="card limited-entry gacha-pool-entry" to={href}>
        <div className="limited-entry__cover">{cover}</div>
        <div className="limited-entry__copy">{copy}</div>
      </Link>
    );
  }
  const label = !allowed
    ? english
      ? `R-18 cover unavailable: ${name}`
      : `R-18 封面不可用：${name}`
    : visible
      ? english
        ? `Blur R-18 cover: ${name}`
        : `模糊 R-18 封面：${name}`
      : english
        ? `Reveal R-18 cover: ${name}`
        : `显示 R-18 封面：${name}`;
  return (
    <article className="card limited-entry gacha-pool-entry gacha-pool-entry--rated">
      <div className="limited-entry__cover">
        <button
          type="button"
          className="gacha-pool-entry__toggle"
          aria-label={label}
          aria-pressed={visible}
          disabled={!allowed}
          onClick={() => setRevealed((current) => !current)}
        >
          {cover}
          {allowed ? (
            <span className="gacha-pool-entry__hint">
              {english ? (
                visible ? (
                  'R-18 · Click to blur cover'
                ) : (
                  'R-18 · Click to reveal cover'
                )
              ) : (
                <>
                  R-18 · 点击
                  <wbr />
                  {visible ? '模糊封面' : '显示封面'}
                </>
              )}
            </span>
          ) : null}
        </button>
      </div>
      <Link className="limited-entry__copy gacha-pool-entry__link" to={href}>
        {copy}
      </Link>
    </article>
  );
}
