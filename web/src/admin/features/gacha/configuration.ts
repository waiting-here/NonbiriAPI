import { artworkCovers } from '@shared/artwork/catalog';
import { scaledAmount } from '@shared/inactivity/amounts';
import { operationKey } from '@shared/operations/api';
import { cardById, themeById, tierOf } from '../../../user/activities/gacha/catalog';
import { consolidatedRates, defaultRules } from '../../../user/activities/gacha/rules';
import { isLunarTheme } from '../../../user/activities/gacha/special-scenes';
import type {
  Pool,
  Preset,
  Rules,
  ShopSettings,
  Configuration,
} from '../../../user/activities/gacha/types';

export type Copy = (zh: string, en: string) => string;
export type Draft = { pool: Pool; preset?: Preset };
export type Settings = Pick<Configuration, 'rules' | 'shop' | 'entry_enabled'>;
export type ShopKey = Exclude<keyof ShopSettings, 'revision'>;
export type ShopCount = Exclude<ShopKey, 'permanent_price' | 'limited_price'>;
export type PoolStatus = 'draft' | 'open' | 'scheduled' | 'paused' | 'ended';
export const statuses: PoolStatus[] = ['open', 'scheduled', 'paused', 'draft', 'ended'];

export function statusOf(pool: Pool, now: number): PoolStatus {
  if (!pool.published) return 'draft';
  if (pool.ends_at !== null && pool.ends_at <= now) return 'ended';
  if (pool.paused) return 'paused';
  if (pool.starts_at != null && pool.starts_at <= now) return 'open';
  return 'scheduled';
}

export function statusText(status: PoolStatus, t: Copy) {
  return {
    draft: t('草稿', 'Draft'),
    open: t('开放中', 'Open'),
    scheduled: t('即将开放', 'Scheduled'),
    paused: t('已暂停', 'Paused'),
    ended: t('已结束', 'Ended'),
  }[status];
}

export function poolLocked(pool: Pool, now: number) {
  return pool.published && pool.starts_at != null && pool.starts_at <= now;
}

export const day = 86400;
export function serverNow(config: Configuration, received: number) {
  return config.server_time + Math.floor(Math.max(0, Date.now() - received) / 1000);
}

// Duplicating a period must never copy its identity, publication or pause.
// Card order, rules and the cover are retained until the administrator edits.
export function newPool(at: number, source?: Pool): Pool {
  return {
    name: '',
    kind: 'limited',
    cover: 'entry',
    group: '',
    rules: defaultRules,
    featured: [],
    rates: consolidatedRates(defaultRules),
    ...source,
    id: 'gp_' + operationKey(),
    starts_at: at,
    ends_at: at + 30 * day,
    paused: false,
    published: false,
    revision: 0,
  };
}

export function customPreset(id: string) {
  return /^gt_[A-Za-z0-9_-]{22}$/.test(id);
}

export function poolArtwork(pool: Pool) {
  return ['cover:' + pool.cover, ...pool.featured.map((id) => 'card:' + id)];
}

export function ratingTerms(rating: 'general' | 'r18') {
  return rating === 'r18' ? 'R-18 R18 成人向 adult' : '全年龄 general all ages';
}

export function cardSearchTerms(id: string) {
  const card = cardById[id];
  if (!card) return [id];
  const theme = themeById[card.theme];
  return [
    id,
    card.character,
    card.name,
    card.name_en,
    card.rarity,
    theme.id,
    theme.name,
    theme.name_en,
    card.appearance && isLunarTheme(card.appearance)
      ? '羊年新春 春节 灯火照新岁 2027 Lunar New Year Year of the Sheep'
      : undefined,
  ];
}

