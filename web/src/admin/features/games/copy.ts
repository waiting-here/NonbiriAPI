import { useTranslation } from 'react-i18next';

export function useGameAdminText() {
  const { i18n } = useTranslation();
  return (zh: string, en: string) => (i18n.resolvedLanguage?.startsWith('zh') ? zh : en);
}
export type GameID = 'bidding' | 'likes' | 'gwent';
export const modesFor = (game: GameID) =>
  game === 'gwent'
    ? ['standard']
    : game === 'bidding'
      ? ['tier1', 'tier2', 'tier3']
      : ['quick', 'standard'];
export const historyModesFor = (game: GameID) =>
  game === 'likes' ? modesFor(game) : [...modesFor(game), 'ai'];
export function gameLabel(
  game: GameID | 'blackjack' | 'steadycatch' | 'bluewhale' | 'lakenotes',
  t: (zh: string, en: string) => string,
) {
  if (game === 'bluewhale') return t('贪玩蓝鲸（测试）', 'Blue Whale (Test)');
  if (game === 'lakenotes') return t('垂钓手记', 'Lake Notes');
  if (game === 'steadycatch') return t('稳稳地接住你', 'Catch You Steadily');
  if (game === 'gwent') return t('AI 昆特牌', 'AI Gwent');
  if (game === 'blackjack') return t('二十一点', 'Blackjack');
  return game === 'bidding'
    ? t('竞标对决', 'Bidding Duel')
    : t('回合制对战小游戏（测试）', 'Turn-based Battle Minigame (Test)');
}
export function modeLabel(mode: string, t: (zh: string, en: string) => string) {
  return (
    {
      ai: t('人机挑战', 'AI challenge'),
      table: t('单桌', 'Single table'),
      tier1: t('初级场', 'Tier 1'),
      tier2: t('中级场', 'Tier 2'),
      tier3: t('高级场', 'Tier 3'),
      express: t('急速航次', 'Express voyage'),
      voyage: t('标准航次', 'Standard voyage'),
      endless: t('无尽深潜', 'Endless'),
      bossrush: t('首领连战', 'Boss rush'),
      escort: t('护航救援', 'Escort'),
      quick: t('快速', 'Quick'),
      standard: t('标准', 'Standard'),
    }[mode] ?? mode
  );
}
