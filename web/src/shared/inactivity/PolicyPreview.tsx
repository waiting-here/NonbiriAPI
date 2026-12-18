import {
  usePageResults,
  type usePageTurnOnMount,
  revealPageResults,
} from '@shared/operations/usePageResults';
import { PagePagination } from '@shared/operations/PagePagination';
import { Button, DataTable } from '@shared/components/ui';
import { Card, LoadingState } from '@shared/components/States';
import type { PageSize } from '@shared/operations/pageNumbers';
import { credits } from './api';
import type { PreviewState } from './usePolicyEditor';

type PageRequest = (page: string, size: PageSize) => void;

export function PolicyPreview({
  zh,
  state,
  expired,
  date,
  load,
  onBack,
  busy,
  focus,
}: {
  zh: boolean;
  state: PreviewState;
  expired: boolean;
  date: (at: number | null) => string;
  load: PageRequest;
  onBack: () => void;
  busy: boolean;
  focus: ReturnType<typeof usePageTurnOnMount>['reveal'];
}) {
  const title = zh ? '候选政策预览' : 'Candidate policy preview';
  const results = usePageResults(title);
  const preview = state.result;
  const actionLabel = (value: string) =>
    ({
      decay: zh ? '积分衰减' : 'Decay',
      protection: zh ? '保护封禁' : 'Protective ban',
      none: zh ? '无处理' : 'None',
      administrator: zh ? '管理员豁免' : 'Administrator exemption',
      steward: zh ? '协管豁免' : 'Steward exemption',
      disabled: zh ? '政策未启用' : 'Disabled',
      banned: zh ? '已封禁' : 'Already banned',
    })[value] ?? value;
  return (
    <Card className="nb-stack">
      <div
        {...results}
        ref={focus}
        className={
          expired || preview || state.failed ? 'nb-stack' : 'nb-stack policy-preview-loading'
        }
      >
        <div className="policy-preview-head">
          <h2>{title}</h2>
          <Button onClick={onBack} size="sm">
            {zh ? '返回草稿' : 'Back to draft'}
          </Button>
        </div>
        {expired ? (
          <p role="alert">
            {zh
              ? '政策已更新，旧预览已撤下。请返回草稿核对后再预览。'
              : 'The policy changed. Return to the draft and review the settings before previewing again.'}
          </p>
        ) : state.failed ? (
          <>
            <p role="alert">
              {zh
                ? `第 ${state.page} 页预览读取失败，尚未保存政策。`
                : `Could not load preview page ${state.page}. No policy was saved.`}
            </p>
            <div>
              <Button
                disabled={busy}
                onClick={() => {
                  revealPageResults(results.id);
                  load(state.page, state.size);
                }}
              >
                {zh ? '重试预览' : 'Retry preview'}
              </Button>
            </div>
          </>
        ) : !preview ? (
          <LoadingState />
        ) : (
          <>
            <p>
              {zh
                ? '预览只按当前余额估算，不执行处罚。实际处理时会复查活跃、权限和余额。'
                : 'Preview uses current balances and applies no penalties. Activity, roles and balances are checked again before processing.'}
            </p>
            <p className="nb-small nb-muted">
              {zh ? '试算时间' : 'Estimated at'} {date(preview.as_of)} ·{' '}
              {zh ? '预览衰减／封禁宽限截止' : 'Proposed decay / ban grace ends'}{' '}
              {date(preview.configuration.decay_grace_until)} /{' '}
              {date(preview.configuration.protection_grace_until)}
            </p>
            {preview.data.length === 0 ? (
              <p>{zh ? '没有可预览的账号。' : 'No accounts to preview.'}</p>
            ) : (
              <DataTable
                caption={zh ? '候选政策预览' : 'Candidate policy preview'}
                rows={preview.data}
                rowKey={(item) => item.user_id}
                columns={[
                  {
                    key: 'account',
                    header: zh ? '账号' : 'Account',
                    cell: 'title',
                    render: (item) => item.user_id,
                  },
                  {
                    key: 'action',
                    header: zh ? '动作／豁免' : 'Action / exemption',
                    cell: 'status',
                    render: (item) => actionLabel(item.exempt_reason || item.action),
                  },
                  {
                    key: 'date',
                    header: zh ? '预计日期' : 'Projected date',
                    cell: 'meta',
                    mobileLabel: zh ? '预计日期' : 'Projected date',
                    render: (item) => date(item.scheduled_at),
                  },
                  {
                    key: 'credits',
                    header: zh ? '通用／游戏积分' : 'General / game credits',
                    cell: 'meta',
                    mobileLabel: zh ? '通用／游戏积分' : 'General / game credits',
                    render: (item) =>
                      `${credits(item.general_milli)} / ${credits(item.game_milli)}`,
                  },
                ]}
              />
            )}
            <PagePagination
              resultsId={results.id}
              metadata={preview.pagination}
              requestedPage={state.page}
              busy={busy}
              onPageChange={(page) => load(page, state.size)}
              onPageSizeChange={(size) => load('1', size)}
            />
          </>
        )}
      </div>
    </Card>
  );
}
