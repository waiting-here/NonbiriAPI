import type { ReactNode } from 'react';
import { formatCount } from '@shared/utils/formatNumber';
import { cardById, themeById, rarities } from '../../../user/activities/gacha/catalog';
import type { Pool, Rules } from '../../../user/activities/gacha/types';
import { validPercentage, coverTitle, sameCards, type Draft, type Copy } from './configuration';
export type Change = { label: string; before: ReactNode; after: ReactNode };

export function percent(n: number) {
  return validPercentage(n) ? String(n / 100) + '%' : '—';
}

export function ruleChanges(base: Rules, rules: Rules, t: Copy) {
  const changes: Change[] = [];
  rarities.forEach((rarity, i) => {
    const before = base.weights[i],
      after = rules.weights[i];
    if (before !== after)
      changes.push({
        label: rarity + t(' 基础概率', ' base rate'),
        before: percent(before),
        after: percent(after),
      });
  });
  const pulls = (n: number) =>
    Number.isInteger(n) ? formatCount(n).display + t(' 抽', ' pulls') : '—';
  const toggle = (state: boolean) => (state ? t('开', 'On') : t('关', 'Off'));
  for (const tier of ['sr', 'ssr'] as const) {
    const name = tier.toUpperCase();
    const pity = tier === 'sr' ? 'sr_pity' : 'ssr_pity';
    const share = tier === 'sr' ? 'sr_featured' : 'ssr_featured';
    const flag = tier === 'sr' ? 'sr_guarantee' : 'ssr_guarantee';
    if (base[pity] !== rules[pity])
      changes.push({
        label: name + t(' 保底', ' pity'),
        before: pulls(base[pity]),
        after: pulls(rules[pity]),
      });
    if (base[share] !== rules[share])
      changes.push({
        label: name + t(' 限定占比', ' featured share'),
        before: percent(base[share]),
        after: percent(rules[share]),
      });
    if (base[flag] !== rules[flag])
      changes.push({
        label: name + t(' 限定保证', ' guarantee'),
        before: toggle(base[flag]),
        after: toggle(rules[flag]),
      });
  }
  if ((base.ssr_guarantee_misses || 1) !== (rules.ssr_guarantee_misses || 1))
    changes.push({
      label: t('SSR 保证前未中次数', 'Misses before SSR guarantee'),
      before: base.ssr_guarantee_misses || 1,
      after: rules.ssr_guarantee_misses || 1,
    });
  return changes;
}

export function cardsList(ids: string[], t: Copy) {
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const card = cardById[id];
    const theme = card && themeById[card.theme];
    const title = theme ? t(theme.name, theme.name_en) : id;
    const names = groups.get(title) ?? [];
    if (card) names.push(card.character);
    groups.set(title, names);
  }
  return [...groups]
    .map(([title, names]) => (names.length ? title + ' · ' + names.join(t('、', ', ')) : title))
    .join(' / ');
}

export function poolChanges(
  draft: Draft,
  pool: Pool,
  presetName: string,
  date: (at: number | null) => string,
  t: Copy,
) {
  const base = draft.pool;
  const changes: Change[] = [];
  function add(label: string, before: string, after: string) {
    if (before !== after) changes.push({ label, before: before || '—', after: after || '—' });
  }
  if (draft.preset) add(t('模板名称', 'Template name'), draft.preset.name, presetName);
  add(t('奖池名称', 'Pool name'), base.name, pool.name);
  add(t('英文名称', 'English name'), base.name_en ?? '', pool.name_en ?? '');
  add(t('封面', 'Cover'), coverTitle(base.cover, t), coverTitle(pool.cover, t));
  if (!draft.preset) {
    const yes = (value: boolean) => (value ? t('是', 'Yes') : t('否', 'No'));
    add(t('发布', 'Published'), yes(base.published), yes(pool.published));
    add(t('暂停', 'Paused'), yes(base.paused), yes(pool.paused));
    add(t('开放时间', 'Starts at'), date(base.starts_at), date(pool.starts_at));
    add(t('结束时间', 'Ends at'), date(base.ends_at), date(pool.ends_at));
  }
  if (!sameCards(base, pool)) {
    const added = pool.featured.filter((id) => !base.featured.includes(id));
    const removed = base.featured.filter((id) => !pool.featured.includes(id));
    changes.push({
      label:
        added.length && removed.length
          ? t('限定卡', 'Featured cards')
          : added.length
            ? t('新增限定卡', 'Added cards')
            : t('移除限定卡', 'Removed cards'),
      before: removed.length ? cardsList(removed, t) : '—',
      after: added.length ? cardsList(added, t) : '—',
    });
  }
  return changes.concat(ruleChanges(base.rules, pool.rules, t));
}
