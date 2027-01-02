import { CreditNumber } from '@shared/components/CreditNumber';
import type { CatchFeedback } from './Board';
import { GameMoney } from '../common/GameMoney';
import { HZ } from './engine';
import type { Session } from './session';
import { useCatchText } from './copy';
import { formatCredits } from '../common/strict';

export function CatchResult({
  result,
  nextPrice,
  previousBest,
  caught,
  disabled,
  busy,
  start,
  openCatalog,
}: {
  result: Session;
  nextPrice: string | undefined;
  previousBest: number | null;
  caught: readonly CatchFeedback[];
  disabled: boolean;
  busy: boolean;
  start: () => void;
  openCatalog: () => void;
}) {
  const t = useCatchText();
  const state = result.state;
  const scored = result.status === 'completed' || result.status === 'failed';
  const improvement = scored && previousBest !== null ? state.score - previousBest : 0;
  const memorable =
    caught.find((phrase) => phrase.gold) ??
    caught.reduce<CatchFeedback | undefined>(
      (best, phrase) => (!best || phrase.combo > best.combo ? phrase : best),
      undefined,
    );
  return (
    <div className={improvement > 0 ? 'catch-result new-record' : 'catch-result'}>
      {improvement > 0 && (
        <p className="record-badge">
          {t('近 30 天新纪录！+', 'New 30-day best! +')}
          {improvement}
        </p>
      )}
      <p className="result-message">
        {t('坚持了 ', 'Lasted ')}
        {Math.ceil(state.tick / HZ)}
        {t(' 秒', ' seconds')}
      </p>
      <div className="end-score">
        {state.score} <span>{t('分', 'points')}</span>
      </div>
      {result.first_clear && (
        <p className="first-clear-badge">
          {t('首次通关！获得游戏积分：', 'First clear! Game credits awarded: ')}
          <CreditNumber value={formatCredits(result.reward)} wrapThousands />
        </p>
      )}
      <div className="result-stats">
        <span>
          <b>{state.caught}</b>
          {t('接住句数', 'Caught')}
        </span>
        <span>
          <b>{state.max_combo}</b>
          {t('最高连击', 'Best combo')}
        </span>
        <span>
          <b>{state.missed}</b>
          {t('漏接', 'Missed')}
        </span>
      </div>
      {memorable && (
        <blockquote className="memorable-phrase">
          <small>{t('本局最有节目效果的一句', 'Best line of the round')}</small>“{memorable.text}”
        </blockquote>
      )}
      <button className="primary" disabled={disabled} onClick={start}>
        {busy ? (
          t('正在开局', 'Starting')
        ) : (
          <>
            {t('再接一局', 'Catch again')}
            {nextPrice !== undefined && (
              <>
                {' '}
                · <GameMoney value={nextPrice} wrapThousands />
              </>
            )}
          </>
        )}
      </button>
      <button className="secondary" onClick={openCatalog}>
        {t(
          <>
            看本局
            <wbr />
            接住的梗
          </>,
          'See this round’s catches',
        )}
      </button>
    </div>
  );
}
