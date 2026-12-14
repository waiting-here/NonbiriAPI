import { useState } from 'react';
import { ArtworkBadge, ArtworkImage, ArtworkUnavailable } from '@shared/artwork/ArtworkImage';
import { useArtworkPolicy } from '@shared/artwork/context';
import { TimeContextNotice } from '@shared/components/TimeContext';
import { useDisplayTimeContext } from '@shared/components/timeContextValue';
import { fixedOffsetZone } from '@shared/time';
import { Button, Field, Panel, PanelBody, PanelHead, StatusBadge } from '@shared/components/ui';
import { EmptyState } from '@shared/components/States';
import { formatCount } from '@shared/utils/formatNumber';
import { cardById, themeById } from '../../../user/activities/gacha/catalog';
import type { Configuration, Pool } from '../../../user/activities/gacha/types';
import {
  cardSearchTerms,
  customPreset,
  matchesSearch,
  poolArtwork,
  ratingTerms,
  statuses,
  statusOf,
  statusText,
  tierCount,
  unfiltered,
  type Copy,
  type Draft,
  type Filters,
} from './configuration';
import { usePoolClock, usePoolDate } from './usePoolClock';

export type Removal = {
  kind: 'delete_pool' | 'delete_preset';
  id: string;
  name: string;
  revision: number;
};
function PoolDetails({ pool, t }: { pool: Pool; t: Copy }) {
  const [expanded, setExpanded] = useState(false);
  const { rules } = pool;
  const single = pool.featured.length === 1 && cardById[pool.featured[0]];
  return (
    <details className="gacha-admin-details" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        <span>
          {single
            ? single.rarity + ' · ' + single.character
            : formatCount(pool.featured.length).display + t(' 张限定卡', ' featured cards')}
        </span>
        <span>{t('名单与保底', 'Cards and pity')}</span>
      </summary>
      {expanded && (
        <div className="nb-stack nb-stack--sm">
          {(['SR', 'SSR'] as const).map((tier) => {
            const count = tierCount(pool, tier);
            const pity = tier === 'SR' ? rules.sr_pity : rules.ssr_pity;
            const share = tier === 'SR' ? rules.sr_featured : rules.ssr_featured;
            const guarantee = tier === 'SR' ? rules.sr_guarantee : rules.ssr_guarantee;
            return (
              <p key={tier}>
                <b>{tier === 'SR' ? t('SR 或以上', 'SR or better') : 'SSR'}</b> · {pity}
                {t(' 抽保底', ' pulls to pity')}
                {count > 0 && (
                  <>
                    {' '}
                    · {t('限定占比 ', 'Featured ')}
                    {share / 100}%
                    {guarantee && (
                      <>
                        {' '}
                        · {t('未中 ', 'Guaranteed after ')}
                        {tier === 'SSR' ? rules.ssr_guarantee_misses || 1 : 1}
                        {t(
                          ' 次后必中',
                          tier === 'SSR' && rules.ssr_guarantee_misses === 2 ? ' misses' : ' miss',
                        )}
                      </>
                    )}
                  </>
                )}
              </p>
            );
          })}
          <ul>
            {pool.featured.map((id) => {
              const card = cardById[id];
              const theme = card && themeById[card.theme];
              return (
                <li key={id}>
                  {card && theme ? (
                    <>
                      {card.rarity} · {card.character} · {t(theme.name, theme.name_en)}
                    </>
                  ) : (
                    id
                  )}{' '}
                  <ArtworkBadge artworkKey={'card:' + id} />
                </li>
              );
            })}
          </ul>
          {pool.id && <small>{pool.id}</small>}
        </div>
      )}
    </details>
  );
}

