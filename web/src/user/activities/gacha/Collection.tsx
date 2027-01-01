import { imageUrl } from '../../imageUrl';
import { useRef, useState, type ReactNode } from 'react';
import { withWordBreaks } from '@shared/components/messageText';
import { focusAfterClear } from '@shared/components/ui/focusAfterClear';
import { ArtworkImage, ArtworkBadge, ArtworkUnavailable } from '@shared/artwork/ArtworkImage';
import { useArtworkPolicy } from '@shared/artwork/context';
import { MomentPicker } from '../../appearance/MomentPicker';
import { useOptionalAppearance } from '../../appearance/context';
import { Button } from '@shared/components/ui/Button';
import { Field } from '@shared/components/ui/Field';
import { FilterBar } from '@shared/components/ui/FilterBar';
import { Tabs } from '@shared/components/ui/Tabs';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import { Icon } from '@shared/components/Icon';
import { ExactCredits } from '../../features/core/components';
import { CardTile } from './CardTile';
import { cards, characters, displayRarities, themeById, themes } from './catalog';
import { collectionProgress } from './collection-progress';
import type { Action, Card, Snapshot, Theme } from './types';

export function RestrictedProgressNote({ english }: { english: boolean }) {
  return (
    <p className="gacha-collection-progress-note">
      {english
        ? 'Restricted cards are not included in collection progress.'
        : withWordBreaks('未开放的分级卡牌不计入收藏进度。', [
            '未开放',
            '分级',
            '卡牌',
            '不计入',
            '收藏',
            '进度',
          ])}
    </p>
  );
}

