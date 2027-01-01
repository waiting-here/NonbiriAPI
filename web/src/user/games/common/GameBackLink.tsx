import { Fragment } from 'react';
import { Link } from 'react-router';
import { useGameCenterReturn } from '../../components/directoryNavigation';
import { useGameCopy } from '../copy';

export function GameNavigationText({ children }: { children: string }) {
  return (
    <span className="game-navigation-text">
      {children.split(/(?=游戏|中心|卡牌|界面|加载|未能)/u).map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? <wbr /> : null}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

export function GameBackLink({
  className = 'game-back-link',
  label,
}: {
  className?: string;
  label?: string;
}) {
  const { text } = useGameCopy();
  const state = useGameCenterReturn();
  const caption = label ?? text('common.back');
  return (
    <Link className={className} to="/games" state={state} aria-label={caption}>
      <GameNavigationText>{caption}</GameNavigationText>
    </Link>
  );
}
