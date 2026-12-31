import { hasOwn } from '@shared/utils/hasOwn';

export const lunarCards = {
  'ink-spring': 'v-glm',
  'paper-pair': 'w-claude',
  'bell-call': 'x-chatgpt',
  'star-river': 'y-deepseek',
  'first-spring': 'z-gemini',
  'palm-seal': 'aa-glm',
  'after-midnight': 'ab-claude',
  'hush-bell': 'ac-chatgpt',
  'spring-tide': 'ad-deepseek',
  'star-embrace': 'ae-gemini',
} as const;
export type LunarTheme = keyof typeof lunarCards;
export type SpecialTheme =
  'mirrorsea' | 'amber' | 'elopement' | 'heart-thief' | 'tomorrow' | LunarTheme;

export const isLunarTheme = (value: string): value is LunarTheme => hasOwn(lunarCards, value);

const lunarMoments = new Map<
  string,
  { theme: LunarTheme; variant: 'moment' | 'cover' | 'illustration' }
>();
for (const theme of Object.keys(lunarCards) as LunarTheme[]) {
  const card = lunarCards[theme];
  const group = card.split('-')[0];
  lunarMoments.set('card:' + card, { theme, variant: 'moment' });
  lunarMoments.set('cover:' + group, { theme, variant: 'cover' });
  lunarMoments.set('illustration:' + group, { theme, variant: 'illustration' });
}

export const lunarMoment = (key: string) => lunarMoments.get(key);

export const specialCards: Partial<Record<string, SpecialTheme>> = {
  'n-gemini': 'mirrorsea',
  'o-claude': 'amber',
  'p-claude': 'elopement',
  'q-glm': 'heart-thief',
  'r-chatgpt': 'tomorrow',
  ...Object.fromEntries(Object.entries(lunarCards).map(([theme, card]) => [card, theme])),
};

export const isSpecialTheme = (value: string): value is SpecialTheme =>
  Object.values(specialCards).includes(value as SpecialTheme);
