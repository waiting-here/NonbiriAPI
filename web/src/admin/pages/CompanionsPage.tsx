import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { useGameAdminText } from '../features/games/copy';
import { useCompanionCopy } from '@shared/companionCopy';
import { Link, useSearchParams } from 'react-router';
import { Tabs } from '@shared/components/ui/Tabs';
import { PageHeader, LoadingState, ErrorState } from '@shared/components/States';
import { Fold, Note, Panel, PanelBody, Toggle } from '@shared/components/ui';
import {
  companionUploadsAvailable,
  uploadsEnabled,
  gameUploadsEnabled,
  type CompanionGame,
  type CompanionPrograms,
} from '@shared/companion';
import { useCompanionRead, useCompanionWrite } from '../../user/games/companion/api';
import { ProgramLibrary } from '../../user/games/companion/ProgramLibrary';
import '../../user/games/companion/companion.css';

function OfficialProgram({ game }: { game: CompanionGame }) {
  const state = useCompanionRead<CompanionPrograms>(game, '', { admin: true });
  const text = useCompanionCopy();
  const t = useGameAdminText();
  const setting = useCompanionWrite<{ ok: boolean }>(
    game,
    async () => {
      const refreshed = await state.refetch();
      if (refreshed.error) throw refreshed.error;
    },
    true,
  );
  const pending = setting.isPending || setting.outcome === 'unknown';
  if (!state.data)
    return state.error ? (
      <ErrorState error={state.error} onRetry={() => void state.refetch()} />
    ) : (
      <LoadingState />
    );
  const uploadAllowed = companionUploadsAvailable(game, state.data.upload_available);
  const foldLockedByDefault =
    !uploadAllowed &&
    typeof window !== 'undefined' &&
    ((window.innerWidth > 0 && window.innerWidth < 640) ||
      (typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 39.99rem)').matches));
  const uploadControls = (
    <div className="nb-stack">
      <Toggle
        label={text('globalUploads')}
        checked={uploadsEnabled && state.data.upload_global_enabled === true}
        disabled
        onChange={() => undefined}
      />
      <Toggle
        label={text('gameUploads')}
        checked={gameUploadsEnabled[game] && state.data.upload_game_enabled === true}
        disabled
        onChange={() => undefined}
      />
      <fieldset
        className="companion-program-settings"
        disabled={!uploadAllowed}
        aria-describedby={!uploadAllowed ? 'companion-upload-notice' : undefined}
      >
        <legend>{t('上传与版本', 'Uploads and versions')}</legend>
        <ProgramLibrary game={game} programs={state.data} refresh={state.refetch} admin />
      </fieldset>
    </div>
  );
  return (
    <Panel>
      <PanelBody>
        <div className="nb-stack">
          <DraftLeaveGuard dirty={pending} />
          {state.error && <ErrorState error={state.error} onRetry={() => void state.refetch()} />}
          <Toggle
            label={text('open')}
            checked={state.data.enabled}
            description={t(
              '切换后立即保存，只影响这款游戏的新陪玩对局。',
              'Changes save immediately and apply only to new companion matches in this game.',
            )}
            disabled={pending || !!state.error}
            onChange={(enabled) => setting.mutate({ path: '/settings', body: { enabled } })}
          />
          {setting.isPending ? (
            <span role="status">{t('正在保存…', 'Saving…')}</span>
          ) : setting.outcome === 'confirmed' && !state.error ? (
            <span role="status">{t('已保存。', 'Saved.')}</span>
          ) : null}
          {setting.error && (
            <ErrorState
              error={setting.error}
              onRetry={setting.variables ? () => setting.mutate(setting.variables!) : undefined}
            />
          )}
          {!uploadAllowed ? (
            <>
              <Note>
                <span id="companion-upload-notice">{text('uploadNotice')}</span>
              </Note>
              <Fold
                defaultOpen={!foldLockedByDefault}
                title={text('officialProgram')}
                meta={t('上传已关闭', 'Uploads disabled')}
              >
                {uploadControls}
              </Fold>
            </>
          ) : (
            uploadControls
          )}
        </div>
      </PanelBody>
    </Panel>
  );
}
export function CompanionsPage() {
  const text = useCompanionCopy();
  const [params, setParams] = useSearchParams();
  const route = params.get('game');
  const game: CompanionGame = route === 'likes' || route === 'gwent' ? route : 'bidding';
  return (
    <div className="page">
      <PageHeader title={text('adminTitle')} back={<Link to="/games">{text('backAdmin')}</Link>} />
      <Tabs<CompanionGame>
        label={text('selectGame')}
        value={game}
        onChange={(next) => setParams({ game: next }, { replace: true, preventScrollReset: true })}
        tabs={(['bidding', 'likes', 'gwent'] as const).map((value) => ({
          value,
          label: text(value),
        }))}
      >
        <OfficialProgram key={game} game={game} />
      </Tabs>
    </div>
  );
}
