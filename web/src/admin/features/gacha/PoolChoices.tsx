import { useState } from 'react';
import { ArtworkImage, ArtworkBadge, ArtworkUnavailable } from '@shared/artwork/ArtworkImage';
import { artworkCovers } from '@shared/artwork/catalog';
import { useArtworkPolicy } from '@shared/artwork/context';
import { Button, Field } from '@shared/components/ui';
import { cards, themes, themeById } from '../../../user/activities/gacha/catalog';
import type { Card, Pool } from '../../../user/activities/gacha/types';
import {
  cardSearchTerms,
  coverTitle,
  matchesSearch,
  ratingTerms,
  type Copy,
} from './configuration';

export function Covers({
  value,
  change,
  t,
}: {
  value: string;
  change: (id: string) => void;
  t: Copy;
}) {
  const [term, setTerm] = useState('');
  const policy = useArtworkPolicy();
  const covers = artworkCovers.filter(({ id, name, name_en }) =>
    matchesSearch(term, [id, name, name_en, ratingTerms(policy.rating('cover:' + id))]),
  );
  return (
    <>
      <Field label={t('搜索封面', 'Search covers')}>
        {(props) => (
          <input
            {...props}
            type="search"
            value={term}
            placeholder={t('名称或分级', 'Name or rating')}
            onChange={(e) => setTerm(e.target.value)}
          />
        )}
      </Field>
      <div className="gacha-admin-line">
        <p role="status">
          {t('当前封面 · ', 'Current cover · ')}
          <strong>{coverTitle(value, t)}</strong> <ArtworkBadge artworkKey={'cover:' + value} />
        </p>
        {term && (
          <Button size="sm" variant="link" onClick={() => setTerm('')}>
            {t('显示全部封面', 'Show all covers')}
          </Button>
        )}
      </div>
      {!covers.length && <p role="status">{t('没有匹配的封面。', 'No matching covers.')}</p>}
      <div className="gacha-admin-covers">
        {covers.map(({ id, name, name_en }) => (
          <button
            key={id}
            type="button"
            aria-pressed={value === id}
            disabled={!policy.allowed('cover:' + id)}
            onClick={() => change(id)}
          >
            <ArtworkImage
              artworkKey={'cover:' + id}
              src={'/assets/gacha/covers/' + id + '.webp'}
              loading="lazy"
              alt=""
            />
            <ArtworkBadge artworkKey={'cover:' + id} />
            <ArtworkUnavailable artworkKey={'cover:' + id} />
            <span>{t(name, name_en)}</span>
          </button>
        ))}
      </div>
    </>
  );
}

