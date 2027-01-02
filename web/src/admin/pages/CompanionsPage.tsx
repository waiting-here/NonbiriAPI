import { useQueryClient } from '@tanstack/react-query';
import { isResponseUnknown } from '../../user/games/common/request';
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
import {
  companionReadKey,
  useCompanionRead,
  useCompanionWrite,
} from '../../user/games/companion/api';
import { ProgramLibrary } from '../../user/games/companion/ProgramLibrary';
import '../../user/games/companion/companion.css';

function OfficialProgram({ game }: { game: CompanionGame }) {
  const state = useCompanionRead<CompanionPrograms>(game, '', { admin: true });
  const text = useCompanionCopy();
  const t = useGameAdminText();
  const client = useQueryClient();
  const key = companionReadKey(game, '', true);
  const setting = useCompanionWrite<
    CompanionPrograms,
    { path: '/settings'; body: { enabled: boolean } }
  >(
    game,
    async (change, error) => {
      if (!error) return;
      const { data } = await state.refetch({ throwOnError: true });
      if (isResponseUnknown(error) && data?.enabled === change.body.enabled) {
        return { operationConfirmed: true };
      }
    },
    true,
  );
  const pending = setting.isPending || setting.isChecking;
  const unknown = setting.outcome === 'unknown';
  const reload = () => {
    if (unknown) void setting.check();
    else void state.refetch();
  };
  const save = (enabled: boolean) => {
    setting.mutate(
      { path: '/settings', body: { enabled } },
      {
        onSuccess: (latest) => {
          void client.cancelQueries({ queryKey: key, exact: true });
          client.setQueryData(key, latest);
        },
      },
    );
  };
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
        <div className="nb-stack companion-admin-program">
          <DraftLeaveGuard dirty={pending || (unknown && !!state.error)} />
          {state.error && (
            <ErrorState
              error={state.error}
              retryLabel={t('重新读取陪玩设置', 'Reload companion settings')}
              onRetry={pending ? undefined : reload}
            />
          )}
          <Toggle
            label={text('open')}
            checked={state.data.enabled}
            description={t(
              '切换后立即保存，只影响这款游戏的新陪玩对局。',
              'Changes save immediately and apply only to new companion matches in this game.',
            )}
            disabled={pending || !!state.error}
            onChange={save}
          />
          {pending ? (
            <span role="status">
              {setting.isChecking ? t('正在核对…', 'Checking…') : t('正在保存…', 'Saving…')}
            </span>
          ) : !state.error && setting.outcome === 'confirmed' ? (
            <span role="status">
              {setting.variables?.body.enabled !== state.data.enabled
                ? t(
                    '当前开关与刚才的选择不同，请核对。',
                    'The current setting differs from your last choice. Please check it.',
                  )
                : setting.data
                  ? t('已保存。', 'Saved.')
                  : t(
                      '已核对，当前开关与刚才的选择一致。',
                      'The current setting matches your last choice.',
                    )}
            </span>
          ) : null}
          {setting.error &&
            !state.error &&
            !pending &&
            (unknown ? (
              <p role="alert">
                {t(
                  '刚才的修改没有收到确认。请核对当前开关后再决定是否更改。',
                  'The change could not be confirmed. Check the current setting before changing it again.',
                )}
              </p>
            ) : (
              <ErrorState error={setting.error} />
            ))}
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
