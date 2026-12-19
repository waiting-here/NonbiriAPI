import type { ReactNode } from 'react';
import { FatFishCanvas } from '@shared/fatfish/FatFishCanvas';
import { formatScoreUnits, type FatFishNode } from '@shared/fatfish/api';
import { useActivityText } from '@shared/limitedactivities/copy';
import { GameMoney } from '../../games/common/GameMoney';
import { routeSummary } from './routeMap';
import { Prerequisite } from './StageRoute';

export function StageDetails({
  node,
  nodes,
  onChoose,
  onBack,
  children,
}: {
  node: FatFishNode;
  nodes: FatFishNode[];
  onChoose(id: string): void;
  onBack(): void;
  children: ReactNode;
}) {
  const text = useActivityText();
  const { level, amounts, progress } = node;
  const summary = routeSummary(nodes);
  const unnamed = node.hidden && !node.title;
  const minimum = level
    ? Math.max(
        level.thresholds[0],
        level.bowls.reduce((sum, bowl) => sum + bowl.required, 0),
      )
    : 0;
  return (
    <section className="fatfish-node-detail" tabIndex={-1}>
      <div className="ff-route-heading">
        <h3>{summary.title(node) || text(unnamed ? 'common.hiddenNode' : 'common.node')}</h3>
        <button type="button" className="nb-btn nb-btn--secondary" onClick={onBack}>
          {text('fish.returnList')}
        </button>
      </div>
      {unnamed ? (
        <p>{text('fish.hiddenLearn')}</p>
      ) : (
        <>
          {node.description ? <p className="ff-hint">{node.description}</p> : null}
          {level ? (
            <div className="ff-stage-goal">
              <strong>
                {text('fish.timeGoal', { seconds: level.duration_seconds, n: minimum })}
              </strong>
              {level.bowls.some((bowl) => bowl.required > 0) ? (
                <small>{text('fish.requiredBowls')}</small>
              ) : null}
              <div>
                {level.thresholds.map((n, i) => (
                  <span key={i}>
                    {text(i === 0 ? 'fish.oneTarget' : 'fish.starTarget', {
                      stars: i + 1,
                      count: n,
                    })}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          {node.condition_hint && !progress.unlocked ? (
            <div className="fatfish-condition">
              <Prerequisite hint={node.condition_hint} summary={summary} onChoose={onChoose} />
            </div>
          ) : null}
          {amounts ? (
            <>
              <dl className="fatfish-facts">
                <dt>{text('common.unlockCost')}</dt>
                <dd>
                  {progress.unlocked ? (
                    text('common.unlocked')
                  ) : (
                    <GameMoney value={amounts.unlock_cost} />
                  )}
                </dd>
                <dt>{text('common.ticketPerChallenge')}</dt>
                <dd>
                  <GameMoney value={amounts.ticket_price} />
                </dd>
              </dl>
              {progress.unlocked ? null : (
                <p className="nb-small nb-muted">{text('fish.costNote')}</p>
              )}
            </>
          ) : null}
          {children}
          {progress.passed ? (
            <p>
              {text('common.personalBest')} · {formatScoreUnits(progress.best_score_units)} ·{' '}
              {progress.best_stars}★
            </p>
          ) : null}
          {amounts ? (
            <>
              <dl className="fatfish-facts">
                <dt>{text('common.firstClearReward')}</dt>
                <dd>
                  <GameMoney value={amounts.first_clear_reward} />
                </dd>
                <dt>{text('common.starRewards')}</dt>
                <dd className="ff-prizes">
                  {amounts.star_rewards.map((reward, i) => (
                    <span key={i}>
                      {i + 1}★ <GameMoney value={reward} />
                    </span>
                  ))}
                </dd>
              </dl>
              <p className="nb-small nb-muted">{text('fish.prizeNote')}</p>
            </>
          ) : null}
          {level ? (
            <>
              <h4>{text('common.initialLayout')}</h4>
              <FatFishCanvas level={level} />
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
