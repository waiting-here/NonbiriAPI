import { useActivityText } from '@shared/limitedactivities/copy';
import type { Level } from './engine/types';
import { clockLabel, type MealProgress } from './progress';

export function FishGoals({
  level,
  progress: p,
  tick,
  notice,
}: {
  level: Level;
  progress: MealProgress;
  tick?: number;
  notice?: React.ReactNode;
}) {
  const text = useActivityText();
  const showBowls =
    p.bowls.length > 1 || p.bowls[0]?.required > 0 || p.bowls[0]?.capacity < p.total;
  return (
    <div className="ff-goals" aria-label={text('fish.goal')}>
      <div
        className="fatfish-player__status"
        role="status"
        data-fish-tick={tick}
        data-fish-fed={p.fed}
      >
        <span className="ff-timer" data-urgent={p.seconds <= 10}>
          <small>{text('common.timeLeft')}</small>
          <b>{clockLabel(p.seconds)}</b>
        </span>
        <span className="ff-fed">
          <small>{text('common.rescued')}</small>
          <b>
            {p.fed}
            <span>/{p.total}</span>
          </b>
        </span>
        <span>
          <small>{text('common.lost')}</small>
          <b>{p.lost}</b>
        </span>
        {notice ? <span className="ff-sr">{notice}</span> : null}
      </div>
      <div className="ff-star-line">
        <span className="ff-stars">
          {level.thresholds.map((count, i) => (
            <span
              key={i}
              data-earned={p.earned > i}
              aria-label={text(i === 0 ? 'fish.oneTarget' : 'fish.starTarget', {
                stars: i + 1,
                count,
              })}
            >
              <span aria-hidden="true">★</span> {count}
            </span>
          ))}
        </span>
        <b data-passed={p.passed}>
          {p.passed
            ? text('fish.ready')
            : p.need
              ? text('fish.needFish', { n: p.need })
              : text('fish.needBowls', { n: p.unmet })}
        </b>
      </div>
      {showBowls ? (
        <div className="ff-bowls" tabIndex={p.bowls.length > 2 ? 0 : undefined}>
          {p.bowls.map((b) => (
            <div key={b.id} data-met={b.met}>
              <span className="ff-bowl-tag" aria-label={text('fish.bowl', { label: b.label })}>
                {b.label}
              </span>
              <b>
                {b.count}
                <span>/{b.capacity}</span>
              </b>
              {b.required > 0 ? (
                <span>
                  {b.met ? '✓ ' : ''}
                  {text('fish.minimum', { n: b.required })}
                </span>
              ) : (
                <span>{text('fish.capacity', { n: b.capacity })}</span>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