export function Roster({
  pool,
  setPool,
  locked,
  t,
}: {
  pool: Pool;
  setPool: (pool: Pool) => void;
  locked: boolean;
  t: Copy;
}) {
  const [cardSearch, setCardSearch] = useState('');
  const [tier, setTier] = useState('');
  const artworkPolicy = useArtworkPolicy();
  const matches = cards.filter(
    (card) =>
      card.source === 'limited' &&
      (!tier || (tier === 'selected' ? pool.featured.includes(card.id) : card.rarity === tier)) &&
      matchesSearch(cardSearch, [
        ...cardSearchTerms(card.id),
        ratingTerms(artworkPolicy.rating('card:' + card.id)),
      ]),
  );
  const filtered = !!(tier || cardSearch);
  const singles = matches.filter((card) => card.rarity === 'SP');
  const toggleCard = (card: Card) => (
    <input
      type="checkbox"
      checked={pool.featured.includes(card.id)}
      onChange={(event) =>
        setPool({
          ...pool,
          featured: event.target.checked
            ? [...pool.featured, card.id]
            : pool.featured.filter((id) => id !== card.id),
        })
      }
    />
  );
  const chooseTheme = (theme: string) => {
    const ids = matches.filter((c) => c.theme === theme).map((c) => c.id);
    const all = ids.every((id) => pool.featured.includes(id));

    setPool({
      ...pool,
      featured: all
        ? pool.featured.filter((id) => !ids.includes(id))
        : [...new Set([...pool.featured, ...ids])],
    });
  };

  return (
    <>
      <p className="nb-small nb-muted">
        {t(
          '常驻卡已包含在内。筛选不会移除已选卡牌。',
          'Standard cards are included. Filtering keeps your selections.',
        )}
      </p>
      <Field label={t('搜索卡牌或主题', 'Search cards or themes')}>
        {(props) => (
          <input
            {...props}
            type="search"
            placeholder={t('羊年 DeepSeek 全年龄', '2027 DeepSeek general')}
            value={cardSearch}
            onChange={(e) => setCardSearch(e.target.value)}
          />
        )}
      </Field>
      <div className="gacha-admin-line">
        <div
          role="group"
          aria-label={t('按稀有度或选中状态筛选', 'Filter by rarity or selection')}
          className="gacha-admin-actions gacha-admin-segments"
        >
          {['', 'selected', 'SR', 'SSR', 'SP'].map((key) => (
            <Button key={key} size="sm" aria-pressed={tier === key} onClick={() => setTier(key)}>
              {!key
                ? t('全部', 'All')
                : key === 'selected'
                  ? t('已选', 'Selected') + ' ' + pool.featured.length
                  : key}
            </Button>
          ))}
          {filtered && (
            <Button
              size="sm"
              variant="link"
              onClick={() => {
                setTier('');
                setCardSearch('');
              }}
            >
              {t('清空筛选', 'Reset filters')}
            </Button>
          )}
        </div>
        <p role="status" className="nb-small nb-muted">
          {matches.length
            ? t('匹配 ', 'Matches · ') + matches.length
            : t('没有匹配的限定卡。', 'No matching cards.')}
        </p>
      </div>
      <fieldset disabled={locked} className="gacha-admin-fieldset">
        {themes
          .filter(
            (theme) => theme.rarity !== 'SP' && matches.some((card) => card.theme === theme.id),
          )
          .map((theme) => (
            <section key={theme.id} className="gacha-admin-roster">
              <header>
                <h4>
                  {t(theme.name, theme.name_en)} · {theme.rarity}
                </h4>
                <Button type="button" size="sm" onClick={() => chooseTheme(theme.id)}>
                  {cardSearch.trim() || tier === 'selected'
                    ? t('全选／取消匹配项', 'Toggle matching cards')
                    : t('全选／取消本组', 'Select / clear theme')}
                </Button>
              </header>
              <div>
                {matches
                  .filter((card) => card.theme === theme.id)
                  .map((card) => (
                    <label key={card.id}>
                      <ArtworkImage
                        artworkKey={'card:' + card.id}
                        src={card.thumb}
                        alt=""
                        loading="lazy"
                      />
                      <ArtworkBadge artworkKey={'card:' + card.id} />
                      <ArtworkUnavailable artworkKey={'card:' + card.id} />
                      <span className="gacha-admin-choice">
                        {toggleCard(card)}
                        {card.character}
                      </span>
                    </label>
                  ))}
              </div>
            </section>
          ))}
        {singles.length > 0 && (
          <section className="gacha-admin-roster gacha-admin-singles">
            <h4>{t('SP 单卡主题', 'Single-card SP themes')}</h4>
            <div>
              {singles.map((card) => {
                const theme = themeById[card.theme];
                return (
                  <label className="nb-choice-row" key={card.id}>
                    {toggleCard(card)}
                    <ArtworkImage
                      artworkKey={'card:' + card.id}
                      src={card.thumb}
                      loading="lazy"
                      alt=""
                    />
                    <span className="nb-choice-row__content">
                      <strong>{t(theme.name, theme.name_en)}</strong>
                      <small>
                        {card.character} <ArtworkBadge artworkKey={'card:' + card.id} />
                      </small>
                      <ArtworkUnavailable artworkKey={'card:' + card.id} />
                    </span>
                  </label>
                );
              })}
            </div>
          </section>
        )}
      </fieldset>
    </>
  );
}