export function Collection({
  state,
  english,
  busy,
  act,
  inspect,
  viewGroup,
  feedback,
}: {
  state: Snapshot;
  english: boolean;
  busy: boolean;
  act: (action: Action, message: string) => void;
  inspect: (card: Card, trigger: HTMLButtonElement) => void;
  viewGroup: (theme: Theme) => void;
  feedback?: { theme: string; content: ReactNode };
}) {
  const t = (zh: string, en: string) => (english ? en : zh);
  const appearance = useOptionalAppearance();
  const artwork = useArtworkPolicy();
  const progress = collectionProgress(state, artwork.allowed);
  const [view, setView] = useState<'cards' | 'themes' | 'moments'>('cards');
  // Returning to the theme list should not bury an outstanding retry again.
  const [byTabs, setByTabs] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState(''),
    [character, setCharacter] = useState(''),
    [rarity, setRarity] = useState(''),
    [owned, setOwned] = useState('');
  const clearFilters = () => {
    setSearch('');
    setCharacter('');
    setRarity('');
    setOwned('');
  };
  const visibleThemes = themes.filter((theme) => state.visible_themes.includes(theme.id));
  const showByTheme =
    !byTabs && view === 'themes' && visibleThemes.some((theme) => theme.id === feedback?.theme);
  const visibleCards = cards.filter((card) => state.visible_themes.includes(card.theme));
  const query = search.trim().toLowerCase();
  const filtered = visibleCards.filter((card) => {
    const theme = themeById[card.theme];
    return (
      (!query ||
        [card.name, card.name_en, card.character, theme.name, theme.name_en].some((name) =>
          name.toLowerCase().includes(query),
        )) &&
      (!character || card.character === character) &&
      (!rarity || card.rarity === rarity) &&
      (!owned || !!state.owned[card.id] === (owned === 'yes'))
    );
  });
  return (
    <div className="gacha-collection" data-view={view}>
      <div className="gacha-section-heading">
        <div>
          <span className="gacha-eyebrow">{t('记忆图鉴', 'THE MEMORY ATLAS')}</span>
          <h2>
            {withWordBreaks(t('每一次相遇，都值得珍藏', 'Every encounter is worth keeping'), [
              '每一次',
              '相遇',
              '都值得',
              '珍藏',
            ])}
          </h2>
        </div>
        <div className="gacha-collection-summary">
          <p className="gacha-collection-progress">
            <span>
              <strong>{progress.collected}</strong> / {progress.total}
            </span>{' '}
            {t('已收集', 'collected')}
          </p>
          {progress.restricted && <RestrictedProgressNote english={english} />}
        </div>
      </div>
      <Tabs
        label={t('图鉴视图', 'Collection view')}
        value={view}
        onChange={(next) => {
          setByTabs(true);
          setView(next);
        }}
        tabs={[
          { value: 'cards', label: t('卡牌图鉴', 'Cards') },
          { value: 'themes', label: t('主题回忆', 'Theme memories') },
          ...(appearance
            ? [{ value: 'moments' as const, label: t('心动时刻', 'Heartfelt moments') }]
            : []),
        ]}
      >
        {!showByTheme && feedback?.content}
        {view === 'moments' ? (
          <MomentPicker />
        ) : view === 'cards' ? (
          <>
            <FilterBar
              ariaLabel={t('查找卡牌', 'Find cards')}
              search={
                <Field
                  label={withWordBreaks(t('搜索主题或角色', 'Search a theme or character'), [
                    '搜索',
                    '主题',
                    '或角色',
                  ])}
                >
                  {(props) => (
                    <input
                      {...props}
                      ref={searchInput}
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                  )}
                </Field>
              }
              activeCount={[search, character, rarity, owned].filter(Boolean).length}
              onReset={clearFilters}
              secondary={
                <>
                  <Field label={t('角色', 'Character')}>
                    {(props) => (
                      <WrappingSelect
                        {...props}
                        value={character}
                        onChange={(e) => setCharacter(e.target.value)}
                        options={[
                          { value: '', label: t('全部', 'All') },
                          ...characters.map((value) => ({ value, label: value })),
                        ]}
                      />
                    )}
                  </Field>
                  <Field label={t('稀有度', 'Rarity')}>
                    {(props) => (
                      <WrappingSelect
                        {...props}
                        value={rarity}
                        onChange={(e) => setRarity(e.target.value)}
                        options={[
                          { value: '', label: t('全部', 'All') },
                          ...displayRarities.map((value) => ({ value, label: value })),
                        ]}
                      />
                    )}
                  </Field>
                  <Field label={t('收集状态', 'Collection status')}>
                    {(props) => (
                      <WrappingSelect
                        {...props}
                        value={owned}
                        onChange={(e) => setOwned(e.target.value)}
                        options={[
                          { value: '', label: t('全部', 'All') },
                          { value: 'yes', label: t('已拥有', 'Owned') },
                          { value: 'no', label: t('未收集', 'Not collected') },
                        ]}
                      />
                    )}
                  </Field>
                </>
              }
            />
            <div className="gacha-catalog">
              {filtered.map((card) => (
                <CardTile
                  key={card.id}
                  card={card}
                  english={english}
                  owned={!!state.owned[card.id]}
                  note={
                    state.owned[card.id] ? t('已珍藏', 'Collected') : t('未收集', 'Not collected')
                  }
                  onClick={(event) => inspect(card, event.currentTarget)}
                />
              ))}
            </div>
            {!filtered.length && (
              <div className="gacha-empty">
                <Icon name="search" />
                <h3>
                  {withWordBreaks(t('没有找到这张卡', 'No cards found'), ['没有找到', '这张卡'])}
                </h3>
                <p>
                  {withWordBreaks(t('换个角色或主题试试。', 'Try another character or theme.'), [
                    '换个角色',
                    '或主题',
                    '试试',
                  ])}
                </p>
                <Button
                  onClick={(event) => {
                    focusAfterClear(event, searchInput.current);
                    clearFilters();
                  }}
                >
                  {t('清除筛选', 'Clear filters')}
                </Button>
              </div>
            )}
          </>
        ) : (
          <div className="gacha-themes">
            {visibleThemes.map((theme) => {
              const members = cards.filter((c) => c.theme === theme.id),
                collected = members.filter((c) => state.owned[c.id]).length;
              const complete = collected === members.length,
                claimed = state.claimed.includes(theme.id);
              return (
                <article
                  className={'gacha-theme' + (complete ? ' is-complete' : '')}
                  key={theme.id}
                >
                  <button
                    className="gacha-theme__image"
                    disabled={!complete}
                    onClick={(event) => {
                      // Give the native dialog a return target even when a tap skips focus.
                      event.currentTarget.focus({ preventScroll: true });
                      viewGroup(theme);
                    }}
                    aria-label={t('欣赏 ' + theme.name, 'View ' + theme.name_en)}
                  >
                    <ArtworkImage
                      artworkKey={'illustration:' + theme.id}
                      src={theme.art}
                      alt=""
                      loading="lazy"
                      className={complete ? '' : 'is-locked'}
                    />
                    {!complete && (
                      <span>
                        <Icon name="shield" />
                        {english ? (
                          'Complete the theme to reveal'
                        ) : (
                          <span>
                            集齐后
                            <wbr />
                            解锁插画
                          </span>
                        )}
                        <strong>
                          {collected} / {members.length}
                        </strong>
                      </span>
                    )}
                    {complete && (
                      <span className="gacha-theme__unlocked">
                        <Icon name="spark" />
                        {t('欣赏插画', 'View memory')}
                      </span>
                    )}
                  </button>
                  <div className="gacha-theme__body">
                    <ArtworkBadge artworkKey={'illustration:' + theme.id} />
                    <span className="sr-only">
                      <ArtworkUnavailable artworkKey={'illustration:' + theme.id} />
                    </span>
                    <span className="gacha-eyebrow">
                      {theme.rarity} ·{' '}
                      {theme.source === 'permanent'
                        ? t('常驻主题', 'Permanent theme')
                        : theme.source === 'limited'
                          ? t('限定主题', 'Limited theme')
                          : t('商店专属', 'Shop exclusive')}
                    </span>
                    <h3>{t(theme.name, theme.name_en)}</h3>
                    <p>{t(theme.tagline, theme.tagline_en)}</p>
                    {theme.appearance && (
                      <p className="gacha-appearance-reward">
                        <Icon name="spark" />
                        {complete ? (
                          english ? (
                            'Appearance unlocked'
                          ) : (
                            <span>
                              主题装扮
                              <wbr />
                              已解锁
                            </span>
                          )
                        ) : english ? (
                          'Collect to unlock its site appearance'
                        ) : (
                          <span>
                            获得即解锁
                            <wbr />
                            同名站点装扮
                          </span>
                        )}
                      </p>
                    )}
                    <div className="gacha-theme__members">
                      {members.map((c) => (
                        <button
                          key={c.id}
                          title={c.character}
                          aria-label={t(c.name, c.name_en)}
                          className={state.owned[c.id] ? 'is-owned' : ''}
                          onClick={(event) => inspect(c, event.currentTarget)}
                        >
                          <ArtworkImage
                            artworkKey={'card:' + c.id}
                            src={imageUrl(c.thumb)}
                            alt={c.character}
                            loading="lazy"
                          />
                          <ArtworkBadge artworkKey={'card:' + c.id} />
                          {state.owned[c.id] && <Icon name="check" />}
                        </button>
                      ))}
                    </div>
                    <div className="gacha-theme__reward">
                      <span>
                        {t('集齐奖励', 'Completion reward')}
                        <strong>
                          1{' '}
                          {theme.source === 'permanent'
                            ? t('常驻券', 'standard ticket')
                            : t('限定券', 'limited ticket')}{' '}
                          + 10 {t('捐赠回馈', 'donation credit')}
                        </strong>
                        <strong className="gacha-theme__credits">
                          + <ExactCredits value="10000" />{' '}
                          {theme.source === 'permanent'
                            ? t('游戏积分', 'game credits')
                            : t('通用积分', 'general credits')}
                        </strong>
                      </span>
                      <Button
                        size="sm"
                        disabled={busy || !complete || claimed}
                        onClick={() => {
                          setByTabs(false);
                          act(
                            { action: 'claim', theme: theme.id },
                            t('主题奖励已领取', 'Theme reward claimed'),
                          );
                        }}
                      >
                        {claimed
                          ? t('已领取', 'Claimed')
                          : complete
                            ? t('领取奖励', 'Claim reward')
                            : t('待集齐', 'Complete the theme')}
                      </Button>
                    </div>
                    {showByTheme && feedback?.theme === theme.id && feedback.content}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </Tabs>
    </div>
  );
}
