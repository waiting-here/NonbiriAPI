import { useProfileVisibility } from './useProfileVisibility';
import { Toggle } from '@shared/components/ui/Toggle';
import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router';
import { ErrorState } from '@shared/components/States';
import { useGameCopy } from '../copy';

export function GamePrivacyControl() {
  const { session, save, visible } = useProfileVisibility('game_profile_public');
  const { text } = useGameCopy();
  const location = useLocation();
  const control = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (location.hash !== '#game-privacy' || !control.current) return;
    control.current.scrollIntoView({ block: 'center' });
    control.current.focus({ preventScroll: true });
  }, [location.key, location.hash, session.data?.user.id]);
  if (!session.data?.user || session.error) return null;
  return (
    <div className="game-privacy-control" id="game-privacy" ref={control} tabIndex={-1}>
      <Toggle
        label={text('common.anonymous')}
        description={text('common.anonymousHelp')}
        checked={!visible}
        disabled={save.isPending}
        onChange={(checked) => save.mutate(!checked)}
      />
      {save.error ? <ErrorState error={save.error} /> : null}
    </div>
  );
}

export function GamePrivacyLink() {
  const { text } = useGameCopy();
  return (
    <p className="game-privacy-control">
      {text('common.sharedPrivacy')}{' '}
      <Link to="/games#game-privacy">{text('common.anonymousSettings')}</Link>
    </p>
  );
}