export function matchesSearch(query: string, fields: (string | undefined)[]) {
  const text = fields.join(' ').toLowerCase();
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

export function tierCount(pool: Pool, tier: 'SR' | 'SSR') {
  return pool.featured.filter((id) => cardById[id] && tierOf(cardById[id].rarity) === tier).length;
}

export function validPercentage(n: number) {
  return Number.isInteger(n) && n >= 0 && n <= 10000;
}

export function validRules(r: Rules) {
  return (
    [r.sr_featured, r.ssr_featured, ...r.weights].every(validPercentage) &&
    r.weights.reduce((a, b) => a + b, 0) === 10000 &&
    Number.isInteger(r.sr_pity) &&
    r.sr_pity >= 1 &&
    r.sr_pity <= 100 &&
    Number.isInteger(r.ssr_pity) &&
    r.ssr_pity >= r.sr_pity &&
    r.ssr_pity <= 1000 &&
    [0, 1, 2].includes(r.ssr_guarantee_misses ?? 0)
  );
}

// Match Rules.Group in internal/gacha. A one-miss guarantee has three wire
// spellings, all in the same shared-pity group. Rule order is irrelevant.
export function sameRules(a: Rules, b: Rules) {
  return (
    a.weights.every((n, i) => n === b.weights[i]) &&
    a.sr_pity === b.sr_pity &&
    a.ssr_pity === b.ssr_pity &&
    a.sr_featured === b.sr_featured &&
    a.ssr_featured === b.ssr_featured &&
    a.sr_guarantee === b.sr_guarantee &&
    a.ssr_guarantee === b.ssr_guarantee &&
    (a.ssr_guarantee_misses || 1) === (b.ssr_guarantee_misses || 1)
  );
}

export function sameCards(a: Pool, b: Pool) {
  return (
    a.featured.length === b.featured.length && a.featured.every((id) => b.featured.includes(id))
  );
}

export function validName(name: string) {
  return !!name.trim() && Array.from(name).length <= 80;
}

export function validPrice(value: string) {
  const amount = scaledAmount(value, 3);
  return amount != null && BigInt(amount) > 0n && BigInt(amount) <= 9_000_000_000_000_000n;
}

export const shopCounts: ShopCount[] = [
  'permanent_cap',
  'limited_cap',
  'n_ticket',
  'r_ticket',
  'sr_ticket',
  'ssr_tickets',
  'sr_card',
  'ssr_card',
  'sp_card',
  'chibi_n',
  'chibi_r',
];
export const shopKeys: ShopKey[] = ['permanent_price', 'limited_price', ...shopCounts];

export function sameShopValue(a: string | number, b: string | number) {
  if (a === b) return true;
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const amount = scaledAmount(a, 3);
  return amount !== null && amount === scaledAmount(b, 3);
}

export function validCount(shop: ShopSettings, key: ShopCount) {
  const n = shop[key];
  return Number.isSafeInteger(n) && n >= (key.endsWith('_cap') ? 0 : 1);
}

export function validSettings(values: Settings) {
  return (
    validRules(values.rules) &&
    validPrice(values.shop.permanent_price) &&
    validPrice(values.shop.limited_price) &&
    shopCounts.every((key) => validCount(values.shop, key))
  );
}

// Only carry edited fields onto a newer revision. Never send an old shop
// revision or undo independent changes to another field.
export function continueSettings(base: Settings, value: Settings, latest: Settings): Settings {
  const shop = { ...latest.shop };
  for (const key of shopKeys) {
    if (sameShopValue(base.shop[key], value.shop[key])) continue;
    Object.assign(shop, { [key]: value.shop[key] });
  }
  const rules = { ...latest.rules, weights: [...latest.rules.weights] as Rules['weights'] };
  for (const key of ['sr_pity', 'ssr_pity'] as const) {
    if (base.rules[key] !== value.rules[key]) rules[key] = value.rules[key];
  }
  value.rules.weights.forEach((weight, i) => {
    if (weight !== base.rules.weights[i]) rules.weights[i] = weight;
  });
  return {
    shop,
    rules,
    entry_enabled:
      base.entry_enabled === value.entry_enabled ? latest.entry_enabled : value.entry_enabled,
  };
}

export type Filters = { search: string; group: string; rating: string };
export const unfiltered: Filters = { search: '', group: '', rating: '' };

export function coverTitle(id: string, t: Copy) {
  const cover = artworkCovers.find((cover) => cover.id === id);
  return cover ? t(cover.name, cover.name_en) : id;
}