export function PoolDirectory({
  presets,
  config,
  received,
  filters,
  onChange,
  busy,
  open,
  copy,
  remove,
  switchTo,
  statistics,
  t,
}: {
  presets: boolean;
  config: Configuration;
  received: number;
  filters: Filters;
  onChange: (filters: Filters) => void;
  busy: boolean;
  open: (draft: Draft) => void;
  copy: (pool?: Pool) => void;
  remove: (intent: Removal) => void;
  switchTo: (section: string) => void;
  statistics: (pool: Pool) => void;
  t: Copy;
}) {
  const now = usePoolClock(config, received);
  const date = usePoolDate();
  const { offset_minutes } = useDisplayTimeContext();
  const policy = useArtworkPolicy();
  const source: Draft[] = presets
    ? config.presets.map((preset) => ({ pool: preset.pool, preset }))
    : config.pools.filter((p) => p.kind === 'limited').map((pool) => ({ pool }));
  const rows = source.map(({ pool, preset }) => {
    const status = statusOf(pool, now);
    const group = preset ? (customPreset(preset.id) ? 'custom' : 'builtin') : status;
    const rating = policy.rating(poolArtwork(pool));
    return { pool, preset, status, group, rating };
  });
  if (!presets)
    rows.sort(
      (a, b) =>
        statuses.indexOf(a.status) - statuses.indexOf(b.status) ||
        (a.status === 'scheduled' ? (a.pool.starts_at ?? 0) - (b.pool.starts_at ?? 0) : 0) ||
        (a.status === 'open' ? (a.pool.ends_at ?? 0) - (b.pool.ends_at ?? 0) : 0) ||
        (a.status === 'ended' ? (b.pool.ends_at ?? 0) - (a.pool.ends_at ?? 0) : 0),
    );
  const { search, group, rating } = filters;
  const filtered = !!(search || group || rating);
  const matches = rows.filter((row) => {
    if (rating && rating !== row.rating) return false;
    const { pool, preset } = row;
    return (
      !search.trim() ||
      matchesSearch(search, [
        preset?.name,
        preset?.id,
        pool.id,
        pool.name,
        pool.name_en,
        ...pool.featured.flatMap(cardSearchTerms),
        ratingTerms(row.rating),
      ])
    );
  });
  const visible = group ? matches.filter((row) => group === row.group) : matches;
  const groups = presets
    ? [
        ['builtin', t('内置', 'Built-in')],
        ['custom', t('自建', 'Custom')],
      ]
    : statuses.map((status) => [status, statusText(status, t)]);
  return (
    <Panel>
      <PanelHead
        title={presets ? t('配置模板', 'Templates') : t('限定奖池', 'Limited pools')}
        description={
          presets
            ? t(
                '读取为新一期草稿，沿用封面、限定卡和抽取规则。',
                'Load a template to start a draft with its cover, cards and rules.',
              )
            : t(
                '可同时开放多期。开放中按结束时间从早到晚排列。',
                'Pools can overlap. Open pools are listed in order of closing time.',
              )
        }
        actions={
          !presets && (
            <div className="gacha-admin-actions">
              <Button disabled={busy} onClick={() => switchTo('presets')}>
                {t('查看配置模板', 'Browse templates')}
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => copy()}>
                {t('新建奖池', 'New pool')}
              </Button>
            </div>
          )
        }
      />
      <PanelBody>
        {!presets && (
          <div className="gacha-admin-line">
            {offset_minutes == null ? (
              <TimeContextNotice station="admin" />
            ) : (
              <span className="nb-small nb-muted">
                {t('站点时间 ', 'Site time ')}
                {fixedOffsetZone(offset_minutes)}
              </span>
            )}
            <Button variant="link" size="sm" onClick={() => switchTo('settings')}>
              {config.entry_enabled
                ? t('活动入口已显示', 'Entry visible')
                : t('活动入口已隐藏', 'Entry hidden')}{' '}
              · {t('调整', 'Change')}
            </Button>
          </div>
        )}
        {(source.length > 0 || filtered) && (
          <div className="gacha-admin-filters">
            <div className="gacha-admin-search">
              <Field
                label={
                  presets
                    ? t('搜索模板、卡牌或角色', 'Search templates, cards or characters')
                    : t('搜索奖池、卡牌或角色', 'Search pools, cards or characters')
                }
              >
                {(props) => (
                  <input
                    {...props}
                    type="search"
                    placeholder={t('羊年 Claude 全年龄', '2027 Claude general')}
                    value={search}
                    onChange={(e) => onChange({ ...filters, search: e.target.value })}
                  />
                )}
              </Field>
              <Field label={t('作品分级', 'Artwork rating')}>
                {(props) => (
                  <select
                    {...props}
                    value={rating}
                    onChange={(e) => onChange({ ...filters, rating: e.target.value })}
                  >
                    <option value="">{t('全部分级', 'All ratings')}</option>
                    <option value="general">{t('全年龄', 'General')}</option>
                    <option value="r18">R-18</option>
                  </select>
                )}
              </Field>
            </div>
            <div
              role="group"
              aria-label={presets ? t('模板来源', 'Template source') : t('奖池状态', 'Pool status')}
              className="gacha-admin-actions gacha-admin-segments"
            >
              {[['', t('全部', 'All')], ...groups].map(([key, label]) => (
                <Button
                  key={key}
                  size="sm"
                  aria-pressed={group === key}
                  onClick={() => onChange({ ...filters, group: key })}
                >
                  {label}{' '}
                  <span>
                    {key ? matches.filter((row) => row.group === key).length : matches.length}
                  </span>
                </Button>
              ))}
              {filtered && (
                <Button variant="link" size="sm" onClick={() => onChange(unfiltered)}>
                  {t('清空筛选', 'Reset filters')}
                </Button>
              )}
            </div>
          </div>
        )}
        {visible.length === 0 && !filtered && (
          <EmptyState
            title={
              presets
                ? t('暂无配置模板', 'No templates yet')
                : t('暂无限定奖池', 'No limited pools yet')
            }
            body={
              presets
                ? t('可以在奖池编辑器里另存为模板。', 'Save a template from the pool editor.')
                : t(
                    '从配置模板开始，或新建一个空奖池。',
                    'Load a template or start with a blank pool.',
                  )
            }
          />
        )}
        {filtered && (
          <p role="status" className={visible.length ? 'sr-only' : 'nb-small nb-muted'}>
            {visible.length
              ? t('匹配 ', 'Matches · ') + visible.length + ' / ' + rows.length
              : presets
                ? t('没有匹配的模板。', 'No matching templates.')
                : t('没有匹配的奖池。', 'No matching pools.')}
          </p>
        )}
        <div className={'gacha-admin-pools' + (presets ? ' gacha-admin-presets' : '')}>
          {visible.map(({ pool, preset, status, group }) => {
            const name = preset?.name ?? pool.name;
            const entity = preset ?? pool;
            const deletable = preset ? group === 'custom' : !pool.published;
            return (
              <article key={entity.id} id={'gacha-record-' + entity.id} tabIndex={-1}>
                <ArtworkImage
                  artworkKey={'cover:' + pool.cover}
                  src={'/assets/gacha/covers/' + pool.cover + '.webp'}
                  loading="lazy"
                  alt={name}
                />
                <div className="nb-stack nb-stack--sm">
                  <div className="gacha-admin-actions">
                    <h3>{name}</h3>
                    {preset ? (
                      <StatusBadge>
                        {group === 'custom' ? t('自建', 'Custom') : t('内置', 'Built-in')}
                      </StatusBadge>
                    ) : (
                      <StatusBadge
                        tone={
                          status === 'open'
                            ? 'ok'
                            : status === 'paused'
                              ? 'warn'
                              : status === 'scheduled'
                                ? 'info'
                                : 'neutral'
                        }
                      >
                        {statusText(status, t)}
                      </StatusBadge>
                    )}
                    <ArtworkBadge artworkKey={poolArtwork(pool)} />
                  </div>
                  <ArtworkUnavailable artworkKey={'cover:' + pool.cover} />
                  {pool.name_en && pool.name_en !== name && (
                    <p lang="en" className="nb-muted nb-small">
                      {pool.name_en}
                    </p>
                  )}
                  {!preset && (
                    <p className="gacha-admin-dates">
                      {pool.starts_at === null && pool.ends_at === null ? (
                        t('未排期', 'Not scheduled')
                      ) : (
                        <>
                          <span>{date(pool.starts_at)}</span> → <span>{date(pool.ends_at)}</span>
                        </>
                      )}
                    </p>
                  )}
                  {preset && preset.name !== pool.name && (
                    <p className="nb-small nb-muted">
                      {t('奖池名 · ', 'Pool · ')}
                      {pool.name}
                    </p>
                  )}
                  <PoolDetails pool={pool} t={t} />
                  <div className="gacha-admin-actions">
                    {preset && (
                      <Button size="sm" disabled={busy} onClick={() => copy(pool)}>
                        {t('读取并微调', 'Load and adjust')}
                      </Button>
                    )}
                    <Button size="sm" disabled={busy} onClick={() => open({ pool, preset })}>
                      {preset ? t('编辑模板', 'Edit template') : t('编辑', 'Edit')}
                    </Button>
                    {!preset && (
                      <>
                        <Button size="sm" disabled={busy} onClick={() => copy(pool)}>
                          {t('复制为新一期', 'Create similar period')}
                        </Button>
                        <Button size="sm" variant="link" onClick={() => statistics(pool)}>
                          {t('查看统计', 'View statistics')}
                        </Button>
                      </>
                    )}
                    {deletable && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() =>
                          remove({
                            kind: preset ? 'delete_preset' : 'delete_pool',
                            id: entity.id,
                            name,
                            revision: entity.revision,
                          })
                        }
                      >
                        {preset
                          ? t('删除自建模板', 'Delete custom template')
                          : t('删除草稿', 'Delete draft')}
                      </Button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </PanelBody>
    </Panel>
  );
}
